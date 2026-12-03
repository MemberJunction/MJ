import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import * as ExpiryModule from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME,
    CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
    type ICanonAIReviewerModel,
} from '../canon/CanonProposalAIReviewer';
import { RunCanonProposalReviewBatch } from '../canon/CanonProposalReviewBatchRunner';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', UserRoles: [] } as unknown as UserInfo;
const GRAPH_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GRAPH_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GRAPHS_ENTITY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MODEL_PROPOSER = '10000000-0000-4000-8000-000000000001';
const MODEL_REVIEWER = '20000000-0000-4000-8000-000000000002';
const MODEL_UNCONFIGURED = '30000000-0000-4000-8000-000000000003';

function makeProposal(overrides: Partial<MJAIAgentLearningCycleProposalEntity> = {}): MJAIAgentLearningCycleProposalEntity {
    const entity = {
        ID: 'p-1',
        ProposalType: 'Create Canon Concept',
        Title: 'Net Revenue Retention',
        Claim: 'NRR excludes expansion above 120%',
        ProposedPayload: '{}',
        Status: 'Awaiting Approval',
        PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
        PrimaryScopeRecordID: GRAPH_A,
        ProposingModelID: MODEL_PROPOSER,
        ImpactLevel: 'Low',
        ConfidenceScore: 0.85,
        AppliedGraphConceptID: null,
        AppliedGraphEdgeID: null,
        AIReviewerModelID: null,
        AIReviewerDecision: null,
        AIReviewerRationale: null,
        AIReviewerConfidence: null,
        AIReviewedAt: null,
        ReviewBrief: null,
        ContextCurrentUser: USER,
        LatestResult: { CompleteMessage: '' },
        InnerLoad: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        ...overrides,
    };
    return entity as unknown as MJAIAgentLearningCycleProposalEntity;
}

function mockAIEngineWithReviewer(): void {
    vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
        Loaded: true,
        Prompts: [{ ID: 'prompt-1', Name: CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME }],
        Configurations: [{ ID: 'cfg-rev', Name: CANON_PROPOSAL_REVIEWER_CONFIG_NAME }],
        PromptModels: [
            { PromptID: 'prompt-1', ConfigurationID: 'cfg-rev', ModelID: MODEL_REVIEWER, Priority: 20, Status: 'Active' },
        ],
    } as unknown as AIEngine);
}

describe('RunCanonProposalReviewBatch (Findings 633, 728–735, 739, 743 & 749)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        mockAIEngineWithReviewer();
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(ExpiryModule, 'ProcessExpiredProvisionalProposals').mockResolvedValue({
            GraphID: GRAPH_A,
            CheckedCount: 0,
            ExpiredCount: 0,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: 0,
            HasMore: false,
            MaxRowsCap: 100,
        });
    });

    it('refuses when caller lacks Use permission on a target graph (A36)', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        await expect(
            RunCanonProposalReviewBatch({ GraphIDs: [GRAPH_A], ContextUser: USER, Provider: provider }),
        ).rejects.toThrow(/lacks Use permission/i);
    });

    it('Findings 728 & 729: single-proposal path refuses wrong graph, null graph, and already-reviewed proposals', async () => {
        const providerWithEntity = (proposal: MJAIAgentLearningCycleProposalEntity): IMetadataProvider =>
            ({
                EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
                GetEntityObject: vi.fn().mockResolvedValue(proposal),
            }) as unknown as IMetadataProvider;

        // Proposal on Graph B while GraphIDs=[GRAPH_A] -> REFUSED!
        const onGraphB = makeProposal({ ID: 'p-b', PrimaryScopeRecordID: GRAPH_B });
        await expect(
            RunCanonProposalReviewBatch({ GraphIDs: [GRAPH_A], ProposalID: 'p-b', ContextUser: USER, Provider: providerWithEntity(onGraphB) }),
        ).rejects.toThrow(/outside the caller's authorized GraphIDs scope/i);

        // Proposal with null PrimaryScopeRecordID -> REFUSED (never attributed to uniqueGraphIds[0])!
        const nullScope = makeProposal({ ID: 'p-null', PrimaryScopeRecordID: null });
        await expect(
            RunCanonProposalReviewBatch({ GraphIDs: [GRAPH_A], ProposalID: 'p-null', ContextUser: USER, Provider: providerWithEntity(nullScope) }),
        ).rejects.toThrow(/no authoritative MJ: Graphs scope/i);

        // Already AI-reviewed proposal -> REFUSED!
        const alreadyReviewed = makeProposal({ ID: 'p-done', AIReviewedAt: new Date('2026-12-01T00:00:00Z') });
        await expect(
            RunCanonProposalReviewBatch({ GraphIDs: [GRAPH_A], ProposalID: 'p-done', ContextUser: USER, Provider: providerWithEntity(alreadyReviewed) }),
        ).rejects.toThrow(/already AI-reviewed/i);
    });

    it('Finding 734: refuses explicit ReviewerModelID outside Canon Proposal Reviewer configuration', async () => {
        const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        await expect(
            RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                ReviewerModelID: MODEL_UNCONFIGURED,
                ContextUser: USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/not an active model in the 'Canon Proposal Reviewer' configuration/i);
    });

    it('Finding 730: reviews proposals with null ProposingModelID using configured reviewer model and reports PendingRemainingCount & caps (Finding 733)', async () => {
        const noProposerProposal = makeProposal({ ID: 'p-no-model', ProposingModelID: null });
        const mockReviewer: ICanonAIReviewerModel = {
            Review: async (input) => ({
                Decision: 'Approve',
                Rationale: 'Well-grounded human proposal',
                Confidence: 0.88,
                CaseFor: ['Clear evidence'],
                CaseAgainst: ['Narrow scope'],
                ActualModelID: input.ReviewerModelID,
            }),
        };

        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [noProposerProposal], TotalRowCount: 5 };
                }
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return { Success: true, Results: [], TotalRowCount: 0 };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);

        const res = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            MaxProposals: 1,
            AutoPromote: false,
            RunProvisionalExpiry: false,
            ReviewerModel: mockReviewer,
            ContextUser: USER,
            Provider: provider,
        });

        expect(res.ReviewedCount).toBe(1);
        expect(res.FailedCount).toBe(0);
        expect(res.PendingRemainingCount).toBe(4);
        expect(res.CapsApplied.EffectiveBatchSize).toBe(1);
        expect(noProposerProposal.AIReviewerModelID).toBe(MODEL_REVIEWER);
        expect(noProposerProposal.AIReviewerDecision).toBe('Approve');
        expect(ExpiryModule.ProcessExpiredProvisionalProposals).not.toHaveBeenCalled();
    });

    it('Findings 731 & 732: failed review leaves AIReviewedAt null, increments attempt state to Failed at cap, and evidence read failure fails the item', async () => {
        // Proposal already had 2 failed attempts (default cap = 3) -> next failure marks ReviewState='Failed'!
        const failingProposal = makeProposal({
            ID: 'p-fail',
            ReviewBrief: JSON.stringify({ ReviewState: 'Retrying', ReviewAttemptCount: 2, IsRecommendationHidden: false }),
        });
        const provider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [failingProposal], TotalRowCount: 1 };
                }
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    // Finding 732: failed evidence read MUST fail the item, NEVER store "no evidence"!
                    return { Success: false, ErrorMessage: 'evidence table offline' };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [] },
                { Success: true, Results: [] },
            ]),
        } as unknown as RunView);

        const res = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            AutoPromote: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: provider,
        });

        expect(res.ReviewedCount).toBe(0);
        expect(res.FailedCount).toBe(1);
        expect(res.AttemptCapReachedCount).toBe(1);
        expect(res.Items[0].AttemptCount).toBe(3);
        expect(res.Items[0].AttemptCapReached).toBe(true);
        expect(res.Items[0].ErrorMessage).toMatch(/evidence table offline/);
        expect(failingProposal.AIReviewedAt).toBeNull();
        const storedState = JSON.parse(String(failingProposal.ReviewBrief)) as Record<string, unknown>;
        expect(storedState['ReviewState']).toBe('Failed');
        expect(storedState['ReviewAttemptCount']).toBe(3);
    });

    it('Finding 739: computes blind-sample autonomy suggestions even when a graph has 0 MJ: Graph Decision Classes rows (default install)', async () => {
        const provider = {
            EntityByName: (name: string) => {
                if (name === 'MJ: Graphs') return { ID: GRAPHS_ENTITY_ID, Name: name };
                if (name === 'MJ: Graph Decision Classes') return { ID: 'ent-dc', Name: name };
                return undefined;
            },
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;

        const blindRows = Array.from({ length: 50 }, (_, i) => ({
            ID: `p-blind-${i}`,
            PrimaryScopeRecordID: GRAPH_A,
            ProposalType: 'Add Synonym',
            AppliedGraphConceptID: null,
            AIReviewerDecision: 'Approve',
            Status: 'Applied',
            ApprovalRequestID: `req-blind-${i}`,
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
        }));
        const visibleRows = Array.from({ length: 10 }, (_, i) => ({
            ID: `p-vis-${i}`,
            PrimaryScopeRecordID: GRAPH_A,
            ProposalType: 'Add Synonym',
            AppliedGraphConceptID: null,
            AIReviewerDecision: 'Approve',
            Status: 'Rejected', // Visible disagreements must NOT distort blind-sample agreement!
            ApprovalRequestID: `req-vis-${i}`,
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
        }));

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Requests') {
                    return {
                        Success: true,
                        Results: blindRows.map((r) => ({ ID: r.ApprovalRequestID, ResponseByUserID: USER.ID })),
                    };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [] }, // 0 MJ: Graph Decision Classes rows (default install!)
                { Success: true, Results: [...blindRows, ...visibleRows] },
            ]),
        } as unknown as RunView);

        const res = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: provider,
        });

        expect(res.AutonomySuggestions).toHaveLength(1);
        expect(res.AutonomySuggestions[0].DecisionClass).toBe('Add Synonym');
        expect(res.AutonomySuggestions[0].CurrentMode).toBe('Review');
        expect(res.AutonomySuggestions[0].DecisionCount).toBe(50);
        expect(res.AutonomySuggestions[0].AgreementRate).toBe(1);
        expect(res.AutonomySuggestions[0].ShouldSuggest).toBe(true);
        expect(res.AutonomySuggestions[0].SuggestedMode).toBe('Auto With Audit');
    });
});
