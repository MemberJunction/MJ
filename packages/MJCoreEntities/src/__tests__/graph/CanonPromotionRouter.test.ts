/**
 * Comprehensive unit tests for CanonPromotionRouter (Slice 5.3 / D28, D30, D31, D32, D41, D42,
 * D54, D61 + Frozen Tests #9-#11) and LearningCycleProposalMaterializer Wave 5 updates.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    CompositeKey,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { AI_AGENT_NOTE_CANON_PROMOTION_OPERATION } from '../../graph/canon-members/CoreCanonMemberAdapters';
import {
    ComputeDecisionClassAutonomySuggestion,
    ComputeDecisionClassAutonomySuggestionsFromSettings,
    ReadAutonomySuggestionThresholds,
} from '../../graph/CanonAutonomySuggestionAdvisor';
import {
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    IsProposalEligibleForApprovalOffering,
} from '../../graph/CanonProposalScoringInputsResolver';
import {
    ApplyAutomaticProposalPromotion,
    CanUserActAsDesignatedSourceApprover,
    ComputeProvisionalReviewByDate,
    DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS,
    EvaluateD32AutoApprovalBlock,
    EvaluatePromotionRoute,
    FormatDecisionClassKey,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION,
    GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
    ResolveDecisionClassModeFromRows,
    ResolveGraphDecisionClassMode,
} from '../../graph/CanonPromotionRouter';
import { GraphEngine } from '../../graph/GraphEngine';
import { EvaluateUnbackedTaxonomyImportRatificationRefusal } from '../../graph/CanonTaxonomyRatificationGuard';
import { SettleCanonProposal } from '../../graph/LearningCycleProposalMaterializer';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from '../../graph/CanonProposalOverrule';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../../generated/entity_subclasses';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const EDGE_ID = '33333333-3333-4333-8333-333333333333';
const PROPOSAL_ID = '44444444-4444-4444-8444-444444444444';
const NOTE_ID = '55555555-5555-4555-8555-555555555555';
const MODEL_A_ID = '66666666-6666-4666-8666-666666666661';
const MODEL_B_ID = '66666666-6666-4666-8666-666666666662';
const GRAPHS_ENTITY_ID = '77777777-7777-4777-8777-777777777771';
const ROLE_POLICY_APPROVER_ID = '88888888-8888-4888-8888-888888888881';

const OWNER_USER = {
    ID: '99999999-9999-4999-8999-999999999991',
    Name: 'Owner',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const STEWARD_USER = {
    ID: '99999999-9999-4999-8999-999999999992',
    Name: 'Steward',
    Type: 'User',
    IsActive: true,
    UserRoles: [{ RoleID: ROLE_POLICY_APPROVER_ID }],
} as unknown as UserInfo;

const PROPOSER_USER = {
    ID: '99999999-9999-4999-8999-999999999993',
    Name: 'Proposer',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

const FIXED_NOW = new Date('2026-06-01T12:00:00.000Z');

describe('CanonPromotionRouter — D30 / Frozen Test #9 & Decision Class Resolution', () => {
    it('defaults missing MJ: Graph Decision Classes row to Review', () => {
        expect(FormatDecisionClassKey('Create Canon Concept', 'Policy')).toBe('Create Canon Concept:Policy');
        expect(FormatDecisionClassKey('Create Graph Edge')).toBe('Create Graph Edge');

        const missing = ResolveDecisionClassModeFromRows(GRAPH_ID, 'Create Canon Concept', 'Entity', []);
        expect(missing).toBe('Review');

        const generalMatch = ResolveDecisionClassModeFromRows(GRAPH_ID, 'Create Canon Concept', 'Entity', [
            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept', Mode: 'Auto' },
        ]);
        expect(generalMatch).toBe('Auto');

        const specificOverridesGeneral = ResolveDecisionClassModeFromRows(GRAPH_ID, 'Create Canon Concept', 'Entity', [
            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept', Mode: 'Auto' },
            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Entity', Mode: 'Auto With Audit' },
        ]);
        expect(specificOverridesGeneral).toBe('Auto With Audit');
    });

    it('Frozen Test #9: in Review mode, ZERO concepts or edges become Approved or Provisional without a person', () => {
        const generalRoute = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Review',
            SourceKind: 'GeneralReference',
            SourceTrustCeiling: 'Approved Canon',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(generalRoute.CanAutoPromote).toBe(false);
        expect(generalRoute.TargetStatus).toBe('Proposed');
        expect(generalRoute.PromotionRoute).toBe('Human');
        expect(generalRoute.ApprovalMode).toBeNull();

        // Even ProcessDocumentation stays Proposed in Review mode (D30 beats Provisional auto-route)
        const processDocInReview = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Review',
            SourceKind: 'ProcessDocumentation',
            SourceTrustCeiling: 'Approved Canon',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(processDocInReview.CanAutoPromote).toBe(false);
        expect(processDocInReview.TargetStatus).toBe('Proposed');
        expect(processDocInReview.ReviewByDate).toBeNull();
    });

    it('ResolveGraphDecisionClassMode returns Review when DB has no row or query fails', async () => {
        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        const mode = await ResolveGraphDecisionClassMode(GRAPH_ID, 'Create Canon Concept', 'Metric', STEWARD_USER, provider);
        expect(mode).toBe('Review');

        const failingProvider = {
            ProviderType: 'Database',
            RunView: vi.fn().mockRejectedValue(new Error('db offline')),
        } as unknown as IMetadataProvider;
        const failedMode = await ResolveGraphDecisionClassMode(
            GRAPH_ID,
            'Create Canon Concept',
            'Metric',
            STEWARD_USER,
            failingProvider,
        );
        expect(failedMode).toBe('Review');
    });
});

describe('CanonPromotionRouter — D32 Hard Floor (Frozen Test #11)', () => {
    const autoBase = {
        ProposalType: 'Create Canon Concept' as const,
        ConceptTypeName: 'Metric',
        DecisionClassMode: 'Auto' as const,
        SourceKind: 'GeneralReference' as const,
        SourceTrustCeiling: 'Approved Canon' as const,
        ProposingModelID: MODEL_A_ID,
        AIReviewerModelID: MODEL_B_ID,
        AIReviewerDecision: 'Approve' as const,
    };

    it('blocks auto-approval on Policy and Process concept types even under Auto mode', () => {
        for (const ct of ['Policy', 'policy', 'Process', 'PROCESS']) {
            const route = EvaluatePromotionRoute({ ...autoBase, ConceptTypeName: ct });
            expect(route.D32Block.Blocked).toBe(true);
            expect(route.D32Block.TriggeredRules).toContain('PolicyOrProcessConceptType');
            expect(route.CanAutoPromote).toBe(false);
            expect(route.PromotionRoute).toBe('Human');
            expect(route.TargetStatus).toBe('Proposed');
        }
    });

    it('blocks auto-approval whenever contradicting or superseding an Approved concept even under Auto mode', () => {
        const r1 = EvaluatePromotionRoute({ ...autoBase, ProposalType: 'Resolve Graph Contradiction' });
        expect(r1.D32Block.TriggeredRules).toContain('ContradictsOrSupersedesApproved');
        expect(r1.CanAutoPromote).toBe(false);

        const r2 = EvaluatePromotionRoute({ ...autoBase, ContradictsApproved: true });
        expect(r2.D32Block.TriggeredRules).toContain('ContradictsOrSupersedesApproved');
        expect(r2.CanAutoPromote).toBe(false);

        const r3 = EvaluatePromotionRoute({ ...autoBase, SupersedesApproved: true });
        expect(r3.D32Block.TriggeredRules).toContain('ContradictsOrSupersedesApproved');
        expect(r3.CanAutoPromote).toBe(false);

        const r4 = EvaluatePromotionRoute({
            ...autoBase,
            ProposalType: 'Create Graph Edge',
            EdgeTypeName: 'Contradicts',
            EdgeTouchesApprovedConcept: true,
        });
        expect(r4.D32Block.TriggeredRules).toContain('ContradictsOrSupersedesApproved');
        expect(r4.CanAutoPromote).toBe(false);

        const r5 = EvaluatePromotionRoute({
            ...autoBase,
            ProposalType: 'Create Graph Edge',
            EdgeTypeName: 'Supersedes',
            EdgeTouchesApprovedConcept: true,
        });
        expect(r5.D32Block.TriggeredRules).toContain('ContradictsOrSupersedesApproved');
        expect(r5.CanAutoPromote).toBe(false);
    });

    it('blocks auto-approval on Untrusted External sources even under Auto mode', () => {
        const r1 = EvaluatePromotionRoute({ ...autoBase, SourceTrustCeiling: 'Untrusted External' });
        expect(r1.D32Block.TriggeredRules).toContain('UntrustedExternalSource');
        expect(r1.CanAutoPromote).toBe(false);

        const r2 = EvaluatePromotionRoute({ ...autoBase, IsUntrustedExternalSource: true });
        expect(r2.D32Block.TriggeredRules).toContain('UntrustedExternalSource');
        expect(r2.CanAutoPromote).toBe(false);
    });

    it('blocks auto-approval on ExternalAudienceGraph unless AllowAutoApprovalForExternalAudience is true', () => {
        const blocked = EvaluatePromotionRoute({
            ...autoBase,
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
        });
        expect(blocked.D32Block.TriggeredRules).toContain('ExternalAudienceGraph');
        expect(blocked.CanAutoPromote).toBe(false);

        const allowed = EvaluatePromotionRoute({
            ...autoBase,
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: true,
        });
        expect(allowed.D32Block.Blocked).toBe(false);
        expect(allowed.CanAutoPromote).toBe(true);
        expect(allowed.TargetStatus).toBe('Approved');
    });

    it('EvaluateD32AutoApprovalBlock collects all simultaneously triggered rules', () => {
        const res = EvaluateD32AutoApprovalBlock({
            ProposalType: 'Resolve Graph Contradiction',
            ConceptTypeName: 'Policy',
            SourceTrustCeiling: 'Untrusted External',
            ExternalAudienceGraph: true,
        });
        expect(res.Blocked).toBe(true);
        expect(res.TriggeredRules).toHaveLength(4);
    });
});

describe('CanonPromotionRouter — D61 Source Kinds, Independent AI Reviewer & Auto With Audit', () => {
    it('OrganizingPolicy always routes to Named Owner / Proposed even under Auto mode', () => {
        const route = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Auto',
            SourceKind: 'OrganizingPolicy',
            SourceTrustCeiling: 'Approved Canon',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(route.CanAutoPromote).toBe(false);
        expect(route.PromotionRoute).toBe('Named Owner');
        expect(route.TargetStatus).toBe('Proposed');
        expect(route.EligibleForApprovalOffering).toBe(true);
    });

    it('CanUserActAsDesignatedSourceApprover checks per-graph Approve and designated user/role', async () => {
        const spy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        try {
            const dummyProvider = { ProviderType: 'Database' } as unknown as IMetadataProvider;
            expect(
                await CanUserActAsDesignatedSourceApprover(
                    STEWARD_USER,
                    GRAPH_ID,
                    { SourceApproverUserID: STEWARD_USER.ID, SourceApproverRoleID: null },
                    dummyProvider,
                ),
            ).toBe(true);
            expect(
                await CanUserActAsDesignatedSourceApprover(
                    STEWARD_USER,
                    GRAPH_ID,
                    { SourceApproverUserID: PROPOSER_USER.ID, SourceApproverRoleID: ROLE_POLICY_APPROVER_ID },
                    dummyProvider,
                ),
            ).toBe(true);
            expect(
                await CanUserActAsDesignatedSourceApprover(
                    PROPOSER_USER,
                    GRAPH_ID,
                    { SourceApproverUserID: STEWARD_USER.ID, SourceApproverRoleID: ROLE_POLICY_APPROVER_ID },
                    dummyProvider,
                ),
            ).toBe(false);
            expect(
                await CanUserActAsDesignatedSourceApprover(
                    OWNER_USER,
                    GRAPH_ID,
                    { SourceApproverUserID: STEWARD_USER.ID, SourceApproverRoleID: null },
                    dummyProvider,
                ),
            ).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    it('ProcessDocumentation promotes to Provisional with ReviewByDate under Auto / Auto With Audit', () => {
        const route = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Auto With Audit',
            SourceKind: 'ProcessDocumentation',
            SourceTrustCeiling: 'Verified Active',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            Now: FIXED_NOW,
        });
        expect(route.CanAutoPromote).toBe(true);
        expect(route.PromotionRoute).toBe('Provisional');
        expect(route.TargetStatus).toBe('Provisional');
        expect(route.RequiresAuditSample).toBe(true);
        expect(route.ReviewByDate?.toISOString()).toBe(
            ComputeProvisionalReviewByDate(FIXED_NOW, DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS).toISOString(),
        );
    });

    it('EmployeeStatement is ineligible for approval offering until backed by document source OR >= 2 distinct users', () => {
        expect(
            IsProposalEligibleForApprovalOffering({
                SourceKind: 'EmployeeStatement',
                HasDocumentSource: false,
                DistinctUserCount: 1,
            }).Eligible,
        ).toBe(false);

        expect(
            IsProposalEligibleForApprovalOffering({
                SourceKind: 'EmployeeStatement',
                HasDocumentSource: true,
                DistinctUserCount: 1,
            }).Eligible,
        ).toBe(true);

        expect(
            IsProposalEligibleForApprovalOffering({
                SourceKind: 'EmployeeStatement',
                HasDocumentSource: false,
                DistinctUserCount: 2,
            }).Eligible,
        ).toBe(true);

        const unbacked = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Auto',
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 1,
            SourceTrustCeiling: 'Verified Active',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(unbacked.EligibleForApprovalOffering).toBe(false);
        expect(unbacked.CanAutoPromote).toBe(false);
    });

    it('requires independent AI reviewer (AIReviewerModelID !== ProposingModelID) and sets RequiresAuditSample for Auto With Audit', () => {
        const sameModel = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Auto',
            SourceKind: 'GeneralReference',
            SourceTrustCeiling: 'Verified Active',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_A_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(sameModel.CanAutoPromote).toBe(false);

        const auditRoute = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Metric',
            DecisionClassMode: 'Auto With Audit',
            SourceKind: 'GeneralReference',
            SourceTrustCeiling: 'Verified Active',
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(auditRoute.CanAutoPromote).toBe(true);
        expect(auditRoute.RequiresAuditSample).toBe(true);
        expect(auditRoute.TargetStatus).toBe('Approved');
        expect(auditRoute.ApprovalMode).toBe('AI Reviewer');
    });
});

describe('CanonPromotionRouter — D41 Read-Only Autonomy Suggestions (Finding 610)', () => {
    it('suggests switching ONLY when DecisionCount >= min and AgreementRate > min (defaults 50 / 0.95, configurable via thresholds)', () => {
        const results = ComputeDecisionClassAutonomySuggestion([
            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept', CurrentMode: 'Review', DecisionCount: 49, AgreementRate: 0.99 },
            { GraphID: GRAPH_ID, DecisionClass: 'Create Graph Edge', CurrentMode: 'Review', DecisionCount: 50, AgreementRate: 0.95 },
            { GraphID: GRAPH_ID, DecisionClass: 'Add Synonym', CurrentMode: 'Review', DecisionCount: 50, AgreementRate: 0.96 },
            { GraphID: GRAPH_ID, DecisionClass: 'Revise Concept', CurrentMode: 'Auto With Audit', DecisionCount: 100, AgreementCount: 98 },
            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Policy', CurrentMode: 'Review', DecisionCount: 100, AgreementRate: 1.0, D32Blocked: true },
            { GraphID: GRAPH_ID, DecisionClass: 'Create Note', CurrentMode: 'Auto', DecisionCount: 100, AgreementRate: 0.99 },
        ]);

        expect(results[0].ShouldSuggest).toBe(false); // 49 < 50
        expect(results[1].ShouldSuggest).toBe(false); // 0.95 is NOT strictly > 0.95
        expect(results[2].ShouldSuggest).toBe(true);
        expect(results[2].SuggestedMode).toBe('Auto With Audit');
        expect(results[3].ShouldSuggest).toBe(true);
        expect(results[3].SuggestedMode).toBe('Auto');
        expect(results[4].ShouldSuggest).toBe(false); // D32 hard floor
        expect(results[5].ShouldSuggest).toBe(false); // already Auto

        // Finding 610: custom thresholds override defaults cleanly
        const custom = ComputeDecisionClassAutonomySuggestion(
            [{ GraphID: GRAPH_ID, DecisionClass: 'Add Synonym', CurrentMode: 'Review', DecisionCount: 10, AgreementRate: 0.85 }],
            { MinDecisionCount: 10, MinAgreementRate: 0.8 },
        );
        expect(custom[0].ShouldSuggest).toBe(true);
        expect(custom[0].SuggestedMode).toBe('Auto With Audit');
    });
});

describe('CanonPromotionRouter — D42 / D31 (FT #10) ApplyAutomaticProposalPromotion (Findings 587, 590, 591, 592)', () => {
    const REQUEST_ID = '44444444-4444-4444-8444-444444444499';

    function buildAutoPromotionFixture() {
        const observedFrames: string[] = [];
        let observedToken = '';
        let closedRequestInsideScope = false;

        const conceptState = {
            ID: CONCEPT_ID,
            GraphID: GRAPH_ID,
            ConceptType: 'Metric',
            AuthorityTierID: null as string | null,
            Status: 'Proposed' as MJGraphConceptEntity['Status'],
            ApprovalMode: null as MJGraphConceptEntity['ApprovalMode'],
            ApprovedByUserID: null as string | null,
            ApprovedAt: null as Date | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockImplementation(async () => {
                const aiFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION],
                    'MJ: Graph Concepts',
                );
                const polFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION],
                    'MJ: Graph Concepts',
                );
                if (aiFrame) {
                    observedFrames.push(aiFrame.operationKey);
                    observedToken = aiFrame.operationToken ?? '';
                    conceptState.ApprovalMode = 'AI Reviewer';
                    conceptState.ApprovedByUserID = null;
                    conceptState.ApprovedAt = FIXED_NOW;
                } else if (polFrame) {
                    observedFrames.push(polFrame.operationKey);
                    observedToken = polFrame.operationToken ?? '';
                    conceptState.ApprovalMode = 'Policy';
                    conceptState.ApprovedByUserID = null;
                    conceptState.ApprovedAt = FIXED_NOW;
                }
                return true;
            }),
        };

        const requestState = {
            ID: REQUEST_ID,
            Status: 'Requested',
            Response: null as string | null,
            ResponseData: null as string | null,
            ResponseByUserID: 'stale-user' as string | null,
            RespondedAt: null as Date | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockImplementation(async () => {
                closedRequestInsideScope = ServerOperationScopeManager.Instance.IsOperationActive(
                    [GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION],
                    'MJ: AI Agent Requests',
                );
                return true;
            }),
        };

        const proposal = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval',
            SourceTrustCeiling: 'Approved Canon',
            DistinctUserCount: 3,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ApprovalRequestID: REQUEST_ID,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
            PromotionRoute: null as string | null,
            ReviewByDate: null as Date | null,
            AppliedAt: null as Date | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;

        const provider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            Entities: [],
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return {
                        Success: true,
                        Results: [{
                            ID: proposal.ID,
                            UserID: PROPOSER_USER.ID,
                            Status: proposal.Status,
                            ProposalType: proposal.ProposalType,
                            SourceTrustCeiling: proposal.SourceTrustCeiling,
                            DistinctUserCount: proposal.DistinctUserCount,
                            ProposingModelID: proposal.ProposingModelID,
                            AIReviewerModelID: proposal.AIReviewerModelID,
                            AIReviewerDecision: proposal.AIReviewerDecision,
                            AppliedGraphConceptID: proposal.AppliedGraphConceptID,
                            AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
                            ApprovalRequestID: proposal.ApprovalRequestID,
                            ProposedPayload: proposal.ProposedPayload,
                            PrimaryScopeEntityID: null,
                            PrimaryScopeRecordID: null,
                        }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    const filter = String(params.ExtraFilter ?? '');
                    const rows = [
                        { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Metric', Mode: 'Auto' },
                        { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' },
                    ];
                    return {
                        Success: true,
                        Results: filter.includes(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                            ? rows.filter((r) => r.DecisionClass === GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                            : rows,
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'cc-1' }],
                    };
                }
                if (params.EntityName === 'MJ: Content Item Chunks') return { Success: true, Results: [{ ID: 'cc-1', ContentItemID: 'ci-1' }] };
                if (params.EntityName === 'MJ: Content Items') return { Success: true, Results: [{ ID: 'ci-1', ContentSourceID: 'cs-1' }] };
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [{ ID: 'cs-1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }],
                    };
                }
                if (params.EntityName === 'MJ: Users') {
                    return {
                        Success: true,
                        Results: [{ ID: PROPOSER_USER.ID, Name: PROPOSER_USER.Name, Email: 'p@test.local', Type: 'User', IsActive: true }],
                    };
                }
                return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0 };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: Graph Concepts') return conceptState;
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return proposal;
                if (name === 'MJ: AI Agent Requests') return requestState;
                throw new Error(`Unexpected entity ${name}`);
            }),
        } as unknown as IMetadataProvider;

        return {
            provider,
            proposal,
            conceptState,
            requestState,
            getObservedFrames: () => observedFrames,
            getObservedToken: () => observedToken,
            didCloseRequestInsideScope: () => closedRequestInsideScope,
        };
    }

    it('Frozen Test #10 + Finding 590: locks proposal in tx, verifies A36 Use + A43 status, resolves DB facts, stamps non-human ApprovalMode, and closes ApprovalRequestID as Approved (ResponseByUserID=null)', async () => {
        const fx = buildAutoPromotionFixture();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const useSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);

        try {
            // 1. Non-transactional provider -> refused (Finding 590)
            const nonTxProvider = { ...fx.provider, SupportsEntityTransactions: false } as unknown as IMetadataProvider;
            await expect(
                ApplyAutomaticProposalPromotion({ Proposal: fx.proposal, Now: FIXED_NOW }, STEWARD_USER, nonTxProvider),
            ).rejects.toThrow(/entity-transaction-capable provider/i);

            // 2. User lacking Use permission -> refused (A36 / Finding 590)
            useSpy.mockResolvedValueOnce(false);
            await expect(
                ApplyAutomaticProposalPromotion({ Proposal: fx.proposal, Now: FIXED_NOW }, PROPOSER_USER, fx.provider),
            ).rejects.toThrow(/lacks Use permission/i);

            // 3. Deprecated target concept -> refused (A43 / Finding 590)
            fx.conceptState.Status = 'Deprecated';
            await expect(
                ApplyAutomaticProposalPromotion({ Proposal: fx.proposal, Now: FIXED_NOW }, STEWARD_USER, fx.provider),
            ).rejects.toThrow(/Cannot auto-promote/i);
            fx.conceptState.Status = 'Proposed';

            // 4. Legitimate Auto promotion succeeds, binds operationToken, and closes ApprovalRequestID as Approved (ResponseByUserID=null)
            const res = await ApplyAutomaticProposalPromotion(
                { Proposal: fx.proposal, Now: FIXED_NOW },
                STEWARD_USER,
                fx.provider,
            );

            expect(res.Promoted).toBe(true);
            expect(res.TargetStatus).toBe('Approved');
            expect(res.ApprovalMode).toBe('AI Reviewer');
            expect(fx.getObservedFrames()).toEqual([GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION]);
            expect(fx.getObservedToken()).toBe(`${PROPOSAL_ID}|${STEWARD_USER.ID}`);
            expect(fx.conceptState.Status).toBe('Approved');
            expect(fx.conceptState.ApprovalMode).toBe('AI Reviewer');
            expect(fx.conceptState.ApprovedByUserID).toBeNull();
            expect(fx.proposal.Status).toBe('Applied');
            expect(fx.proposal.PromotionRoute).toBe('Approved by Policy');
            expect(fx.didCloseRequestInsideScope()).toBe(true);
            expect(fx.requestState.Status).toBe('Approved');
            expect(fx.requestState.ResponseByUserID).toBeNull();
            expect(fx.requestState.ResponseData).toContain('"automaticPromotion":true');
        } finally {
            vi.restoreAllMocks();
        }
    });
});

describe('LearningCycleProposalMaterializer — Wave 5 Provisional ReviewByDate & D54 Note Promotion', () => {
    it('stamps ReviewByDate (+30 days default) when settling Provisional and opens AI_AGENT_NOTE_CANON_PROMOTION_OPERATION on Promote To Canon', async () => {
        let sawNoteCanonScope = false;
        const conceptState = {
            ID: CONCEPT_ID,
            GraphID: GRAPH_ID,
            Name: 'Metric Concept',
            Status: 'Proposed' as MJGraphConceptEntity['Status'],
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const edgeState = {
            ID: EDGE_ID,
            GraphID: GRAPH_ID,
            Status: 'Proposed' as MJGraphEdgeEntity['Status'],
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const noteState = {
            ID: NOTE_ID,
            IsCanonical: false,
            Status: 'Pending' as MJAIAgentNoteEntity['Status'],
            OriginProposalID: null as string | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockImplementation(async () => {
                sawNoteCanonScope = ServerOperationScopeManager.Instance.IsOperationActive(
                    [AI_AGENT_NOTE_CANON_PROMOTION_OPERATION],
                    'MJ: AI Agent Notes',
                    OWNER_USER,
                );
                return true;
            }),
        };

        const conceptProposal = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_ID,
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            AppliedNoteID: null,
            ApprovalRequestID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
            ReviewByDate: null as Date | null,
            AppliedAt: null as Date | null,
            HumanOverruleReason: null as string | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;

        const noteProposal = {
            ID: '44444444-4444-4444-8444-444444444445',
            ProposalType: 'Promote To Canon',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            AppliedNoteID: NOTE_ID,
            ApprovalRequestID: null,
            ProposedPayload: JSON.stringify({}),
            ReviewByDate: null as Date | null,
            AppliedAt: null as Date | null,
            HumanOverruleReason: null as string | null,
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;

        const proposalsById = new Map<string, MJAIAgentLearningCycleProposalEntity>([
            [conceptProposal.ID, conceptProposal],
            [noteProposal.ID, noteProposal],
        ]);

        const provider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            Authorizations: [],
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    const filterStr = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                    const match = Array.from(proposalsById.values()).find((p) => filterStr.includes(p.ID));
                    return {
                        Success: true,
                        Results: match ? [{ ID: match.ID, Status: match.Status, ProposalType: match.ProposalType }] : [],
                    };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return { Success: true, Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'chunk-1' }] };
                }
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    return { Success: true, Results: [{ ID: 'chunk-1', ContentItemID: 'item-1' }] };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: [{ ID: 'item-1', ContentSourceID: 'cs-1' }] };
                }
                if (params.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'cs-1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }] };
                }
                if (params.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: PROPOSER_USER.ID, Name: PROPOSER_USER.Name, Email: 'p@test.local', Type: 'User', IsActive: true }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: Graph Concepts') return conceptState;
                if (name === 'MJ: Graph Edges') return edgeState;
                if (name === 'MJ: AI Agent Notes') return noteState;
                if (name === 'MJ: AI Agent Learning Cycle Proposals') {
                    let loadedRef: MJAIAgentLearningCycleProposalEntity | null = null;
                    return {
                        get ID() { return loadedRef?.ID ?? ''; },
                        get UserID() { return loadedRef?.UserID ?? null; },
                        get ProposalType() { return loadedRef?.ProposalType ?? 'Create Canon Concept'; },
                        get ProposedPayload() { return loadedRef?.ProposedPayload ?? null; },
                        get Status() { return loadedRef?.Status ?? 'Draft'; },
                        set Status(v: MJAIAgentLearningCycleProposalEntity['Status']) { if (loadedRef) loadedRef.Status = v; },
                        get AppliedAt() { return loadedRef?.AppliedAt ?? null; },
                        set AppliedAt(v: Date | null) { if (loadedRef) loadedRef.AppliedAt = v; },
                        get HumanOverruleReason() { return loadedRef?.HumanOverruleReason ?? null; },
                        set HumanOverruleReason(v: string | null) { if (loadedRef) loadedRef.HumanOverruleReason = v; },
                        get AppliedGraphConceptID() { return loadedRef?.AppliedGraphConceptID ?? null; },
                        set AppliedGraphConceptID(v: string | null) { if (loadedRef) loadedRef.AppliedGraphConceptID = v; },
                        get AppliedGraphEdgeID() { return loadedRef?.AppliedGraphEdgeID ?? null; },
                        set AppliedGraphEdgeID(v: string | null) { if (loadedRef) loadedRef.AppliedGraphEdgeID = v; },
                        get ReviewByDate() { return loadedRef?.ReviewByDate ?? null; },
                        set ReviewByDate(v: Date | null) { if (loadedRef) loadedRef.ReviewByDate = v; },
                        InnerLoad: async (key: CompositeKey) => {
                            const id = String(key.KeyValuePairs[0]?.Value ?? '');
                            loadedRef = Array.from(proposalsById.values()).find((p) => UUIDsEqual(p.ID, id)) ?? null;
                            return loadedRef !== null;
                        },
                        Save: async () => true,
                    };
                }
                throw new Error(`Unexpected entity ${name}`);
            }),
        } as unknown as IMetadataProvider;

        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        try {
            const provResult = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(conceptProposal, 'Provisional', OWNER_USER, provider),
            );
            expect(provResult.Settled).toBe(true);
            expect(provResult.TargetStatus).toBe('Provisional');
            expect(conceptState.Status).toBe('Provisional');
            expect(conceptProposal.ReviewByDate).toBeInstanceOf(Date);
            const deltaDays = Math.round(
                ((conceptProposal.ReviewByDate as Date).getTime() - Date.now()) / 86_400_000,
            );
            expect(deltaDays).toBeGreaterThanOrEqual(29);
            expect(deltaDays).toBeLessThanOrEqual(31);

            const noteResult = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(noteProposal, 'Approved', OWNER_USER, provider),
            );
            expect(noteResult.Settled).toBe(true);
            expect(sawNoteCanonScope).toBe(true);
            expect(noteState.IsCanonical).toBe(true);
            expect(noteState.Status).toBe('Active');
        } finally {
            approveSpy.mockRestore();
            sysSpy.mockRestore();
        }
    });

    it('Findings 610, 644, 664, 687, 691 & 704: reads Knowledge Hub autonomy settings, logs out-of-range/failed/missing reads without unscoped queries, and blocks Graph:ExternalAudience internally', async () => {
        const seenSettingsFilters: string[] = [];
        const settingsProvider = {
            EntityByName: (name: string) =>
                name === 'MJ: Application Settings' || name === 'MJ: Applications'
                    ? { ID: `e-${name}`, Name: name }
                    : undefined,
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                seenSettingsFilters.push(String(params.ExtraFilter ?? ''));
                return {
                    Success: true,
                    Results: [
                        { Name: 'canon.autonomySuggestion.minDecisionCount', Value: '15' },
                        { Name: 'canon.autonomySuggestion.minAgreementRate', Value: '0.85' },
                    ],
                };
            }),
        } as unknown as IMetadataProvider;
        const thresholds = await ReadAutonomySuggestionThresholds(OWNER_USER, settingsProvider);
        expect(thresholds).toEqual({ MinDecisionCount: 15, MinAgreementRate: 0.85 });
        expect(seenSettingsFilters[0]).toContain("[ApplicationID] = 'app-kh'");

        const suggestions = await ComputeDecisionClassAutonomySuggestionsFromSettings(
            [
                { GraphID: GRAPH_ID, DecisionClass: 'Add Synonym', CurrentMode: 'Review', DecisionCount: 20, AgreementCount: 18 },
                { GraphID: GRAPH_ID, DecisionClass: 'Graph:ExternalAudience', CurrentMode: 'Review', DecisionCount: 100, AgreementCount: 100, D32Blocked: false },
                { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Policy', CurrentMode: 'Review', DecisionCount: 100, AgreementCount: 100, D32Blocked: false },
            ],
            OWNER_USER,
            settingsProvider,
        );
        expect(suggestions[0].ShouldSuggest).toBe(true);
        expect(suggestions[0].SuggestedMode).toBe('Auto With Audit');
        expect(suggestions[1].ShouldSuggest).toBe(false);
        expect(suggestions[2].ShouldSuggest).toBe(false);

        // Findings 664, 687, 691 & 704: missing MJ: Applications metadata, failed settings read, missing KH app, and out-of-range values log via LogError and never run unscoped settings queries
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const noAppsRunView = vi.fn().mockResolvedValue({ Success: true, Results: [] });
            const noAppsMetaProvider = {
                EntityByName: (name: string) => (name === 'MJ: Application Settings' ? { ID: 'e-s', Name: name } : undefined),
                RunView: noAppsRunView,
            } as unknown as IMetadataProvider;
            expect(await ReadAutonomySuggestionThresholds(OWNER_USER, noAppsMetaProvider)).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
            expect(noAppsRunView).not.toHaveBeenCalled();
            expect(errSpy).toHaveBeenCalled();

            errSpy.mockClear();
            const badSettingsProvider = {
                EntityByName: (name: string) =>
                    name === 'MJ: Application Settings' || name === 'MJ: Applications' ? { ID: `e-${name}`, Name: name } : undefined,
                RunView: vi.fn().mockImplementation(async (params: RunViewParams) =>
                    params.EntityName === 'MJ: Applications'
                        ? { Success: true, Results: [{ ID: 'app-kh' }] }
                        : { Success: false, ErrorMessage: 'DB timeout' },
                ),
            } as unknown as IMetadataProvider;
            expect(await ReadAutonomySuggestionThresholds(OWNER_USER, badSettingsProvider)).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
            expect(errSpy).toHaveBeenCalled();

            errSpy.mockClear();
            const outOfRangeProvider = {
                EntityByName: (name: string) =>
                    name === 'MJ: Application Settings' || name === 'MJ: Applications' ? { ID: `e-${name}`, Name: name } : undefined,
                RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
                    return {
                        Success: true,
                        Results: [
                            { Name: 'canon.autonomySuggestion.minDecisionCount', Value: '0' },
                            { Name: 'canon.autonomySuggestion.minAgreementRate', Value: '1.5' },
                        ],
                    };
                }),
            } as unknown as IMetadataProvider;
            expect(await ReadAutonomySuggestionThresholds(OWNER_USER, outOfRangeProvider)).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
            expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('canon.autonomySuggestion.minDecisionCount'));
            expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('canon.autonomySuggestion.minAgreementRate'));

            errSpy.mockClear();
            const missingKhRunView = vi.fn().mockResolvedValue({ Success: true, Results: [] });
            const missingKhProvider = {
                EntityByName: (name: string) =>
                    name === 'MJ: Application Settings' || name === 'MJ: Applications' ? { ID: `e-${name}`, Name: name } : undefined,
                RunView: missingKhRunView,
            } as unknown as IMetadataProvider;
            expect(await ReadAutonomySuggestionThresholds(OWNER_USER, missingKhProvider)).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
            expect(missingKhRunView).toHaveBeenCalledTimes(1);
            expect(errSpy).toHaveBeenCalled();
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Findings 636, 647, 668 & 672: names Graph:ExternalAudience in D32, fails closed on unset approver, and makes zero saves if linked ApprovalRequestID is closed', async () => {
        const extBlock = EvaluateD32AutoApprovalBlock({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Term',
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
        });
        expect(extBlock.Blocked).toBe(true);
        expect(extBlock.Reasons.join(' ')).toContain('Graph:ExternalAudience');
        expect(extBlock.Reasons.join(' ')).not.toContain('AllowAutoApprovalForExternalAudience');

        const stubProvider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const noApproverResult = await CanUserActAsDesignatedSourceApprover(
            STEWARD_USER,
            GRAPH_ID,
            { SourceApproverUserID: null, SourceApproverRoleID: null },
            stubProvider,
        );
        expect(noApproverResult).toBe(false);

        const closedReqId = 'aaaa1111-1111-4111-8111-111111111199';
        const closedReqProposal = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ApprovalRequestID: closedReqId,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
            SourceTrustCeiling: 'Verified Active',
            DistinctUserCount: 2,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        const closedReqConceptSave = vi.fn().mockResolvedValue(true);
        const closedReqSave = vi.fn().mockResolvedValue(true);
        const closedReqProvider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn().mockResolvedValue({ Commit: vi.fn(), Rollback: vi.fn() }),
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') return { Success: true, Results: [closedReqProposal] };
                if (p.EntityName === 'MJ: Graph Decision Classes') {
                    return {
                        Success: true,
                        Results: [
                            { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto' },
                            { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') return { Success: true, Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'chunk-1' }] };
                if (p.EntityName === 'MJ: Content Item Chunks') return { Success: true, Results: [{ ID: 'chunk-1', ContentItemID: 'item-1' }] };
                if (p.EntityName === 'MJ: Content Items') return { Success: true, Results: [{ ID: 'item-1', ContentSourceID: 'cs-1' }] };
                if (p.EntityName === 'MJ: Content Sources') return { Success: true, Results: [{ ID: 'cs-1', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }] };
                if (p.EntityName === 'MJ: Users') return { Success: true, Results: [{ ID: PROPOSER_USER.ID, Name: PROPOSER_USER.Name, Email: 'p@test.local', Type: 'User', IsActive: true }] };
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: Graph Concepts') return { ID: CONCEPT_ID, GraphID: GRAPH_ID, ConceptType: 'Term', Status: 'Proposed', InnerLoad: async () => true, Save: closedReqConceptSave };
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return closedReqProposal;
                if (name === 'MJ: AI Agent Requests') return { ID: closedReqId, Status: 'Rejected', InnerLoad: async () => true, Save: closedReqSave };
                throw new Error(`Unexpected ${name}`);
            }),
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const useSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        try {
            await expect(
                ApplyAutomaticProposalPromotion({ Proposal: closedReqProposal, Now: FIXED_NOW }, STEWARD_USER, closedReqProvider),
            ).rejects.toThrow(/expected 'Requested'/i);
            expect(closedReqProposal.Save).not.toHaveBeenCalled();
            expect(closedReqSave).not.toHaveBeenCalled();
            expect(closedReqConceptSave).not.toHaveBeenCalled();
        } finally {
            sysSpy.mockRestore();
            useSpy.mockRestore();
        }
    });

    it('Finding 678: refuses Approved settlement on ProcessDocumentation Create proposal with no existing applied target', async () => {
        const createProp = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            PrimaryScopeEntityID: 'e-MJ: Graphs',
            PrimaryScopeRecordID: GRAPH_ID,
            AppliedGraphConceptID: null,
            AppliedGraphEdgeID: null,
            ApprovalRequestID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, name: 'SOP Step', conceptTypeId: 'ct-term' }),
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;
        const provider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return { Success: true, Results: [{ ID: 'ps-1', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'chunk-sop' }] };
                }
                if (p.EntityName === 'MJ: Content Item Chunks') return { Success: true, Results: [{ ID: 'chunk-sop', ContentItemID: 'item-sop' }] };
                if (p.EntityName === 'MJ: Content Items') return { Success: true, Results: [{ ID: 'item-sop', ContentSourceID: 'cs-sop' }] };
                if (p.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'cs-sop', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceKind: 'ProcessDocumentation', SourceTrustTier: 'Verified Active' } }) }] };
                }
                if (p.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: PROPOSER_USER.ID, Name: PROPOSER_USER.Name, Email: 'p@test.local', Type: 'User', IsActive: true }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return createProp;
                if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                throw new Error(`Unexpected ${name}`);
            }),
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        try {
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(createProp, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/must be settled as 'Provisional' before ratification to 'Approved'/i);
            expect(createProp.Save).not.toHaveBeenCalled();
        } finally {
            sysSpy.mockRestore();
            approveSpy.mockRestore();
        }
    });

    it('Q3 & Q4 (Slice 5): blocks auto-promotion and direct Approved on unbacked Taxonomy Import, caps at Provisional, and resolves tier only from Content Source or approver', async () => {
        // 1. EvaluatePromotionRoute: even under Auto mode + external opt-in + independent AI Approve + Verified trust,
        //    unbacked Taxonomy Import NEVER auto-promotes (Q4: a person still approves and settles at Provisional).
        const route = EvaluatePromotionRoute({
            ProposalType: 'Create Canon Concept',
            ConceptTypeName: 'Term',
            DecisionClassMode: 'Auto',
            SourceKind: 'EmployeeStatement',
            HasDocumentSource: false,
            DistinctUserCount: 0,
            SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
            SourceTrustCeiling: 'Verified Active',
            ExternalAudienceGraph: false,
            AllowAutoApprovalForExternalAudience: true,
            ProposingModelID: MODEL_A_ID,
            AIReviewerModelID: MODEL_B_ID,
            AIReviewerDecision: 'Approve',
        });
        expect(route.CanAutoPromote).toBe(false);
        expect(route.PromotionRoute).toBe('Provisional');
        expect(route.TargetStatus).toBe('Proposed');
        expect(route.Reasons.join(' ')).toMatch(/Taxonomy Import.*human approval.*Provisional/i);

        // 2. Settlement of unbacked Taxonomy Import: ignores forged payload.authorityTierId (Q3),
        //    refuses Approved (Q4), settles Provisional with null tier or approver-supplied tier, and validates Content Source tier!
        const BYLAWS_TIER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const SOP_TIER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
        const INACTIVE_TIER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
        const FORGED_FILE_TIER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
        const savedConcepts: Array<Record<string, unknown>> = [];

        const makeProposal = (opts: { readonly id: string; readonly hasContentSource: boolean }) =>
            ({
                ID: opts.id,
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                Status: 'Awaiting Approval',
                UserID: PROPOSER_USER.ID,
                PrimaryScopeEntityID: 'e-MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                AppliedGraphConceptID: null,
                AppliedGraphEdgeID: null,
                ApprovalRequestID: null,
                Claim: 'Imported KPI claim',
                ProposedPayload: JSON.stringify({
                    graphId: GRAPH_ID,
                    name: 'Imported Metric',
                    conceptTypeId: 'ct-metric',
                    authorityTierId: FORGED_FILE_TIER_ID,
                }),
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            }) as unknown as MJAIAgentLearningCycleProposalEntity;

        const propUnbacked = makeProposal({ id: '44444444-4444-4444-8444-444444444451', hasContentSource: false });
        const propSourced = makeProposal({ id: '44444444-4444-4444-8444-444444444452', hasContentSource: true });
        const propRatifyBackedId = '44444444-4444-4444-8444-444444444454';
        let currentActingUser: UserInfo = STEWARD_USER;
        let enforceSaveRatificationGuard = false;

        const tiers = [
            { ID: BYLAWS_TIER_ID, Name: 'Bylaws', Rank: 100, Status: 'Active' },
            { ID: SOP_TIER_ID, Name: 'Executive SOP', Rank: 60, Status: 'Active' },
            { ID: INACTIVE_TIER_ID, Name: 'Retired Tier', Rank: 10, Status: 'Inactive' },
        ];

        let activeProp: MJAIAgentLearningCycleProposalEntity = propUnbacked;
        const provider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                const filter = String(p.ExtraFilter ?? '');
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    if (filter.includes("[Status] = 'Applied'") && filter.includes(TAXONOMY_IMPORT_SAMPLER_STRATEGY)) {
                        const targetMatch = savedConcepts.find((c) => filter.includes(String(c['ID'])));
                        const appliedMatches = targetMatch && targetMatch['OriginProposalId']
                            ? [{ ID: targetMatch['OriginProposalId'], ApprovalRequestID: null }]
                            : [];
                        return { Success: true, Results: appliedMatches };
                    }
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: activeProp.ID,
                                UserID: activeProp.UserID,
                                Status: activeProp.Status,
                                ProposalType: activeProp.ProposalType,
                                SamplerStrategy: activeProp.SamplerStrategy,
                                SourceTrustCeiling: activeProp.SourceTrustCeiling,
                                DistinctUserCount: 0,
                                AppliedGraphConceptID: activeProp.AppliedGraphConceptID,
                                AppliedGraphEdgeID: activeProp.AppliedGraphEdgeID,
                                ApprovalRequestID: activeProp.ApprovalRequestID,
                                ProposedPayload: activeProp.ProposedPayload,
                                PrimaryScopeEntityID: 'e-MJ: Graphs',
                                PrimaryScopeRecordID: GRAPH_ID,
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    const matchedConcept = savedConcepts.find((c) => filter.includes(String(c['ID'])));
                    return { Success: true, Results: matchedConcept ? [matchedConcept] : [] };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    if (filter.includes(propSourced.ID) || filter.includes(propRatifyBackedId)) {
                        return {
                            Success: true,
                            Results: [{ ID: 'ps-src', SourceEntityID: 'e-MJ: Content Item Chunks', SourceRecordID: 'chunk-bylaws' }],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                if (p.EntityName === 'MJ: Content Item Chunks') {
                    return { Success: true, Results: [{ ID: 'chunk-bylaws', ContentItemID: 'item-bylaws' }] };
                }
                if (p.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: [{ ID: 'item-bylaws', ContentSourceID: 'cs-bylaws' }] };
                }
                if (p.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'cs-bylaws',
                                Configuration: JSON.stringify({
                                    GraphOverlay: {
                                        Enabled: true,
                                        SourceKind: 'ProcessDocumentation',
                                        SourceTrustTier: 'Verified Active',
                                        AuthorityTier: 'Bylaws',
                                    },
                                }),
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Graph Authority Tiers') {
                    const matched = tiers.filter((t) => filter.includes(t.ID) || filter.includes(t.Name));
                    return { Success: true, Results: matched };
                }
                if (p.EntityName === 'MJ: Users') {
                    const userId = filter.includes(OWNER_USER.ID) ? OWNER_USER.ID : PROPOSER_USER.ID;
                    return {
                        Success: true,
                        Results: [{ ID: userId, Name: userId, Email: 'p@test.local', Type: 'User', IsActive: true }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return activeProp;
                if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                if (name === 'MJ: Graph Concepts') {
                    const rec: Record<string, unknown> = {
                        ID: `concept-${savedConcepts.length + 1}`,
                        ApprovedByUserID: null as string | null,
                        NewRecord: vi.fn(),
                        InnerLoad: vi.fn().mockImplementation(async (key: CompositeKey) => {
                            const lookupId = key?.KeyValuePairs?.[0]?.Value;
                            const found = savedConcepts.find((c) => c['ID'] === lookupId);
                            if (!found) return false;
                            for (const [k, v] of Object.entries(found)) {
                                if (typeof v !== 'function') {
                                    rec[k] = v;
                                }
                            }
                            return true;
                        }),
                        Save: vi.fn().mockImplementation(async () => {
                            if (enforceSaveRatificationGuard && rec['Status'] === 'Approved') {
                                const priorMatch = savedConcepts.find((c) => c['ID'] === rec['ID']);
                                if (priorMatch?.['Status'] === 'Provisional') {
                                    const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                                        {
                                            TargetKind: 'Concept',
                                            TargetID: String(rec['ID']),
                                            ActingUser: currentActingUser,
                                            KnownApprovedByUserID:
                                                typeof priorMatch['ApprovedByUserID'] === 'string'
                                                    ? priorMatch['ApprovedByUserID']
                                                    : null,
                                        },
                                        provider,
                                    );
                                    if (refusal) {
                                        throw new Error(refusal);
                                    }
                                }
                            }
                            const existingIdx = savedConcepts.findIndex((c) => c['ID'] === rec['ID']);
                            if (existingIdx >= 0) {
                                savedConcepts[existingIdx] = { ...rec };
                            } else {
                                savedConcepts.push({ ...rec });
                            }
                            return true;
                        }),
                    };
                    return rec;
                }
                throw new Error(`Unexpected ${name}`);
            }),
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        try {
            // (a) Direct 'Approved' on unbacked Taxonomy Import is refused (Q4)
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(propUnbacked, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/Provisional/i);

            // (b) 'Provisional' succeeds and IGNORES payload.authorityTierId -> AuthorityTierID = null (Q3 + Q4)
            const provUnbacked = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propUnbacked, 'Provisional', STEWARD_USER, provider),
            );
            expect(provUnbacked.Settled).toBe(true);
            expect(savedConcepts[0]['Status']).toBe('Provisional');
            expect(savedConcepts[0]['AuthorityTierID']).toBeNull();
            savedConcepts[0]['OriginProposalId'] = propUnbacked.ID;
            savedConcepts[0]['ApprovedByUserID'] = STEWARD_USER.ID;

            // (b2) 1332: Ratifying that unbacked Provisional Taxonomy Import concept to 'Approved'
            //      without document backing REFUSES the SAME approver (STEWARD_USER), and SUCCEEDS with a second person!
            const propRatifyUnbacked = makeProposal({
                id: '44444444-4444-4444-8444-444444444453',
                hasContentSource: false,
            });
            propRatifyUnbacked.AppliedGraphConceptID = String(savedConcepts[0]['ID']);
            activeProp = propRatifyUnbacked;
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(propRatifyUnbacked, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/second person distinct from the initial approver/i);

            const secondApprover = {
                ID: '99999999-9999-4999-8999-999999999994',
                Name: 'SecondSteward',
                Type: 'User',
                IsActive: true,
                UserRoles: [],
            } as unknown as UserInfo;
            propRatifyUnbacked.Status = 'Awaiting Approval';
            currentActingUser = secondApprover;
            enforceSaveRatificationGuard = true;
            const ratifiedBySecondHuman = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propRatifyUnbacked, 'Approved', secondApprover, provider),
            );
            expect(ratifiedBySecondHuman.Settled).toBe(true);
            expect(ratifiedBySecondHuman.TargetStatus).toBe('Approved');
            expect(savedConcepts[0]['Status']).toBe('Approved');

            // (b3) Backed follow-up Ratify Provisional Item (carrying its own document source) SUCCEEDS even
            //      when settled by the initial Provisional approver (STEWARD_USER) AND enforces EntityServer scope!
            savedConcepts[0]['Status'] = 'Provisional';
            const propRatifyBacked = makeProposal({
                id: propRatifyBackedId,
                hasContentSource: true,
            });
            propRatifyBacked.ProposalType = 'Ratify Provisional Item';
            propRatifyBacked.AppliedGraphConceptID = String(savedConcepts[0]['ID']);
            activeProp = propRatifyBacked;
            currentActingUser = STEWARD_USER;
            // Outside settlement scope, direct same-user ratification still fails closed:
            const directRefusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                {
                    TargetKind: 'Concept',
                    TargetID: String(savedConcepts[0]['ID']),
                    ActingUser: STEWARD_USER,
                    KnownApprovedByUserID: STEWARD_USER.ID,
                },
                provider,
            );
            expect(directRefusal).toMatch(/second person distinct from the initial approver/i);
            // Inside backed follow-up settlement scope, entity-server Save check sees the server scope and succeeds:
            const ratifiedWithExternalDoc = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propRatifyBacked, 'Approved', STEWARD_USER, provider),
            );
            expect(ratifiedWithExternalDoc.Settled).toBe(true);
            expect(savedConcepts[0]['Status']).toBe('Approved');
            enforceSaveRatificationGuard = false;
            activeProp = propUnbacked;

            // (c) Inactive/unknown approver authorityTierId is refused
            propUnbacked.Status = 'Awaiting Approval';
            propUnbacked.AppliedGraphConceptID = null;
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(propUnbacked, 'Provisional', STEWARD_USER, provider, {
                        ResponseData: { authorityTierId: INACTIVE_TIER_ID },
                    }),
                ),
            ).rejects.toThrow(/cannot assign non-Active authority tier/i);

            // (d) Valid approver authorityTierId succeeds and overrides null/source tier (Q3)
            propUnbacked.Status = 'Awaiting Approval';
            propUnbacked.AppliedGraphConceptID = null;
            const provWithApproverTier = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propUnbacked, 'Provisional', STEWARD_USER, provider, {
                    ResponseData: { authorityTierId: SOP_TIER_ID },
                }),
            );
            expect(provWithApproverTier.Settled).toBe(true);
            expect(savedConcepts[1]['AuthorityTierID']).toBe(SOP_TIER_ID);

            // (e) Verified Content Source supplies Bylaws AuthorityTierID automatically (ignoring forged file tier, Q3)
            activeProp = propSourced;
            const provWithSourceTier = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propSourced, 'Provisional', STEWARD_USER, provider),
            );
            expect(provWithSourceTier.Settled).toBe(true);
            expect(savedConcepts[2]['AuthorityTierID']).toBe(BYLAWS_TIER_ID);

            // (f) H2: Malformed / non-UUID approver authorityTierId is refused loudly
            activeProp = propUnbacked;
            propUnbacked.Status = 'Awaiting Approval';
            propUnbacked.AppliedGraphConceptID = null;
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(propUnbacked, 'Provisional', STEWARD_USER, provider, {
                        ResponseData: { authorityTierId: 'not-a-valid-uuid' },
                    }),
                ),
            ).rejects.toThrow(/received invalid authorityTierId/i);

            // (g) C2: Document-backed Taxonomy Import still blocks auto-promotion when persisted SourceTrustCeiling is Untrusted External
            const routeUntrustedImport = EvaluatePromotionRoute({
                ProposalType: 'Create Canon Concept',
                ConceptTypeName: 'Term',
                ContradictsApproved: false,
                SupersedesApproved: false,
                ExternalAudienceGraph: false,
                AllowAutoApprovalForExternalAudience: false,
                SourceTrustCeiling: 'Untrusted External',
                SourceKind: 'GeneralReference',
                HasDocumentSource: true,
                DistinctUserCount: 1,
                SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                DecisionClassMode: 'Auto',
                ProposingModelID: MODEL_A_ID,
                AIReviewerModelID: MODEL_B_ID,
                AIReviewerDecision: 'Approve',
            });
            expect(routeUntrustedImport.CanAutoPromote).toBe(false);
            expect(routeUntrustedImport.PromotionRoute).toBe('Human');
        } finally {
            sysSpy.mockRestore();
            approveSpy.mockRestore();
        }
    });

    it('1354, 1355, Should-fix #1 & #4: blocks two-save Provisional->Proposed->Approved self-ratification via Record Changes, rejects disabled/other-graph/Proposed SourcedFrom backing, and logs missing ledger metadata', async () => {
        const SECOND_USER = {
            ID: '99999999-9999-4999-8999-999999999994',
            Name: 'SecondSteward',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo;
        const THIRD_USER = {
            ID: '99999999-9999-4999-8999-999999999995',
            Name: 'ThirdSteward',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        } as unknown as UserInfo;
        const UNREADABLE_ITEM_ID = 'item-secret-1';
        const READABLE_ITEM_ID = 'item-readable-1';
        const DISABLED_CS_ID = 'cs-disabled-1';
        const ENABLED_CS_ID = 'cs-enabled-1';
        const OTHER_GRAPH_ID = '11111111-1111-4111-8111-111111111999';
        const CONCEPT_TARGET_ID = '77777777-7777-4777-8777-777777777701';
        const ORIGIN_PROP_ID = '77777777-7777-4777-8777-777777777702';
        const RATIFY_PROP_ID = '77777777-7777-4777-8777-777777777703';
        const PRE_IMPORT_ISO = '2026-12-07T00:30:00.000Z';
        const ORIGIN_CREATED_ISO = '2026-12-07T00:50:00.000Z';
        const ORIGIN_APPLIED_ISO = '2026-12-07T01:00:00.000Z';
        const POST_IMPORT_ISO = '2026-12-07T01:30:00.000Z';

        let conceptRowStatus: MJAIAgentLearningCycleProposalEntity['Status'] | 'Provisional' | 'Proposed' | 'Approved' = 'Proposed';
        const conceptApprovedByUserId: string | null = null; // cleared when saved Provisional -> Proposed!
        let ratifySamplerStrategy: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] = 'Provisional Expiry';
        let ratifyProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'] = 'Create Canon Concept';
        let ratifyHasDisabledSource = false;
        let ratifyHasOtherGraphSource = false;
        let ratifyHasSystemUnreadableSource = false;
        let sourcedFromEdges: Array<Record<string, unknown>> = [];
        let edgeRecordChangesByEdgeId: Record<string, Array<Record<string, unknown>>> = {};
        let edgeProposalsByEdgeId: Record<string, Array<{ ID: string; UserID: string | null }>> = {};

        const recordChanges: Array<Record<string, unknown>> = [
            {
                ID: 'rc-2',
                UserID: STEWARD_USER.ID,
                Type: 'Update',
                ChangesJSON: JSON.stringify({
                    Status: { field: 'Status', oldValue: 'Provisional', newValue: 'Proposed' },
                    ApprovedByUserID: { field: 'ApprovedByUserID', oldValue: STEWARD_USER.ID, newValue: null },
                }),
                FullRecordJSON: JSON.stringify({ ID: CONCEPT_TARGET_ID, Status: 'Proposed', ApprovedByUserID: null }),
            },
            {
                ID: 'rc-1',
                UserID: STEWARD_USER.ID,
                Type: 'Create',
                ChangesJSON: '',
                FullRecordJSON: JSON.stringify({
                    ID: CONCEPT_TARGET_ID,
                    Status: 'Provisional',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: STEWARD_USER.ID,
                }),
            },
        ];

        const makeProposalMock = (): MJAIAgentLearningCycleProposalEntity =>
            ({
                ID: RATIFY_PROP_ID,
                ProposalType: ratifyProposalType,
                SamplerStrategy: ratifySamplerStrategy,
                Status: 'Awaiting Approval',
                UserID: ratifyHasSystemUnreadableSource ? OWNER_USER.ID : PROPOSER_USER.ID,
                PrimaryScopeEntityID: 'e-MJ: Graphs',
                PrimaryScopeRecordID: GRAPH_ID,
                AppliedGraphConceptID: CONCEPT_TARGET_ID,
                AppliedGraphEdgeID: null,
                ApprovalRequestID: null,
                Claim: 'Follow-up ratification check',
                ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, conceptId: CONCEPT_TARGET_ID }),
                InnerLoad: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            }) as unknown as MJAIAgentLearningCycleProposalEntity;

        let activeProp = makeProposalMock();
        const provider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            RunView: vi.fn().mockImplementation(async (p: RunViewParams, runAsUser?: UserInfo) => {
                const filter = String(p.ExtraFilter ?? '');
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    if (filter.includes('[AppliedGraphEdgeID]')) {
                        const matchedRows = Object.entries(edgeProposalsByEdgeId)
                            .filter(([id]) => filter.includes(id))
                            .flatMap(([id, rows]) => rows.map((r) => ({ ...r, AppliedGraphEdgeID: id })));
                        return {
                            Success: true,
                            Results: matchedRows,
                        };
                    }
                    if (filter.includes("'Taxonomy Import'")) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: ORIGIN_PROP_ID,
                                    ApprovalRequestID: null,
                                    UserID: PROPOSER_USER.ID,
                                    AppliedAt: ORIGIN_APPLIED_ISO,
                                    __mj_CreatedAt: ORIGIN_CREATED_ISO,
                                },
                            ],
                        };
                    }
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: activeProp.ID,
                                UserID: activeProp.UserID,
                                Status: activeProp.Status,
                                ProposalType: activeProp.ProposalType,
                                SamplerStrategy: activeProp.SamplerStrategy,
                                SourceTrustCeiling: 'Verified Active',
                                DistinctUserCount: 0,
                                AppliedGraphConceptID: CONCEPT_TARGET_ID,
                                AppliedGraphEdgeID: null,
                                ApprovalRequestID: null,
                                ProposedPayload: activeProp.ProposedPayload,
                                PrimaryScopeEntityID: 'e-MJ: Graphs',
                                PrimaryScopeRecordID: GRAPH_ID,
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Record Changes') {
                    if (filter.includes('e-MJ: Graph Edges')) {
                        const matchedEdgeId = Object.keys(edgeRecordChangesByEdgeId).find((id) => filter.includes(id));
                        return {
                            Success: true,
                            Results: matchedEdgeId ? edgeRecordChangesByEdgeId[matchedEdgeId] : [],
                        };
                    }
                    return { Success: true, Results: recordChanges };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: CONCEPT_TARGET_ID,
                                GraphID: GRAPH_ID,
                                Status: conceptRowStatus,
                                ApprovedByUserID: conceptApprovedByUserId,
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Graph Edges') {
                    const filteredEdges = filter.includes("[Status] IN ('Approved', 'Provisional')")
                        ? sourcedFromEdges.filter((e) => e['Status'] === 'Approved' || e['Status'] === 'Provisional')
                        : sourcedFromEdges;
                    return { Success: true, Results: filteredEdges };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    if (
                        filter.includes(RATIFY_PROP_ID) &&
                        (ratifyHasDisabledSource || ratifyHasOtherGraphSource || ratifyHasSystemUnreadableSource)
                    ) {
                        const sourceRecordId = ratifyHasSystemUnreadableSource
                            ? UNREADABLE_ITEM_ID
                            : ratifyHasOtherGraphSource
                              ? 'item-other-graph'
                              : 'item-disabled';
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'ps-follow-up',
                                    SourceEntityID: 'e-MJ: Content Items',
                                    SourceRecordID: sourceRecordId,
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                if (p.EntityName === 'MJ: Content Items') {
                    if (filter.includes(UNREADABLE_ITEM_ID)) {
                        return {
                            Success: true,
                            Results: runAsUser?.ID === OWNER_USER.ID
                                ? [{ ID: UNREADABLE_ITEM_ID, ContentSourceID: ENABLED_CS_ID }]
                                : [],
                        };
                    }
                    if (filter.includes('item-disabled')) {
                        return { Success: true, Results: [{ ID: 'item-disabled', ContentSourceID: DISABLED_CS_ID }] };
                    }
                    if (filter.includes('item-other-graph')) {
                        return { Success: true, Results: [{ ID: 'item-other-graph', ContentSourceID: 'cs-other-graph' }] };
                    }
                    if (filter.includes(READABLE_ITEM_ID)) {
                        return { Success: true, Results: [{ ID: READABLE_ITEM_ID, ContentSourceID: ENABLED_CS_ID }] };
                    }
                    return { Success: true, Results: [] };
                }
                if (p.EntityName === 'MJ: Content Sources') {
                    if (filter.includes(DISABLED_CS_ID)) {
                        return {
                            Success: true,
                            Results: [{ ID: DISABLED_CS_ID, GraphID: GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: false, SourceKind: 'GeneralReference' } }) }],
                        };
                    }
                    if (filter.includes('cs-other-graph')) {
                        return {
                            Success: true,
                            Results: [{ ID: 'cs-other-graph', GraphID: OTHER_GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: OTHER_GRAPH_ID }], SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' } }) }],
                        };
                    }
                    return {
                        Success: true,
                        Results: [{ ID: ENABLED_CS_ID, GraphID: GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' } }) }],
                    };
                }
                if (p.EntityName === 'MJ: Users') {
                    const userId = filter.includes(OWNER_USER.ID) ? OWNER_USER.ID : PROPOSER_USER.ID;
                    return {
                        Success: true,
                        Results: [{ ID: userId, Name: userId, Email: 'p@test.local', Type: 'User', IsActive: true }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return activeProp;
                if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                if (name === 'MJ: Graph Concepts') {
                    return {
                        ID: CONCEPT_TARGET_ID,
                        GraphID: GRAPH_ID,
                        Name: 'Bypass Target',
                        Status: conceptRowStatus,
                        ApprovedByUserID: conceptApprovedByUserId,
                        AuthorityTierID: null,
                        InnerLoad: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockImplementation(async function (this: Record<string, unknown>) {
                            conceptRowStatus = this['Status'] as typeof conceptRowStatus;
                            return true;
                        }),
                    };
                }
                throw new Error(`Unexpected ${name}`);
            }),
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        try {
            // 1. 1354: Two-save Provisional -> Proposed (clearing ApprovedByUserID) -> Approved by STEWARD_USER is REFUSED!
            const twoSaveDirectRefusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                {
                    TargetKind: 'Concept',
                    TargetID: CONCEPT_TARGET_ID,
                    ActingUser: STEWARD_USER,
                    KnownApprovedByUserID: null,
                },
                provider,
            );
            expect(twoSaveDirectRefusal).toMatch(/second person distinct from the initial approver/i);

            // Proposal settlement into Approved on a downgraded Proposed target via Document Extraction + disabled
            // Content Source (looser policy allows offering) ALSO enforces 1354 & 1355 and refuses STEWARD_USER:
            ratifyHasDisabledSource = true;
            ratifyProposalType = 'Create Canon Concept';
            ratifySamplerStrategy = 'Document Extraction';
            activeProp = makeProposalMock();
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(activeProp, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/second person distinct from the initial approver/i);
            ratifyHasDisabledSource = false;

            // 2. 1355: Even as 'Ratify Provisional Item' with SamplerStrategy = 'Provisional Expiry',
            //    citing a disabled or cross-graph Content Source MUST be refused under strict taxonomy rules!
            conceptRowStatus = 'Provisional';
            ratifyProposalType = 'Ratify Provisional Item';
            ratifySamplerStrategy = 'Provisional Expiry';
            ratifyHasDisabledSource = true;
            activeProp = makeProposalMock();
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(activeProp, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/second person distinct from the initial approver/i);

            ratifyHasDisabledSource = false;
            ratifyHasOtherGraphSource = true;
            activeProp = makeProposalMock();
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(activeProp, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/second person distinct from the initial approver/i);
            ratifyHasOtherGraphSource = false;

            // System-created follow-up proposal citing a confidential document unreadable by STEWARD_USER
            // must also refuse STEWARD_USER self-ratification:
            ratifyHasSystemUnreadableSource = true;
            activeProp = makeProposalMock();
            await expect(
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(activeProp, 'Approved', STEWARD_USER, provider),
                ),
            ).rejects.toThrow(/second person distinct from the initial approver/i);
            ratifyHasSystemUnreadableSource = false;

            // 3. Should-fix #1: Proposed SourcedFrom edge and unreadable/disabled Approved/Provisional SourcedFrom edges
            //    do NOT unlock self-ratification; a readable Provisional/Approved SourcedFrom edge to an enabled Content Source DOES.
            sourcedFromEdges = [
                { ID: 'sf-proposed', GraphID: GRAPH_ID, TargetEntityID: 'e-MJ: Content Items', TargetRecordID: READABLE_ITEM_ID, Status: 'Proposed' },
            ];
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            sourcedFromEdges = [
                { ID: 'sf-unreadable', GraphID: GRAPH_ID, TargetEntityID: 'e-MJ: Content Items', TargetRecordID: UNREADABLE_ITEM_ID, Status: 'Approved' },
            ];
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            sourcedFromEdges = [
                { ID: 'sf-disabled', GraphID: GRAPH_ID, TargetEntityID: 'e-MJ: Content Items', TargetRecordID: 'item-disabled', Status: 'Provisional' },
            ];
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            sourcedFromEdges = [
                {
                    ID: 'sf-self-made',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Provisional',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: STEWARD_USER.ID,
                    ApprovedAt: PRE_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: PRE_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-self-made': [
                    {
                        ID: 'erc-self-1',
                        UserID: STEWARD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Provisional', ApprovalMode: 'Person', ApprovedByUserID: STEWARD_USER.ID }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // 1367: Edge created by STEWARD_USER even if approved by another steward MUST refuse;
            // human edge created AFTER origin Taxonomy Import MUST refuse;
            // human edge missing MJ: Record Changes Create row MUST fail closed!
            sourcedFromEdges = [
                {
                    ID: 'sf-creator-steward',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Provisional',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: SECOND_USER.ID,
                    ApprovedAt: PRE_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: PRE_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-creator-steward': [
                    {
                        ID: 'erc-creator-1',
                        UserID: STEWARD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Proposed' }),
                    },
                    {
                        ID: 'erc-creator-2',
                        UserID: SECOND_USER.ID,
                        Type: 'Update',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: JSON.stringify({ Status: { oldValue: 'Proposed', newValue: 'Provisional' }, ApprovedByUserID: { oldValue: null, newValue: SECOND_USER.ID } }),
                        FullRecordJSON: JSON.stringify({ Status: 'Provisional', ApprovalMode: 'Person', ApprovedByUserID: SECOND_USER.ID }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            sourcedFromEdges = [
                {
                    ID: 'sf-post-import',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Provisional',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: THIRD_USER.ID,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                    __mj_UpdatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-post-import': [
                    {
                        ID: 'erc-post-1',
                        UserID: THIRD_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Provisional', ApprovalMode: 'Person', ApprovedByUserID: THIRD_USER.ID }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            sourcedFromEdges = [
                {
                    ID: 'sf-no-create-audit',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Provisional',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: THIRD_USER.ID,
                    ApprovedAt: PRE_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: PRE_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = { 'sf-no-create-audit': [] };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // Pro adversarial security cases on 1367:
            // (a) Pre-import Person edge created by THIRD_USER as Proposed, then updated/approved AFTER import MUST refuse!
            sourcedFromEdges = [
                {
                    ID: 'sf-pre-created-post-approved',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Provisional',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: THIRD_USER.ID,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-pre-created-post-approved': [
                    {
                        ID: 'erc-post-mod-1',
                        UserID: THIRD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Proposed', TargetRecordID: 'other-old-item' }),
                    },
                    {
                        ID: 'erc-post-mod-2',
                        UserID: THIRD_USER.ID,
                        Type: 'Update',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: JSON.stringify({
                            Status: { oldValue: 'Proposed', newValue: 'Provisional' },
                            TargetRecordID: { oldValue: 'other-old-item', newValue: READABLE_ITEM_ID },
                        }),
                        FullRecordJSON: JSON.stringify({ Status: 'Provisional', ApprovalMode: 'Person', ApprovedByUserID: THIRD_USER.ID }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // (b) Cross-graph SourcedFrom edge on OTHER_GRAPH_ID MUST refuse even if readable!
            sourcedFromEdges = [
                {
                    ID: 'sf-cross-graph',
                    GraphID: OTHER_GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: 'item-other-graph',
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'Policy',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-cross-graph': [
                    {
                        ID: 'erc-cross-1',
                        UserID: OWNER_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'Policy', ApprovedByUserID: null }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // (c) Proposed Inferred SourcedFrom edge tampered by STEWARD_USER before AI Reviewer promotion MUST refuse!
            sourcedFromEdges = [
                {
                    ID: 'sf-tampered-inferred',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'AI Reviewer',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-tampered-inferred': [
                    {
                        ID: 'erc-tamp-1',
                        UserID: THIRD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Proposed', TargetRecordID: 'unrelated-doc' }),
                    },
                    {
                        ID: 'erc-tamp-2',
                        UserID: STEWARD_USER.ID,
                        Type: 'Update',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: JSON.stringify({ TargetRecordID: { oldValue: 'unrelated-doc', newValue: READABLE_ITEM_ID } }),
                        FullRecordJSON: JSON.stringify({ Status: 'Proposed', TargetRecordID: READABLE_ITEM_ID }),
                    },
                    {
                        ID: 'erc-tamp-3',
                        UserID: OWNER_USER.ID,
                        Type: 'Update',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: JSON.stringify({ Status: { oldValue: 'Proposed', newValue: 'Approved' }, ApprovalMode: { oldValue: null, newValue: 'AI Reviewer' } }),
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'AI Reviewer', ApprovedByUserID: null }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // (c2) Should-fix #2: STEWARD_USER writes a 'Create Graph Edge' proposal materialized as System
            //      with ApprovalMode='AI Reviewer' (absent from MJ: Graph Edges and MJ: Record Changes) -> MUST REFUSE!
            sourcedFromEdges = [
                {
                    ID: 'sf-proposal-authored-ai',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'AI Reviewer',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-proposal-authored-ai': [
                    {
                        ID: 'erc-prop-ai-1',
                        UserID: OWNER_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'AI Reviewer', ApprovedByUserID: null }),
                    },
                ],
            };
            edgeProposalsByEdgeId = {
                'sf-proposal-authored-ai': [{ ID: 'prop-create-edge-a', UserID: STEWARD_USER.ID }],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // Human pre-import SourcedFrom edge whose linked ledger proposal was authored by STEWARD_USER ALSO refuses!
            sourcedFromEdges = [
                {
                    ID: 'sf-proposal-authored-human',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: THIRD_USER.ID,
                    ApprovedAt: PRE_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: PRE_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-proposal-authored-human': [
                    {
                        ID: 'erc-prop-hum-1',
                        UserID: THIRD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'Person', ApprovedByUserID: THIRD_USER.ID }),
                    },
                ],
            };
            edgeProposalsByEdgeId = {
                'sf-proposal-authored-human': [{ ID: 'prop-create-edge-h', UserID: STEWARD_USER.ID }],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toMatch(/second person distinct from the initial approver/i);

            // Multi-edge batch check: when a concept has multiple candidate SourcedFrom edges,
            // linked proposal authors are checked in ONE batched [AppliedGraphEdgeID] IN (...) query!
            const batchCheckBaseRunView = (
                provider as unknown as { RunView: (params: RunViewParams, runAsUser?: UserInfo) => Promise<unknown> }
            ).RunView;
            const linkedProposalBatchFilters: string[] = [];
            const batchCheckProvider = {
                ...provider,
                RunView: vi.fn().mockImplementation(async (p: RunViewParams, runAsUser?: UserInfo) => {
                    const f = String(p.ExtraFilter ?? '');
                    if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals' && f.includes('[AppliedGraphEdgeID] IN (')) {
                        linkedProposalBatchFilters.push(f);
                    }
                    return batchCheckBaseRunView(p, runAsUser);
                }),
            } as unknown as IMetadataProvider;
            sourcedFromEdges = [
                {
                    ID: 'sf-batch-disallowed',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'AI Reviewer',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
                {
                    ID: 'sf-batch-independent',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'AI Reviewer',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-batch-disallowed': [
                    {
                        ID: 'erc-batch-1',
                        UserID: OWNER_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'AI Reviewer', ApprovedByUserID: null }),
                    },
                ],
                'sf-batch-independent': [
                    {
                        ID: 'erc-batch-2',
                        UserID: OWNER_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'AI Reviewer', ApprovedByUserID: null }),
                    },
                ],
            };
            edgeProposalsByEdgeId = {
                'sf-batch-disallowed': [{ ID: 'prop-batch-bad', UserID: STEWARD_USER.ID }],
                'sf-batch-independent': [{ ID: 'prop-batch-good', UserID: THIRD_USER.ID }],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    batchCheckProvider,
                ),
            ).toBeNull();
            expect(linkedProposalBatchFilters).toHaveLength(1);
            expect(linkedProposalBatchFilters[0]).toContain('sf-batch-disallowed');
            expect(linkedProposalBatchFilters[0]).toContain('sf-batch-independent');

            // Linked proposal query failure MUST fail closed and emit LogError!
            const baseRunView = (
                provider as unknown as { RunView: (params: RunViewParams, runAsUser?: UserInfo) => Promise<unknown> }
            ).RunView;
            const edgePropErrProvider = {
                ...provider,
                RunView: vi.fn().mockImplementation(async (p: RunViewParams, runAsUser?: UserInfo) => {
                    if (
                        p.EntityName === 'MJ: AI Agent Learning Cycle Proposals' &&
                        String(p.ExtraFilter ?? '').includes('[AppliedGraphEdgeID]')
                    ) {
                        return { Success: false, ErrorMessage: 'edge proposal query error', Results: [] };
                    }
                    return baseRunView(p, runAsUser);
                }),
            } as unknown as IMetadataProvider;
            const edgePropErrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                expect(
                    await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                        { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                        edgePropErrProvider,
                    ),
                ).toMatch(/second person distinct from the initial approver/i);
                expect(edgePropErrSpy).toHaveBeenCalledWith(expect.stringContaining('linked proposal author'));
            } finally {
                edgePropErrSpy.mockRestore();
            }

            // AI Reviewer Inferred SourcedFrom edge whose linked Create Graph Edge proposal was authored
            // by an independent person (THIRD_USER) DOES count as valid backing!
            sourcedFromEdges = [
                {
                    ID: 'sf-proposal-authored-third',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'AI Reviewer',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-proposal-authored-third': [
                    {
                        ID: 'erc-prop-3-1',
                        UserID: OWNER_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'AI Reviewer', ApprovedByUserID: null }),
                    },
                ],
            };
            edgeProposalsByEdgeId = {
                'sf-proposal-authored-third': [{ ID: 'prop-create-edge-c', UserID: THIRD_USER.ID }],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toBeNull();
            edgeProposalsByEdgeId = {};

            // (d) Missing MJ: Record Changes metadata fails CLOSED (with LogError) on pipeline Auto edges too!
            sourcedFromEdges = [
                {
                    ID: 'sf-pipeline-no-audit-meta',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'Policy',
                    ApprovedByUserID: null,
                    ApprovedAt: POST_IMPORT_ISO,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            const noAuditProvider = {
                ...provider,
                EntityByName: (name: string) => (name === 'MJ: Record Changes' ? undefined : { ID: `e-${name}`, Name: name }),
            } as unknown as IMetadataProvider;
            const auditMetaErrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                expect(
                    await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                        {
                            TargetKind: 'Concept',
                            TargetID: CONCEPT_TARGET_ID,
                            ActingUser: STEWARD_USER,
                            KnownApprovedByUserID: STEWARD_USER.ID,
                        },
                        noAuditProvider,
                    ),
                ).toMatch(/second person distinct from the initial approver/i);
                expect(auditMetaErrSpy).toHaveBeenCalledWith(expect.stringContaining('MJ: Record Changes'));
            } finally {
                auditMetaErrSpy.mockRestore();
            }

            // Pre-import independent human SourcedFrom edge AND Content Pipeline Policy edge BOTH succeed!
            sourcedFromEdges = [
                {
                    ID: 'sf-pre-import-third',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Declared',
                    ApprovalMode: 'Person',
                    ApprovedByUserID: THIRD_USER.ID,
                    ApprovedAt: PRE_IMPORT_ISO,
                    __mj_CreatedAt: PRE_IMPORT_ISO,
                    __mj_UpdatedAt: PRE_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-pre-import-third': [
                    {
                        ID: 'erc-pre-1',
                        UserID: THIRD_USER.ID,
                        Type: 'Create',
                        ChangedAt: PRE_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'Person', ApprovedByUserID: THIRD_USER.ID }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toBeNull();

            sourcedFromEdges = [
                {
                    ID: 'sf-readable',
                    GraphID: GRAPH_ID,
                    TargetEntityID: 'e-MJ: Content Items',
                    TargetRecordID: READABLE_ITEM_ID,
                    Status: 'Approved',
                    Origin: 'Inferred',
                    ApprovalMode: 'Policy',
                    ApprovedByUserID: null,
                    Attributes: null,
                    __mj_CreatedAt: POST_IMPORT_ISO,
                },
            ];
            edgeRecordChangesByEdgeId = {
                'sf-readable': [
                    {
                        ID: 'erc-pipe-1',
                        // Pipeline can run under STEWARD_USER's caller identity with ApprovalMode = 'Policy'
                        UserID: STEWARD_USER.ID,
                        Type: 'Create',
                        ChangedAt: POST_IMPORT_ISO,
                        ChangesJSON: '',
                        FullRecordJSON: JSON.stringify({ Status: 'Approved', ApprovalMode: 'Policy', ApprovedByUserID: null }),
                    },
                ],
            };
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    provider,
                ),
            ).toBeNull();
            sourcedFromEdges = [];
            edgeRecordChangesByEdgeId = {};
            edgeProposalsByEdgeId = {};

            // 4. 1354: Second independent person succeeds on the downgraded Proposed -> Approved target!
            expect(
                await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    {
                        TargetKind: 'Concept',
                        TargetID: CONCEPT_TARGET_ID,
                        ActingUser: SECOND_USER,
                        KnownApprovedByUserID: null,
                    },
                    provider,
                ),
            ).toBeNull();
            conceptRowStatus = 'Proposed';
            ratifyHasDisabledSource = true;
            ratifyProposalType = 'Create Canon Concept';
            ratifySamplerStrategy = 'Document Extraction';
            activeProp = makeProposalMock();
            const secondRatify = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(activeProp, 'Approved', SECOND_USER, provider),
            );
            expect(secondRatify.Settled).toBe(true);
            expect(secondRatify.TargetStatus).toBe('Approved');
            ratifyHasDisabledSource = false;

            // 5. Pro Findings #2, #3, #4: Auto-promotion & cross-user/origin readable backing checks
            //    5a. ApplyAutomaticProposalPromotion refuses unbacked Taxonomy Import target when P2 cites disabled ContentSource
            const DECISION_CLASS_ROWS = [
                { GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Auto' },
                { GraphID: GRAPH_ID, DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, Mode: 'Auto' },
            ];
            let autoConceptStatus: 'Proposed' | 'Provisional' | 'Approved' = 'Proposed';
            let autoHasDisabledSource = true;
            let autoHasMixedSources = false;
            let proposerHumanUnreadableSource = false;
            let originUnreadableSource = false;
            let chunkUnreadableParentItem = false;
            const autoProvider = {
                ProviderType: 'Database',
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn().mockResolvedValue({
                    Commit: vi.fn().mockResolvedValue(undefined),
                    Rollback: vi.fn().mockResolvedValue(undefined),
                }),
                EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
                RunView: vi.fn().mockImplementation(async (p: RunViewParams, runAsUser?: UserInfo) => {
                    const filter = String(p.ExtraFilter ?? '');
                    if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                        if (filter.includes('[AppliedGraphEdgeID]')) {
                            return { Success: true, Results: [] };
                        }
                        if (filter.includes("'Taxonomy Import'")) {
                            return {
                                Success: true,
                                Results: [{ ID: ORIGIN_PROP_ID, ApprovalRequestID: null, UserID: PROPOSER_USER.ID, Status: 'Applied', SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY, AppliedAt: ORIGIN_APPLIED_ISO, __mj_CreatedAt: ORIGIN_CREATED_ISO }],
                            };
                        }
                        return {
                            Success: true,
                            Results: [{
                                ID: RATIFY_PROP_ID,
                                UserID: PROPOSER_USER.ID,
                                Status: 'Awaiting Approval',
                                ProposalType: 'Create Canon Concept',
                                SamplerStrategy: proposerHumanUnreadableSource ? TAXONOMY_IMPORT_SAMPLER_STRATEGY : 'Document Extraction',
                                SourceTrustCeiling: 'Verified Active',
                                DistinctUserCount: 0,
                                ProposingModelID: MODEL_A_ID,
                                AIReviewerModelID: MODEL_B_ID,
                                AIReviewerDecision: 'Approve',
                                AppliedGraphConceptID: CONCEPT_TARGET_ID,
                                AppliedGraphEdgeID: null,
                                ApprovalRequestID: null,
                                ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, conceptId: CONCEPT_TARGET_ID }),
                                PrimaryScopeEntityID: 'e-MJ: Graphs',
                                PrimaryScopeRecordID: GRAPH_ID,
                            }],
                        };
                    }
                    if (p.EntityName === 'MJ: Graph Decision Classes') {
                        return {
                            Success: true,
                            Results: filter.includes(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                                ? DECISION_CLASS_ROWS.filter((r) => r.DecisionClass === GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)
                                : DECISION_CLASS_ROWS,
                        };
                    }
                    if (p.EntityName === 'MJ: Record Changes') {
                        return { Success: true, Results: recordChanges };
                    }
                    if (p.EntityName === 'MJ: Graph Concept Types') {
                        return { Success: true, Results: [{ ID: 'ct-1', Name: 'Term' }] };
                    }
                    if (p.EntityName === 'MJ: Graph Concepts') {
                        return {
                            Success: true,
                            Results: [{ ID: CONCEPT_TARGET_ID, GraphID: GRAPH_ID, Status: autoConceptStatus, ConceptType: 'Term', ConceptTypeID: 'ct-1', ApprovedByUserID: null }],
                        };
                    }
                    if (p.EntityName === 'MJ: Graph Edges') {
                        if (chunkUnreadableParentItem && filter.includes("IN ('Approved', 'Provisional')")) {
                            return {
                                Success: true,
                                Results: [{ ID: 'sf-chunk', GraphID: GRAPH_ID, TargetEntityID: 'e-MJ: Content Item Chunks', TargetRecordID: 'chunk-unreadable-parent', Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy', ApprovedByUserID: null }],
                            };
                        }
                        return { Success: true, Results: [] };
                    }
                    if (p.EntityName === 'MJ: Content Item Chunks') {
                        return { Success: true, Results: [{ ID: 'chunk-unreadable-parent', ContentItemID: UNREADABLE_ITEM_ID }] };
                    }
                    if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                        if (filter.includes(ORIGIN_PROP_ID)) {
                            return {
                                Success: true,
                                Results: originUnreadableSource
                                    ? [{ ID: 'ps-orig-hidden', ProposalID: ORIGIN_PROP_ID, SourceEntityID: 'e-MJ: Content Items', SourceRecordID: UNREADABLE_ITEM_ID }]
                                    : [],
                            };
                        }
                        if (filter.includes(RATIFY_PROP_ID)) {
                            if (autoHasMixedSources) {
                                return {
                                    Success: true,
                                    Results: [
                                        { ID: 'ps-valid', SourceEntityID: 'e-MJ: Content Items', SourceRecordID: READABLE_ITEM_ID },
                                        { ID: 'ps-disabled', SourceEntityID: 'e-MJ: Content Items', SourceRecordID: 'item-disabled' },
                                    ],
                                };
                            }
                            return {
                                Success: true,
                                Results: [{
                                    ID: 'ps-follow-up',
                                    SourceEntityID: 'e-MJ: Content Items',
                                    SourceRecordID: proposerHumanUnreadableSource ? UNREADABLE_ITEM_ID : autoHasDisabledSource ? 'item-disabled' : READABLE_ITEM_ID,
                                }],
                            };
                        }
                        return { Success: true, Results: [] };
                    }
                    if (p.EntityName === 'MJ: Content Items') {
                        const rows: Array<{ ID: string; ContentSourceID: string }> = [];
                        if (filter.includes(UNREADABLE_ITEM_ID) && (runAsUser?.ID === PROPOSER_USER.ID || runAsUser?.ID === OWNER_USER.ID)) {
                            rows.push({ ID: UNREADABLE_ITEM_ID, ContentSourceID: ENABLED_CS_ID });
                        }
                        if (filter.includes('item-disabled')) {
                            rows.push({ ID: 'item-disabled', ContentSourceID: DISABLED_CS_ID });
                        }
                        if (filter.includes(READABLE_ITEM_ID)) {
                            rows.push({ ID: READABLE_ITEM_ID, ContentSourceID: ENABLED_CS_ID });
                        }
                        return { Success: true, Results: rows };
                    }
                    if (p.EntityName === 'MJ: Content Sources') {
                        const rows = [
                            { ID: DISABLED_CS_ID, GraphID: GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: false, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' } }) },
                            { ID: ENABLED_CS_ID, GraphID: GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' } }) },
                        ];
                        return {
                            Success: true,
                            Results: rows.filter((r) => filter.includes(r.ID)),
                        };
                    }
                    if (p.EntityName === 'MJ: Users') {
                        return { Success: true, Results: [{ ID: PROPOSER_USER.ID, Name: 'Proposer', Email: 'p@test.local', Type: 'User', IsActive: true }] };
                    }
                    return { Success: true, Results: [] };
                }),
                GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                    if (name === 'MJ: AI Agent Learning Cycle Proposals') {
                        return {
                            ID: RATIFY_PROP_ID,
                            ProposalType: 'Create Canon Concept',
                            SamplerStrategy: proposerHumanUnreadableSource ? TAXONOMY_IMPORT_SAMPLER_STRATEGY : 'Document Extraction',
                            Status: 'Awaiting Approval',
                            UserID: PROPOSER_USER.ID,
                            PrimaryScopeEntityID: 'e-MJ: Graphs',
                            PrimaryScopeRecordID: GRAPH_ID,
                            AppliedGraphConceptID: CONCEPT_TARGET_ID,
                            AppliedGraphEdgeID: null,
                            ApprovalRequestID: null,
                            ProposingModelID: MODEL_A_ID,
                            AIReviewerModelID: MODEL_B_ID,
                            AIReviewerDecision: 'Approve',
                            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, conceptId: CONCEPT_TARGET_ID }),
                            InnerLoad: vi.fn().mockResolvedValue(true),
                            Save: vi.fn().mockResolvedValue(true),
                        };
                    }
                    if (name === 'MJ: Graph Concept Types') return { ID: 'ct-1', Name: 'Term', InnerLoad: async () => true };
                    if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                    if (name === 'MJ: Graph Concepts') {
                        return {
                            ID: CONCEPT_TARGET_ID,
                            GraphID: GRAPH_ID,
                            ConceptType: 'Term',
                            ConceptTypeID: 'ct-1',
                            AuthorityTierID: null,
                            Status: autoConceptStatus,
                            InnerLoad: vi.fn().mockResolvedValue(true),
                            Save: vi.fn().mockImplementation(async function (this: Record<string, unknown>) {
                                autoConceptStatus = this['Status'] as typeof autoConceptStatus;
                                return true;
                            }),
                        };
                    }
                    throw new Error(`Unexpected ${name}`);
                }),
            } as unknown as IMetadataProvider;

            const useSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
            try {
                // Pro Finding #2: Auto-promotion on unbacked Taxonomy Import citing disabled source is REFUSED
                const autoProposalMock = await autoProvider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>('MJ: AI Agent Learning Cycle Proposals', OWNER_USER);
                await expect(
                    ApplyAutomaticProposalPromotion({ Proposal: autoProposalMock, Now: new Date() }, STEWARD_USER, autoProvider),
                ).rejects.toThrow(/Unbacked Taxonomy Import/i);

                // Pro Finding #3 (Round 3 MEDIUM): Mixed-source follow-up Document Extraction proposal
                // (1 valid enabled readable source + 1 disabled source) MUST still refuse non-human auto-promotion!
                autoConceptStatus = 'Proposed';
                autoHasMixedSources = true;
                await expect(
                    ApplyAutomaticProposalPromotion({ Proposal: autoProposalMock, Now: new Date() }, STEWARD_USER, autoProvider),
                ).rejects.toThrow(/Unbacked Taxonomy Import/i);
                autoHasMixedSources = false;

                // With a valid enabled graph-matching ContentSource readable by STEWARD_USER, Auto-promotion succeeds
                autoHasDisabledSource = false;
                const autoOk = await ApplyAutomaticProposalPromotion({ Proposal: autoProposalMock, Now: new Date() }, STEWARD_USER, autoProvider);
                expect(autoOk.Promoted).toBe(true);
                expect(autoOk.TargetStatus).toBe('Approved');

                // Pro Finding #3: Human proposer (PROPOSER_USER) Taxonomy Import citing confidential doc
                // readable by PROPOSER_USER but NOT by STEWARD_USER MUST still refuse STEWARD_USER!
                proposerHumanUnreadableSource = true;
                autoConceptStatus = 'Provisional';
                const propFromHuman = await autoProvider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>('MJ: AI Agent Learning Cycle Proposals', OWNER_USER);
                await expect(
                    ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        SettleCanonProposal(propFromHuman, 'Approved', STEWARD_USER, autoProvider),
                    ),
                ).rejects.toThrow(/second person distinct from the initial approver/i);
                proposerHumanUnreadableSource = false;

                // Pro Finding #4: Origin Taxonomy Import citing confidential doc readable only by PROPOSER_USER
                // AND ContentItemChunk SourcedFrom whose parent ContentItem is unreadable by STEWARD_USER MUST both refuse!
                originUnreadableSource = true;
                expect(
                    await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                        { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                        autoProvider,
                    ),
                ).toMatch(/second person distinct from the initial approver/i);
                originUnreadableSource = false;

                chunkUnreadableParentItem = true;
                expect(
                    await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                        { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                        autoProvider,
                    ),
                ).toMatch(/second person distinct from the initial approver/i);
                chunkUnreadableParentItem = false;
            } finally {
                useSpy.mockRestore();
            }

            // 6. Should-fix #3: Fails CLOSED and emits LogError when RunView-capable provider lacks proposal ledger metadata.
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                const missingLedgerProvider = {
                    EntityByName: () => undefined,
                    RunView: vi.fn(),
                } as unknown as IMetadataProvider;
                expect(
                    await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                        { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                        missingLedgerProvider,
                    ),
                ).toMatch(/metadata or RunView is unavailable \(fail closed\)/i);
                expect(errSpy).toHaveBeenCalledWith(
                    expect.stringContaining('EvaluateUnbackedTaxonomyImportRatificationRefusal: entity metadata'),
                );
            } finally {
                errSpy.mockRestore();
            }
        } finally {
            sysSpy.mockRestore();
            approveSpy.mockRestore();
        }
    });

    it('1366 & Should-fix #2/#3: scans 620-row history oldest-first without LOWER([RecordID]), batches promoteConceptSourcedFromEdges queries, and logs doc-read failures', async () => {
        const CONCEPT_TARGET_ID = '77777777-7777-4777-8777-777777777766';
        const ORIGIN_PROP_ID = '77777777-7777-4777-8777-777777777767';
        const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
        // 620 rows all mentioning 'Provisional' so even server-side Provisional filtering yields >6 pages of 100,
        // with rows 95..105 sharing the exact same millisecond across the first page boundary and STEWARD_USER ONLY in row 0!
        const allHistoryRows = Array.from({ length: 620 }, (_, i) => {
            const tsMs = i >= 95 && i <= 105 ? baseMs + 95_000 : baseMs + i * 1_000;
            return {
                ID: `RC-${String(i).padStart(4, '0')}`,
                UserID: i === 0 ? STEWARD_USER.ID : PROPOSER_USER.ID,
                Type: i === 0 ? 'Create' : 'Update',
                ChangedAt: new Date(tsMs),
                ChangesJSON:
                    i === 0
                        ? ''
                        : JSON.stringify({ Note: { oldValue: `edit-${i - 1}`, newValue: `edit-${i}` }, Marker: 'Provisional-noise' }),
                FullRecordJSON: JSON.stringify({
                    ID: CONCEPT_TARGET_ID,
                    Status: i === 0 ? 'Provisional' : 'Proposed',
                    ApprovalMode: i === 0 ? 'Person' : null,
                    ApprovedByUserID: i === 0 ? STEWARD_USER.ID : null,
                }),
            };
        });

        for (const platformKey of [undefined, 'postgresql'] as const) {
            const rcCalls: Array<{ ExtraFilter?: string; OrderBy?: string; MaxRows?: number }> = [];
            const provider1366 = {
                PlatformKey: platformKey,
                EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
                RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                    if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                        return {
                            Success: true,
                            Results: [{ ID: ORIGIN_PROP_ID, ApprovalRequestID: null, UserID: PROPOSER_USER.ID, Status: 'Applied', SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY, AppliedAt: '2026-12-07T00:00:00.000Z', __mj_CreatedAt: '2026-12-07T00:00:00.000Z' }],
                        };
                    }
                    if (p.EntityName === 'MJ: Graph Concepts') {
                        return { Success: true, Results: [{ ID: CONCEPT_TARGET_ID, ApprovedByUserID: null }] };
                    }
                    if (p.EntityName === 'MJ: Record Changes') {
                        rcCalls.push({ ExtraFilter: String(p.ExtraFilter ?? ''), OrderBy: String(p.OrderBy ?? ''), MaxRows: p.MaxRows });
                        const f = String(p.ExtraFilter ?? '');
                        let matched = allHistoryRows;
                        const tsMatch = f.match(/\[ChangedAt\] >= '([^']+)'/);
                        if (tsMatch) {
                            const minMs = Date.parse(tsMatch[1]);
                            matched = matched.filter((r) => r.ChangedAt.getTime() >= minMs);
                        }
                        const notInMatch = f.match(/\[ID\] NOT IN \(([^)]+)\)/);
                        if (notInMatch) {
                            const excluded = new Set(
                                notInMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')),
                            );
                            matched = matched.filter((r) => !excluded.has(r.ID));
                        }
                        const maxRows = p.MaxRows ?? 100;
                        return { Success: true, Results: matched.slice(0, maxRows) };
                    }
                    return { Success: true, Results: [] };
                }),
            } as unknown as IMetadataProvider;

            const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
            try {
                const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER, KnownApprovedByUserID: null },
                    provider1366,
                );
                expect(refusal).toMatch(/second person distinct from the initial approver/i);
                expect(rcCalls.length).toBe(7); // 620 rows across pages of 100 -> 7 keyset calls, zero truncation at 500!
                for (const call of rcCalls) {
                    expect(call.OrderBy).toBe('ChangedAt ASC, ID ASC');
                    expect(call.ExtraFilter).not.toMatch(/LOWER\(\[RecordID\]\)/i);
                    expect(call.ExtraFilter).toMatch(/\[RecordID\] IN \(/i);
                    if (platformKey === 'postgresql') {
                        expect(call.ExtraFilter).toContain(`'id|${CONCEPT_TARGET_ID.toLowerCase()}'`);
                        expect(call.ExtraFilter).toContain(`'ID|${CONCEPT_TARGET_ID.toUpperCase()}'`);
                    }
                }
            } finally {
                sysSpy.mockRestore();
            }
        }

        // Should-fix #2: promoteConceptSourcedFromEdges batches AppliedGraphEdgeID lookup into ONE query for 3+ edges
        const DOC_CONCEPT_ID = '77777777-7777-4777-8777-777777777780';
        const DOC_PROP_ID = '77777777-7777-4777-8777-777777777781';
        const edgeIds = [
            '88888888-0000-4000-8000-000000000001',
            '88888888-0000-4000-8000-000000000002',
            '88888888-0000-4000-8000-000000000003',
        ];
        const edgeTaxOriginId = edgeIds[2];
        const ledgerBatchQueries: string[] = [];
        const perEdgeGuardChecks: string[] = [];
        let singleEdgeQueries = 0;
        let docConceptStatus: 'Proposed' | 'Approved' = 'Proposed';

        const countedProvider: IMetadataProvider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                Commit: vi.fn().mockResolvedValue(undefined),
                Rollback: vi.fn().mockResolvedValue(undefined),
            }),
            EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
            RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                const f = String(p.ExtraFilter ?? '');
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    if (f.includes('[AppliedGraphEdgeID] =')) {
                        singleEdgeQueries++;
                        return { Success: true, Results: [] };
                    }
                    if (f.includes('[AppliedGraphEdgeID] IN (')) {
                        ledgerBatchQueries.push(f);
                        return { Success: true, Results: [{ ID: 'orig-edge-tax', AppliedGraphEdgeID: edgeTaxOriginId }] };
                    }
                    if (f.includes("'Taxonomy Import'")) {
                        return { Success: true, Results: [] };
                    }
                    return {
                        Success: true,
                        Results: [{
                            ID: DOC_PROP_ID,
                            UserID: PROPOSER_USER.ID,
                            Status: 'Awaiting Approval',
                            ProposalType: 'Create Canon Concept',
                            SamplerStrategy: 'Document Extraction',
                            SourceTrustCeiling: 'Verified Active',
                            DistinctUserCount: 0,
                            AppliedGraphConceptID: DOC_CONCEPT_ID,
                            AppliedGraphEdgeID: null,
                            ApprovalRequestID: null,
                            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, conceptId: DOC_CONCEPT_ID }),
                            PrimaryScopeEntityID: 'e-MJ: Graphs',
                            PrimaryScopeRecordID: GRAPH_ID,
                        }],
                    };
                }
                if (p.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: edgeIds.map((eid) => ({
                            ID: eid,
                            GraphID: GRAPH_ID,
                            Status: 'Proposed',
                            Save: vi.fn().mockImplementation(async () => {
                                const ref = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                                    { TargetKind: 'Edge', TargetID: eid, ActingUser: STEWARD_USER },
                                    countedProvider,
                                );
                                if (ref) {
                                    return false;
                                }
                                perEdgeGuardChecks.push(eid);
                                return true;
                            }),
                        })),
                    };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: [{ ID: DOC_CONCEPT_ID, GraphID: GRAPH_ID, Status: docConceptStatus }] };
                }
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return { Success: true, Results: [{ ID: 'ps-doc', SourceEntityID: 'e-MJ: Content Items', SourceRecordID: 'doc-1' }] };
                }
                if (p.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: [{ ID: 'doc-1', ContentSourceID: 'cs-1' }] };
                }
                if (p.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'cs-1', GraphID: GRAPH_ID, Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }] };
                }
                if (p.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: PROPOSER_USER.ID, Name: 'Proposer', Email: 'p@test.local', Type: 'User', IsActive: true }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                if (name === 'MJ: AI Agent Learning Cycle Proposals') return propMock;
                if (name === 'MJ: Graphs') return { ID: GRAPH_ID, Status: 'Active', InnerLoad: async () => true };
                if (name === 'MJ: Graph Concepts') {
                    return {
                        ID: DOC_CONCEPT_ID,
                        GraphID: GRAPH_ID,
                        Status: docConceptStatus,
                        InnerLoad: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockImplementation(async function (this: Record<string, unknown>) {
                            docConceptStatus = this['Status'] as typeof docConceptStatus;
                            return true;
                        }),
                    };
                }
                throw new Error(`Unexpected ${name}`);
            }),
        } as unknown as IMetadataProvider;

        const propMock = {
            ID: DOC_PROP_ID,
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Document Extraction',
            Status: 'Awaiting Approval',
            UserID: PROPOSER_USER.ID,
            PrimaryScopeEntityID: 'e-MJ: Graphs',
            PrimaryScopeRecordID: GRAPH_ID,
            AppliedGraphConceptID: DOC_CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ApprovalRequestID: null,
            Claim: 'Doc concept',
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, conceptId: DOC_CONCEPT_ID }),
            InnerLoad: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJAIAgentLearningCycleProposalEntity;

        const sysSpy2 = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        const appSpy2 = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        try {
            const settledRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                SettleCanonProposal(propMock, 'Approved', STEWARD_USER, countedProvider),
            );
            expect(settledRes.Settled).toBe(true);
            expect(ledgerBatchQueries.length).toBe(1);
            // Only the 1 taxonomy-origin edge queries AppliedGraphEdgeID = ...; the 2 non-taxonomy edges run ZERO ledger queries!
            expect(singleEdgeQueries).toBe(1);
            expect(perEdgeGuardChecks).toEqual(edgeIds);
        } finally {
            sysSpy2.mockRestore();
            appSpy2.mockRestore();
        }

        // Should-fix #3: Document / chunk readability RunView failures emit LogError and fail closed
        for (const failTarget of ['item', 'chunk', 'parentItem'] as const) {
            const errSpyDoc = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const sysSpyDoc = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
            try {
                const failDocProvider = {
                    EntityByName: (name: string) => ({ ID: `e-${name}`, Name: name }),
                    RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
                        const f = String(p.ExtraFilter ?? '');
                        if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                            return { Success: true, Results: [{ ID: ORIGIN_PROP_ID, ApprovalRequestID: null, UserID: PROPOSER_USER.ID, AppliedAt: '2026-12-07T01:00:00.000Z', __mj_CreatedAt: '2026-12-07T00:50:00.000Z' }] };
                        }
                        if (p.EntityName === 'MJ: Graph Concepts') {
                            return { Success: true, Results: [{ ID: CONCEPT_TARGET_ID, GraphID: GRAPH_ID, ApprovedByUserID: STEWARD_USER.ID }] };
                        }
                        if (p.EntityName === 'MJ: Graph Edges') {
                            return {
                                Success: true,
                                Results: [{
                                    ID: 'sf-err',
                                    GraphID: GRAPH_ID,
                                    TargetEntityID: failTarget === 'item' ? 'e-MJ: Content Items' : 'e-MJ: Content Item Chunks',
                                    TargetRecordID: failTarget === 'item' ? 'doc-1' : 'chunk-1',
                                    Status: 'Approved',
                                    Origin: 'Inferred',
                                    ApprovalMode: 'Policy',
                                    ApprovedByUserID: null,
                                }],
                            };
                        }
                        if (p.EntityName === 'MJ: Content Item Chunks') {
                            if (failTarget === 'chunk') {
                                return { Success: false, ErrorMessage: 'chunk read error', Results: [] };
                            }
                            return { Success: true, Results: [{ ID: 'chunk-1', ContentItemID: 'doc-parent' }] };
                        }
                        if (p.EntityName === 'MJ: Content Items') {
                            if (failTarget === 'item' || (failTarget === 'parentItem' && f.includes('doc-parent'))) {
                                return { Success: false, ErrorMessage: `${failTarget} read error`, Results: [] };
                            }
                            return { Success: true, Results: [] };
                        }
                        return { Success: true, Results: [] };
                    }),
                } as unknown as IMetadataProvider;
                const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    { TargetKind: 'Concept', TargetID: CONCEPT_TARGET_ID, ActingUser: STEWARD_USER },
                    failDocProvider,
                );
                expect(refusal).toMatch(/second person distinct from the initial approver/i);
                expect(errSpyDoc).toHaveBeenCalledWith(expect.stringContaining('CanonTaxonomyRatificationGuard: failed verifying readability'));
            } finally {
                errSpyDoc.mockRestore();
                sysSpyDoc.mockRestore();
            }
        }
    });
});
