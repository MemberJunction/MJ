import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as CoreModule from '@memberjunction/core';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import * as ExpiryModule from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE,
    BlindCalibrationReviewError,
    CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME,
    CANON_PROPOSAL_REVIEWER_CONFIG_NAME,
    type ICanonAIReviewerModel,
} from '../canon/CanonProposalAIReviewer';
import * as ReviewerModule from '../canon/CanonProposalAIReviewer';
import { ContentSourceBelongsToGraph } from '../canon/CanonProposalEvidenceHydrator';
import { ResetFailedCanonProposalReview, RunCanonProposalReviewBatch } from '../canon/CanonProposalReviewBatchRunner';
import {
    LoadProposalDependentsForReview,
    LoadProposalEvidenceLinksForReview,
} from '../canon/CanonProposalReviewBatchHelpers';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const OWNER = { ID: '11111111-1111-4111-8111-111111111112', Name: 'Admin Owner', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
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
        UserID: USER.ID,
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
        AIReviewAttemptCount: 0,
        AIReviewState: 'Pending' as MJAIAgentLearningCycleProposalEntity['AIReviewState'],
        AIReviewLastError: null as string | null,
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
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
            ID: '00000000-0000-4000-8000-000000000000',
            Name: 'System',
        } as UserInfo);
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
        const noProposerProposal = makeProposal({ ID: '50000000-0000-4000-8000-000000000730', ProposingModelID: null });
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

        // Finding 966: transaction depth starts at 0 and follows BeginEntityTransaction -> Commit/Rollback!
        let txDepth1 = 0;
        const provider = {
            PlatformKey: 'sqlserver',
            SupportsEntityTransactions: true,
            get TransactionScopeCacheKey() { return txDepth1 > 0 ? 'tx:batch1:1' : null; },
            get TransactionDepth() { return txDepth1; },
            IsInTransaction: false,
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txDepth1++;
                return {
                    Commit: vi.fn().mockImplementation(async () => { txDepth1--; }),
                    Rollback: vi.fn().mockImplementation(async () => { txDepth1--; }),
                };
            }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn().mockResolvedValue([{ ID: noProposerProposal.ID, Status: 'Awaiting Approval', AIReviewedAt: null }]),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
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

    it('Findings 731, 732, 755 & 758: failed review leaves AIReviewedAt null, increments dedicated AIReviewAttemptCount/AIReviewState columns without fake ReviewBrief envelope, and filters capped/Failed rows in SQL', async () => {
        const failingProposal = makeProposal({
            ID: 'p-fail',
            AIReviewAttemptCount: 2,
            AIReviewState: 'Retrying',
            ReviewBrief: null,
        });
        const capturedFilters: string[] = [];
        const provider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            GetEntityObject: vi.fn().mockResolvedValue(failingProposal),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    capturedFilters.push(p.ExtraFilter ?? '');
                    return { Success: true, Results: [failingProposal], TotalRowCount: 1 };
                }
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return { Success: false, ErrorMessage: 'evidence table offline' };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockImplementation(async (views: Array<{ ResultType?: string }>) =>
                views.map((v) =>
                    v.ResultType === 'count_only'
                        ? { Success: true, Results: [], TotalRowCount: 2 }
                        : { Success: true, Results: [] },
                ),
            ),
        } as unknown as RunView);

        const res = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            AutoPromote: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: provider,
        });

        expect(capturedFilters).toHaveLength(1);
        expect(capturedFilters[0]).toContain("[AIReviewState] IN ('Pending', 'Retrying')");
        expect(capturedFilters[0]).toContain('[AIReviewAttemptCount] < 3');
        expect(res.ReviewedCount).toBe(0);
        expect(res.FailedCount).toBe(1);
        expect(res.AttemptCapReachedCount).toBe(1);
        expect(res.NonGraphScopeCount).toBe(2);
        expect(res.FailedReviewCount).toBe(3);
        expect(res.Items[0].AttemptCount).toBe(3);
        expect(res.Items[0].AttemptCapReached).toBe(true);
        expect(res.Items[0].ErrorMessage).toMatch(/evidence table offline/);
        expect(failingProposal.AIReviewedAt).toBeNull();
        expect(failingProposal.AIReviewState).toBe('Failed');
        expect(failingProposal.AIReviewAttemptCount).toBe(3);
        expect(failingProposal.AIReviewLastError).toContain('evidence table offline');
        // Finding 758: ReviewBrief MUST remain null (never stuffed with a fake retry envelope!)
        expect(failingProposal.ReviewBrief).toBeNull();
    });

    it('Findings 739, 753 & 765: computes blind-sample autonomy suggestions excluding visible & auto-promoted rows, and emits explicit Not enough data when 0 blind decisions exist', async () => {
        const provider = {
            EntityByName: (name: string) => {
                if (name === 'MJ: Graphs') return { ID: GRAPHS_ENTITY_ID, Name: name };
                if (name === 'MJ: Graph Decision Classes') return { ID: 'ent-dc', Name: name };
                if (name === 'MJ: AI Agent Requests') return { ID: 'ent-req', Name: name };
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
            PromotionRoute: 'Human',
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
            PromotionRoute: 'Human',
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
        }));
        const autoPromotedRows = Array.from({ length: 5 }, (_, i) => ({
            ID: `p-auto-${i}`,
            PrimaryScopeRecordID: GRAPH_A,
            ProposalType: 'Revise Concept',
            AppliedGraphConceptID: null,
            AIReviewerDecision: 'Approve',
            Status: 'Applied',
            ApprovalRequestID: null,
            PromotionRoute: 'Approved by Policy', // Auto-promoted rows are NEVER human-settled!
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
        }));
        const visibleOnlyClassRow = {
            ID: 'p-vis-only',
            PrimaryScopeRecordID: GRAPH_A,
            ProposalType: 'Deprecate Concept',
            AppliedGraphConceptID: null,
            AIReviewerDecision: 'Approve',
            Status: 'Applied',
            ApprovalRequestID: 'req-vis-only',
            PromotionRoute: 'Human',
            ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
        };

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Requests') {
                    // Finding 765: return BOTH visible AND blind human-settled requests so exclusion is genuinely exercised!
                    return {
                        Success: true,
                        Results: [
                            ...blindRows.map((r) => ({ ID: r.ApprovalRequestID, ResponseByUserID: USER.ID })),
                            ...visibleRows.map((r) => ({ ID: r.ApprovalRequestID, ResponseByUserID: USER.ID })),
                            { ID: visibleOnlyClassRow.ApprovalRequestID, ResponseByUserID: USER.ID },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [] },
                { Success: true, Results: [...blindRows, ...visibleRows, ...autoPromotedRows, visibleOnlyClassRow] },
            ]),
        } as unknown as RunView);

        const res = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: provider,
        });

        const addSyn = res.AutonomySuggestions.find((s) => s.DecisionClass === 'Add Synonym');
        expect(addSyn).toBeDefined();
        expect(addSyn!.CurrentMode).toBe('Review');
        expect(addSyn!.DecisionCount).toBe(50);
        expect(addSyn!.AgreementRate).toBe(1);
        expect(addSyn!.ShouldSuggest).toBe(true);
        expect(addSyn!.SuggestedMode).toBe('Auto With Audit');

        // Auto-promoted Revise Concept rows MUST NOT appear as human-settled decisions
        expect(res.AutonomySuggestions.find((s) => s.DecisionClass === 'Revise Concept')).toBeUndefined();

        // Visible-only Deprecate Concept class explicitly reports "Not enough data" (Finding 753)
        const dep = res.AutonomySuggestions.find((s) => s.DecisionClass === 'Deprecate Concept');
        expect(dep).toBeDefined();
        expect(dep!.DecisionCount).toBe(0);
        expect(dep!.ShouldSuggest).toBe(false);
        expect(dep!.Reason).toMatch(/Not enough data/i);
    });

    it('Finding 756: ResetFailedCanonProposalReview requires Owner or per-graph Approve and resets state cleanly', async () => {
        const failedProp = makeProposal({
            ID: 'p-reset',
            AIReviewAttemptCount: 3,
            AIReviewState: 'Failed',
            AIReviewLastError: 'timeout',
        });
        const provider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            GetEntityObject: vi.fn().mockResolvedValue(failedProp),
        } as unknown as IMetadataProvider;

        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
        await expect(ResetFailedCanonProposalReview('p-reset', USER, provider)).rejects.toThrow(/lacks Owner or Approve permission/i);

        const ownerReset = await ResetFailedCanonProposalReview('p-reset', OWNER, provider);
        expect(ownerReset).toEqual({ ProposalID: 'p-reset', Reset: true });
        expect(failedProp.AIReviewAttemptCount).toBe(0);
        expect(failedProp.AIReviewState).toBe('Pending');
        expect(failedProp.AIReviewLastError).toBeNull();
        expect(failedProp.Save).toHaveBeenCalledTimes(1);
    });

    it('highlights the extraction evidence for the proposal edge inside its cited chunk, read as the proposer and within the graph', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        const chunkEntityId = 'eeeeeeee-0000-4000-8000-000000000001';
        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: Content Item Chunks'
                    ? { ID: chunkEntityId, Name: name }
                    : name === 'MJ: Users' || name === 'MJ: User Roles'
                      ? undefined
                      : { ID: `ent-${name}`, Name: name },
            Entities: [{ ID: chunkEntityId, Name: 'MJ: Content Item Chunks' }],
        } as unknown as IMetadataProvider;
        const chunkText = 'Renewals are processed monthly. Members may renew up to 60 days after expiry. Late fees apply after that.';
        const passage = 'Members may renew up to 60 days after expiry.';
        const start = chunkText.indexOf(passage);
        const edgeFilters: string[] = [];
        const edgeReaders: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }, u?: { ID?: string }) => {
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return { Success: true, Results: [{ ID: 's1', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-tg', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null, Role: 'Other' }], TotalRowCount: 1 };
                }
                if (p.EntityName === 'MJ: Content Item Chunks') return { Success: true, Results: [{ ID: 'chunk-tg', ContentItemID: 'item-tg', Text: chunkText }] };
                if (p.EntityName === 'MJ: Content Items') return { Success: true, Results: [{ ID: 'item-tg', ContentSourceID: 'cs-tg' }] };
                if (p.EntityName === 'MJ: Content Sources') {
                    return { Success: true, Results: [{ ID: 'cs-tg', GraphID: GRAPH_A, Configuration: null }] };
                }
                if (p.EntityName === 'MJ: Graph Edges') {
                    edgeFilters.push(p.ExtraFilter ?? '');
                    edgeReaders.push(u?.ID ?? '');
                    const evidence = { Status: 'Exact', Quote: passage, SourceText: passage, StartOffset: start, EndOffset: start + passage.length, Coverage: 1 };
                    return { Success: true, Results: [{ ID: 'edge-1', GraphID: GRAPH_A, TargetRecordID: 'chunk-tg', Attributes: JSON.stringify({ Evidence: evidence }) }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposerId = '77777777-7777-4777-8777-777777777777';
        const result = await LoadProposalEvidenceLinksForReview('p-hl', 25, USER, provider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: proposerId,
            Focus: { GraphEdgeID: 'edge-1' },
        });
        expect(result.Links[0].Highlight?.Match).toBe(passage);
        expect(result.Links[0].Highlight?.Before).toBe('Renewals are processed monthly. ');
        expect(edgeReaders).toEqual([proposerId]);
        expect(edgeFilters[0]).toContain(GRAPH_A);
        expect(edgeFilters[0]).toContain("[ID] = 'edge-1'");

        // Without a focus, no edge evidence is read and no highlight appears.
        edgeFilters.length = 0;
        const unfocused = await LoadProposalEvidenceLinksForReview('p-hl', 25, USER, provider, { TargetGraphID: GRAPH_A, ProposerUserID: proposerId });
        expect(unfocused.Links[0].Highlight).toBeUndefined();
        expect(edgeFilters).toHaveLength(0);
    });

    it('Findings 759, 779, 837 & 866: enforces ContentSource.GraphID override, GraphOverlay.TargetGraphs, JSON-other-graph & unconfigured-source refusal, proposer-scoped excerpt reads, cross-graph canonical note block, missing-UserID refusal, and ExcerptsWithheld flag', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        const chunkEntityId = 'eeeeeeee-0000-4000-8000-000000000001';
        const graphsEntityId = GRAPHS_ENTITY_ID;
        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: Content Item Chunks'
                    ? { ID: chunkEntityId, Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: graphsEntityId, Name: name }
                      : name === 'MJ: Users' || name === 'MJ: User Roles'
                        ? undefined
                        : { ID: `ent-${name}`, Name: name },
            Entities: [{ ID: chunkEntityId, Name: 'MJ: Content Item Chunks' }],
        } as unknown as IMetadataProvider;

        const seenReadUsersByEntity = new Map<string, string[]>();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }, u?: { ID?: string }) => {
                const list = seenReadUsersByEntity.get(p.EntityName) ?? [];
                list.push(u?.ID ?? '');
                seenReadUsersByEntity.set(p.EntityName, list);
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'src-1', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-override-b', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null },
                            { ID: 'src-2', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-target-graphs', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null },
                            { ID: 'src-3', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-json-other', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null },
                            { ID: 'src-4', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-unconfigured', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null },
                            { ID: 'src-5', SourceEntityID: null, SourceRecordID: null, SourceGraphConceptID: 'concept-other-graph', SourceGraphEdgeID: null, SourceNoteID: null },
                            { ID: 'src-6', SourceEntityID: null, SourceRecordID: null, SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: 'note-other-user' },
                            { ID: 'src-7', SourceEntityID: null, SourceRecordID: null, SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: 'note-canonical-other-graph' },
                        ],
                        TotalRowCount: 7,
                    };
                }
                if (p.EntityName === 'MJ: Content Item Chunks') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'chunk-override-b', ContentItemID: 'item-override-b', Text: 'SECRET_OVERRIDDEN_BY_COLUMN_B' },
                            { ID: 'chunk-target-graphs', ContentItemID: 'item-tg', Text: 'ALLOWED_TARGET_GRAPHS_TEXT' },
                            { ID: 'chunk-json-other', ContentItemID: 'item-json-other', Text: 'SECRET_JSON_OTHER_GRAPH_TEXT' },
                            { ID: 'chunk-unconfigured', ContentItemID: 'item-unconfigured', Text: 'SECRET_UNCONFIGURED_SOURCE_TEXT' },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Content Items') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'item-override-b', ContentSourceID: 'cs-override-b' },
                            { ID: 'item-tg', ContentSourceID: 'cs-tg' },
                            { ID: 'item-json-other', ContentSourceID: 'cs-json-other' },
                            { ID: 'item-unconfigured', ContentSourceID: 'cs-unconfigured' },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'cs-override-b', GraphID: GRAPH_B, Configuration: JSON.stringify({ GraphOverlay: { GraphID: GRAPH_A } }) },
                            { ID: 'cs-tg', GraphID: null, Configuration: JSON.stringify({ GraphOverlay: { TargetGraphs: [{ GraphID: GRAPH_A }] } }) },
                            // Finding 866: restored JSON-names-other-graph and unconfigured-source refusal cases!
                            { ID: 'cs-json-other', GraphID: null, Configuration: JSON.stringify({ GraphID: GRAPH_B }) },
                            { ID: 'cs-unconfigured', GraphID: null, Configuration: null },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: [{ ID: 'concept-other-graph', GraphID: GRAPH_B, Name: 'SECRET_CONCEPT', Description: 'SECRET_DESC' }] };
                }
                if (p.EntityName === 'MJ: AI Agent Notes') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'note-other-user', Status: 'Active', IsCanonical: false, UserID: '99999999-9999-4999-8999-999999999999', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, Note: 'SECRET_PRIVATE_NOTE' },
                            // Finding 837: canonical note scoped to GRAPH_B MUST NOT leak into GRAPH_A!
                            { ID: 'note-canonical-other-graph', Status: 'Active', IsCanonical: true, UserID: USER.ID, PrimaryScopeEntityID: graphsEntityId, PrimaryScopeRecordID: GRAPH_B, Note: 'SECRET_CANONICAL_OTHER_GRAPH' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposerId = '77777777-7777-4777-8777-777777777777';
        const result = await LoadProposalEvidenceLinksForReview('p-1', 25, USER, provider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: proposerId,
        });
        expect(result.Links).toHaveLength(7);
        const serialized = JSON.stringify(result.Links);
        expect(serialized).toContain('ALLOWED_TARGET_GRAPHS_TEXT');
        expect(serialized).not.toContain('SECRET_OVERRIDDEN_BY_COLUMN_B');
        expect(serialized).not.toContain('SECRET_JSON_OTHER_GRAPH_TEXT');
        expect(serialized).not.toContain('SECRET_UNCONFIGURED_SOURCE_TEXT');
        expect(serialized).not.toContain('SECRET_CONCEPT');
        expect(serialized).not.toContain('SECRET_PRIVATE_NOTE');
        expect(serialized).not.toContain('SECRET_CANONICAL_OTHER_GRAPH');
        // Finding 837: excerpt reads executed AS the proposer (NOT batch USER) and ExcerptsWithheld flag is set!
        expect(seenReadUsersByEntity.get('MJ: Content Item Chunks')).toEqual([proposerId]);
        expect(result.ExcerptsWithheld).toBe(true);
        expect(result.ExcerptsWithheldReason).toContain('withheld');

        // Finding 837: missing ProposerUserID refuses excerpts (never skips check!) and sets ExcerptsWithheld=true
        const missingProposerRes = await LoadProposalEvidenceLinksForReview('p-1', 25, USER, provider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: null,
        });
        expect(JSON.stringify(missingProposerRes.Links)).not.toContain('ALLOWED_TARGET_GRAPHS_TEXT');
        expect(missingProposerRes.ExcerptsWithheld).toBe(true);

        // Finding 779: when proposer lacks Read permission on TargetGraphID, ALL excerpts are withheld!
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(false);
        const deniedRes = await LoadProposalEvidenceLinksForReview('p-1', 25, USER, provider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: '88888888-8888-4888-8888-888888888888',
        });
        expect(JSON.stringify(deniedRes.Links)).not.toContain('ALLOWED_TARGET_GRAPHS_TEXT');
        expect(deniedRes.ExcerptsWithheld).toBe(true);
    });

    it('Findings 780, 783, 786 & 789: filters dependents strictly to proposal graph, drains HasMore expiry pages, surfaces attempt Save()=false, and throws on failed diagnostic counts', async () => {
        // 1. Findings 780 & 838: LoadProposalDependentsForReview filters referenced payload concept IDs
        // by [GraphID] = targetGraphId BEFORE slicing and computes TotalCount strictly from same-graph rows!
        const depFilters: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string; ExtraFilter?: string }) => {
                depFilters.push(p.ExtraFilter ?? '');
                return { Success: true, Results: [{ ID: 'z-in-a', Name: 'SameGraphConcept', ConceptType: 'Term' }] };
            }),
        } as unknown as RunView);
        const depProp = makeProposal({
            AppliedGraphConceptID: null,
            PrimaryScopeRecordID: GRAPH_A,
            ProposedPayload: JSON.stringify({ parentId: 'a-other-graph', sourceRecordId: 'b-other-graph', targetRecordId: 'z-in-a' }),
        });
        // MaxDependents=1: even though 2 other-graph IDs sort before 'z-in-a', 'z-in-a' is NOT sliced out and TotalCount is 1 (not 3)!
        const depRes = await LoadProposalDependentsForReview(depProp, 1, USER, {} as IMetadataProvider, GRAPH_A);
        expect(depFilters.length).toBe(1);
        expect(depFilters[0]).toContain(`[GraphID] = '${GRAPH_A}'`);
        expect(depFilters[0]).toContain('z-in-a');
        expect(depRes.Dependents.map((d) => d.Name)).toEqual(['SameGraphConcept']);
        expect(depRes.TotalCount).toBe(1);
        expect(depRes.Truncated).toBe(false);

        // 2. Finding 786: failed-attempt Save() returning false surfaces save error in item outcome
        const unsavableProposal = makeProposal({
            ID: 'p-save-false',
            Save: vi.fn().mockResolvedValue(false),
            LatestResult: { CompleteMessage: 'disk full' } as MJAIAgentLearningCycleProposalEntity['LatestResult'],
        });
        const baseProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            GetEntityObject: vi.fn().mockResolvedValue(unsavableProposal),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) return { Success: true, Results: [unsavableProposal], TotalRowCount: 1 };
                if (p.EntityName === PROPOSAL_SOURCE_ENTITY) return { Success: false, ErrorMessage: 'source error' };
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);
        const saveFailRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            AutoPromote: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: baseProvider,
        });
        expect(saveFailRes.FailedCount).toBe(1);
        expect(saveFailRes.Items[0].ErrorMessage).toContain('attempt state save failed: disk full');

        // 3. Finding 789: countExcludedUnreviewedProposals throws on query failure (never silently returns 0)
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: false, Results: [], ErrorMessage: 'count query denied' },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);
        await expect(
            RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                AutoPromote: false,
                RunProvisionalExpiry: false,
                ContextUser: USER,
                Provider: baseProvider,
            }),
        ).rejects.toThrow(/count query denied/i);

        // 4. Finding 783: executeProvisionalExpiryStage follows HasMore across multiple pages
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);
        const expirySpy = vi.spyOn(ExpiryModule, 'ProcessExpiredProvisionalProposals')
            .mockResolvedValueOnce({
                GraphID: GRAPH_A,
                CheckedCount: 2,
                ExpiredCount: 1,
                RaisedProposalIDs: ['rat-1'],
                RaisedApprovalRequestIDs: ['req-1'],
                SkippedAlreadyOpenCount: 0,
                HasMore: true,
                NextStartRow: 2,
                MaxRowsCap: 2,
            })
            .mockResolvedValueOnce({
                GraphID: GRAPH_A,
                CheckedCount: 1,
                ExpiredCount: 1,
                RaisedProposalIDs: ['rat-2'],
                RaisedApprovalRequestIDs: ['req-2'],
                SkippedAlreadyOpenCount: 0,
                HasMore: false,
                NextStartRow: 3,
                MaxRowsCap: 2,
            });
        const pagedExpiry = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: false,
            RunProvisionalExpiry: true,
            ContextUser: USER,
            Provider: baseProvider,
        });
        expect(expirySpy).toHaveBeenCalledTimes(2);
        // Finding 869: verify second page received StartRow=2 from first page's NextStartRow!
        expect(expirySpy.mock.calls[0][3]?.StartRow).toBe(0);
        expect(expirySpy.mock.calls[1][3]?.StartRow).toBe(2);
        expect(pagedExpiry.ExpiredProvisionalResults[0].RaisedProposalIDs).toEqual(['rat-1', 'rat-2']);
        expect(pagedExpiry.ExpiredProvisionalResults[0].HasMore).toBe(false);

        // Finding 869: non-advancing NextStartRow records ONLY the no-advance error (never a duplicate max-page-cap error!)
        expirySpy.mockReset();
        expirySpy.mockResolvedValueOnce({
            GraphID: GRAPH_A,
            CheckedCount: 1,
            ExpiredCount: 0,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: 0,
            HasMore: true,
            NextStartRow: 0,
            MaxRowsCap: 2,
        });
        const stuckExpiry = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: false,
            RunProvisionalExpiry: true,
            ContextUser: USER,
            Provider: baseProvider,
        });
        expect(stuckExpiry.ExpiryErrors).toHaveLength(1);
        expect(stuckExpiry.ExpiryErrors[0].ErrorMessage).toMatch(/StartRow did not advance/i);
        expect(stuckExpiry.ExpiryErrors[0].ErrorMessage).not.toMatch(/maximum page cap/i);
    });

    it('Finding 769: isolates post-review auto-promotion error so stamped review still counts as ReviewedCount=1', async () => {
        const proposal = makeProposal({ ID: '50000000-0000-4000-8000-000000000769', AppliedGraphConceptID: 'c-1' });
        const mockReviewer: ICanonAIReviewerModel = {
            Review: async (input) => ({
                Decision: 'Approve',
                Rationale: 'Solid claim',
                Confidence: 0.9,
                CaseFor: ['Evidence'],
                CaseAgainst: [],
                ActualModelID: input.ReviewerModelID,
            }),
        };
        let txDepth2 = 0;
        const provider = {
            PlatformKey: 'sqlserver',
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            SupportsEntityTransactions: true,
            get TransactionScopeCacheKey() { return txDepth2 > 0 ? 'tx:batch2:1' : null; },
            get TransactionDepth() { return txDepth2; },
            IsInTransaction: false,
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txDepth2++;
                return {
                    Commit: vi.fn().mockImplementation(async () => { txDepth2--; }),
                    Rollback: vi.fn().mockImplementation(async () => { txDepth2--; }),
                };
            }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn().mockResolvedValue([{ ID: proposal.ID, Status: 'Awaiting Approval', AIReviewedAt: null }]),
        } as unknown as IMetadataProvider;

        vi.spyOn(ExpiryModule, 'ApplyAutomaticProposalPromotion').mockRejectedValue(new Error('transient lock timeout on promotion'));
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [proposal], TotalRowCount: 1 };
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
            AutoPromote: true,
            RunProvisionalExpiry: false,
            ReviewerModel: mockReviewer,
            ContextUser: USER,
            Provider: provider,
        });

        expect(res.ReviewedCount).toBe(1);
        expect(res.FailedCount).toBe(0);
        expect(res.AutoPromotedCount).toBe(0);
        expect(res.Items[0].Success).toBe(true);
        expect(res.Items[0].AutoPromotionError).toContain('transient lock timeout on promotion');
        expect(proposal.AIReviewAttemptCount).toBe(0);
    });

    it('Findings 903, 905, 908 & 879/907: validates ContentSourceBelongsToGraph schema, withholds on chunk Read denial & non-Graphs canonical note scope, and logs BlindCalibrationReviewError.CauseDetail server-side only', async () => {
        // Finding 903: ContentSource.GraphID overrides GraphOverlay.GraphID while GraphOverlay.TargetGraphs is ALWAYS also consulted!
        const colWithTargetGraphsCfg = JSON.stringify({ GraphOverlay: { TargetGraphs: [{ GraphID: GRAPH_B }] } });
        expect(ContentSourceBelongsToGraph(GRAPH_A, colWithTargetGraphsCfg, GRAPH_A)).toBe(true);
        expect(ContentSourceBelongsToGraph(GRAPH_A, colWithTargetGraphsCfg, GRAPH_B)).toBe(true);

        const overlayOnlyCfg = JSON.stringify({ GraphOverlay: { GraphID: GRAPH_B } });
        expect(ContentSourceBelongsToGraph(null, overlayOnlyCfg, GRAPH_B)).toBe(true);
        expect(ContentSourceBelongsToGraph(null, overlayOnlyCfg, GRAPH_A)).toBe(false);

        const colOverridesOverlayCfg = JSON.stringify({ GraphOverlay: { GraphID: GRAPH_B } });
        expect(ContentSourceBelongsToGraph(GRAPH_A, colOverridesOverlayCfg, GRAPH_A)).toBe(true);
        expect(ContentSourceBelongsToGraph(GRAPH_A, colOverridesOverlayCfg, GRAPH_B)).toBe(false);

        // Unconfigured or invented top-level keys return false
        expect(ContentSourceBelongsToGraph(null, null, GRAPH_A)).toBe(false);
        expect(
            ContentSourceBelongsToGraph(
                null,
                JSON.stringify({ GraphID: GRAPH_A, TargetGraphID: GRAPH_A, GraphIDs: [GRAPH_A] }),
                GRAPH_A,
            ),
        ).toBe(false);

        // Findings 905, 908 & 950: proposer lacking CanRead on MJ: Content Item Chunks (via GetUserPermisions)
        // withholds excerpts without querying or throwing, and canonical note scoped to a non-Graphs entity is withheld!
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        const chunkEntityId = 'eeeeeeee-0000-4000-8000-000000000001';
        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: Content Item Chunks'
                    ? { ID: chunkEntityId, Name: name, GetUserPermisions: () => ({ CanRead: false }) }
                    : name === 'MJ: Graphs'
                      ? { ID: GRAPHS_ENTITY_ID, Name: name }
                      : name === 'MJ: Users' || name === 'MJ: User Roles'
                        ? undefined
                        : { ID: `ent-${name}`, Name: name, GetUserPermisions: () => ({ CanRead: true }) },
            Entities: [{ ID: chunkEntityId, Name: 'MJ: Content Item Chunks' }],
        } as unknown as IMetadataProvider;

        const runViewSpy = vi.fn().mockImplementation(async (p: { EntityName: string }) => {
            if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                return {
                    Success: true,
                    Results: [
                        { ID: 'src-c', SourceEntityID: chunkEntityId, SourceRecordID: 'chunk-denied', SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: null },
                        { ID: 'src-n', SourceEntityID: null, SourceRecordID: null, SourceGraphConceptID: null, SourceGraphEdgeID: null, SourceNoteID: 'note-non-graph-scope' },
                    ],
                    TotalRowCount: 2,
                };
            }
            if (p.EntityName === 'MJ: AI Agent Notes') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'note-non-graph-scope',
                            Status: 'Active',
                            IsCanonical: true,
                            UserID: USER.ID,
                            PrimaryScopeEntityID: 'ent-some-other-entity',
                            PrimaryScopeRecordID: GRAPH_A,
                            Note: 'SECRET_NON_GRAPH_CANONICAL_NOTE',
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as unknown as RunView);

        const hydrated = await LoadProposalEvidenceLinksForReview('p-908', 25, USER, provider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: USER.ID,
        });
        expect(hydrated.ExcerptsWithheld).toBe(true);
        expect(JSON.stringify(hydrated.Links)).not.toContain('SECRET_NON_GRAPH_CANONICAL_NOTE');
        // Finding 950: never even queried MJ: Content Item Chunks because GetUserPermisions(proposer).CanRead was false!
        expect(runViewSpy.mock.calls.some((c) => c[0]?.EntityName === 'MJ: Content Item Chunks')).toBe(false);

        // Findings 879 & 907: BlindCalibrationReviewError logs CauseDetail on server via LogError while persisting fixed text
        const logErrorSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        const blindFailProp = makeProposal({ ID: 'p-blind-err-907' });
        const errProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            GetEntityObject: vi.fn().mockResolvedValue(blindFailProp),
        } as unknown as IMetadataProvider;
        vi.spyOn(ReviewerModule, 'ReviewCanonProposalWithAI').mockRejectedValueOnce(
            new BlindCalibrationReviewError('SERVER_ONLY_CAUSE_DETAIL_907'),
        );
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) return { Success: true, Results: [blindFailProp], TotalRowCount: 1 };
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);

        const errBatch = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            AutoPromote: false,
            RunProvisionalExpiry: false,
            ContextUser: USER,
            Provider: errProvider,
        });
        expect(errBatch.FailedCount).toBe(1);
        expect(blindFailProp.AIReviewLastError).toBe(BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE);
        expect(blindFailProp.AIReviewLastError).not.toContain('SERVER_ONLY_CAUSE_DETAIL_907');
        expect(logErrorSpy.mock.calls.some((args) => String(args[0]).includes('SERVER_ONLY_CAUSE_DETAIL_907'))).toBe(true);
    });

    it('Finding 975: missing entity metadata marks excerpts withheld, and non-permission RunView failure throws', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        const chunkEntId = 'e-chunk-975';
        const missingMetaProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            Entities: [
                { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' },
                { ID: chunkEntId, Name: 'MJ: Content Item Chunks' },
            ],
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return {
                        Success: true,
                        Results: [{ SourceEntityID: chunkEntId, SourceRecordID: 'chunk-missing-meta', RelevanceNote: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const missingRes = await LoadProposalEvidenceLinksForReview('p-975-missing', 25, USER, missingMetaProvider, {
            TargetGraphID: GRAPH_A,
            ProposerUserID: USER.ID,
        });
        expect(missingRes.ExcerptsWithheld).toBe(true);

        // Non-permission RunView error when proposer HAS CanRead MUST throw (never silently withhold)
        const failingProvider = {
            EntityByName: (name: string) => {
                if (name === 'MJ: Graphs') return { ID: GRAPHS_ENTITY_ID, Name: name };
                if (name === 'MJ: Content Item Chunks') {
                    return {
                        ID: chunkEntId,
                        Name: name,
                        GetUserPermisions: () => ({ CanRead: true }),
                    };
                }
                return undefined;
            },
            Entities: [
                { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' },
                { ID: chunkEntId, Name: 'MJ: Content Item Chunks', GetUserPermisions: () => ({ CanRead: true }) },
            ],
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return {
                        Success: true,
                        Results: [{ SourceEntityID: chunkEntId, SourceRecordID: 'chunk-db-err', RelevanceNote: null }],
                    };
                }
                if (p.EntityName === 'MJ: Content Item Chunks') {
                    return { Success: false, Results: [], ErrorMessage: 'Transient database timeout' };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        await expect(
            LoadProposalEvidenceLinksForReview('p-975-err', 25, USER, failingProvider, {
                TargetGraphID: GRAPH_A,
                ProposerUserID: USER.ID,
            }),
        ).rejects.toThrow(/Transient database timeout/);
    });

    it('C2 hardening (R2-H5, H7/R2-M5, M3, H2/R2-M2): skips uncredentialed reviewer at $0 without failing attempts, halts cleanly on AbortSignal, validates reset state, and enforces pre-call MaxCostUSD', async () => {
        const { NoCredentialedReviewerModelError } = await import('../canon/CanonProposalAIReviewer');
        const { CanonGovernanceError } = await import('../canon/CanonGovernanceError');
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

        // 1. M3: ResetFailedCanonProposalReview rejects a fresh Pending proposal with 0 attempts
        const pendingProp = makeProposal({
            ID: 'p-pending-0',
            Status: 'Awaiting Approval',
            AIReviewState: 'Pending',
            AIReviewAttemptCount: 0,
            AIReviewedAt: null,
        });
        const resetProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            GetEntityObject: vi.fn().mockResolvedValue(pendingProp),
        } as unknown as IMetadataProvider;
        await expect(ResetFailedCanonProposalReview('p-pending-0', OWNER, resetProvider)).rejects.toThrow(
            /not in Failed\/retrying state/i,
        );
        expect(pendingProp.Save).not.toHaveBeenCalled();

        // 2. R2-H5: NoCredentialedReviewerModelError skips at $0 without incrementing attempts or marking Failed
        const propNoCred = makeProposal({
            ID: 'p-no-cred',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_A,
            AIReviewState: 'Pending',
            AIReviewAttemptCount: 0,
        });
        const propCost1 = makeProposal({
            ID: 'p-cost-1',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_A,
            AIReviewState: 'Pending',
            AIReviewAttemptCount: 0,
        });
        const propCost2 = makeProposal({
            ID: 'p-cost-2',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_A,
            AIReviewState: 'Pending',
            AIReviewAttemptCount: 0,
        });

        let batchProposals = [propNoCred];
        const batchProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            GetEntityObject: vi.fn().mockResolvedValue(propNoCred),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return { Success: true, Results: batchProposals, TotalRowCount: batchProposals.length };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);

        const noCredRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: 'm-rev-1',
            ReviewerModel: {
                Review: vi.fn().mockRejectedValue(
                    new NoCredentialedReviewerModelError('No credentialed independent reviewer available'),
                ),
            },
            ContextUser: USER,
            Provider: batchProvider,
        });
        expect(noCredRes.FailedCount).toBe(0);
        expect(noCredRes.SkippedCount).toBe(1);
        expect(noCredRes.SkippedItems[0].ProposalID).toBe('p-no-cred');
        expect(propNoCred.Save).not.toHaveBeenCalled();

        // 3. H7 / R2-M5: AbortSignal firing mid-review throws CANCELLED without recording a failed attempt
        const abortController = new AbortController();
        const abortReviewer = {
            Review: vi.fn(async () => {
                abortController.abort();
                throw new Error('aborted during network call');
            }),
        };
        await expect(
            RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                RunAIReview: true,
                RunProvisionalExpiry: false,
                AutoPromote: false,
                ReviewerModelID: 'm-rev-1',
                ReviewerModel: abortReviewer,
                AbortSignal: abortController.signal,
                ContextUser: USER,
                Provider: batchProvider,
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(propNoCred.Save).not.toHaveBeenCalled();

        // 4. H2 / R2-M2: MaxCostUSD enforces pre-call budget across batch items
        batchProposals = [propCost1, propCost2];
        const zeroBudgetReviewSpy = vi.fn();
        const zeroBudgetRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            MaxCostUSD: 0,
            ReviewerModelID: 'm-rev-1',
            ReviewerModel: { Review: zeroBudgetReviewSpy },
            ContextUser: USER,
            Provider: batchProvider,
        });
        expect(zeroBudgetReviewSpy).not.toHaveBeenCalled();
        expect(zeroBudgetRes.StoppedAtCostCap).toBe(true);
        expect(zeroBudgetRes.ReviewedCount).toBe(0);
        expect(zeroBudgetRes.PendingRemainingCount).toBe(2);
    });

    it('Round 2 hardening (Astra H4/M6/M8, Opus H1): charges failed review spend, stops fail-closed on unknown cost, scans past credential-skipped rows, and invokes validateBeforeResetInTx inside tx', async () => {
        const { NoCredentialedReviewerModelError } = await import('../canon/CanonProposalAIReviewer');
        const { LearningPromptExecutionError } = await import('../learning/CanonLearningPromptUtils');
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

        // 1. Astra H4 / Opus H1: Failed review throwing LearningPromptExecutionError charges CostUSD,
        //    and a second proposal is halted when MaxCostUSD is reached; unknown CostUSD stops fail-closed!
        const pFailSpend1 = makeProposal({ ID: 'p-spend-1', AIReviewAttemptCount: 0 });
        const pFailSpend2 = makeProposal({ ID: 'p-spend-2', AIReviewAttemptCount: 0 });
        const spendProvider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            GetEntityObject: vi.fn(async () => pFailSpend1),
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [pFailSpend1, pFailSpend2], TotalRowCount: 2 };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);

        let failReviewCalls = 0;
        const spendRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            MaxCostUSD: 0.2,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: {
                Review: vi.fn(async () => {
                    failReviewCalls++;
                    throw new LearningPromptExecutionError('Malformed JSON output after spend', {
                        PromptRunID: 'pr-fail-spend-1',
                        CostUSD: 0.25,
                    });
                }),
            },
            ContextUser: USER,
            Provider: spendProvider,
        });
        expect(failReviewCalls).toBe(1);
        expect(spendRes.FailedCount).toBe(1);
        expect(spendRes.TotalCostUSD).toBeCloseTo(0.25, 6);
        expect(spendRes.StoppedAtCostCap).toBe(true);

        // Unknown CostUSD (null) on paid call halts batch fail-closed (StoppedForUnknownCost=true)!
        let unkReviewCalls = 0;
        const unkRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            MaxCostUSD: 0.5,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: {
                Review: vi.fn(async () => {
                    unkReviewCalls++;
                    return {
                        Decision: 'Approve',
                        Rationale: 'Approved with missing billing metadata',
                        Confidence: 0.85,
                        CaseFor: ['Evidence'],
                        CaseAgainst: [],
                        ActualModelID: MODEL_REVIEWER,
                        CostUSD: null,
                        PromptExecuted: true,
                    };
                }),
            },
            ContextUser: USER,
            Provider: spendProvider,
        });
        expect(unkReviewCalls).toBe(1);
        expect(unkRes.StoppedForUnknownCost).toBe(true);
        expect(unkRes.StoppedAtCostCap).toBe(true);

        // 2. Astra M8: Credential-skipped head proposal does NOT starve runnable proposals and counts in PendingRemainingCount!
        const pHeadNoCred = makeProposal({ ID: '50000000-0000-4000-8000-000000000801', ProposingModelID: MODEL_PROPOSER });
        const pRunnable = makeProposal({ ID: '50000000-0000-4000-8000-000000000802', ProposingModelID: MODEL_PROPOSER });
        let pageCalls = 0;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string }) => {
                if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    pageCalls++;
                    if (pageCalls === 1) {
                        return { Success: true, Results: [pHeadNoCred], TotalRowCount: 2 };
                    }
                    // Keyset cursor filters strictly after pHeadNoCred, so 1 row remains in cursor view.
                    return { Success: true, Results: [pRunnable], TotalRowCount: 1 };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        } as unknown as RunView);
        let txDepthScan = 0;
        const scanProvider = {
            PlatformKey: 'sqlserver',
            SupportsEntityTransactions: true,
            get TransactionScopeCacheKey() { return txDepthScan > 0 ? 'tx:scan:1' : null; },
            get TransactionDepth() { return txDepthScan; },
            IsInTransaction: false,
            BeginEntityTransaction: vi.fn(async () => {
                txDepthScan++;
                return {
                    Commit: vi.fn(async () => { txDepthScan--; }),
                    Rollback: vi.fn(async () => { txDepthScan--; }),
                };
            }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn().mockResolvedValue([{ ID: pRunnable.ID, Status: 'Awaiting Approval', AIReviewedAt: null }]),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;

        const scanRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            MaxProposals: 1,
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: {
                Review: vi.fn(async (input) => {
                    if (input.ProposalID === pHeadNoCred.ID) {
                        throw new NoCredentialedReviewerModelError('Same model as proposer');
                    }
                    return {
                        Decision: 'Approve',
                        Rationale: 'Runnable proposal approved',
                        Confidence: 0.9,
                        CaseFor: ['Good'],
                        CaseAgainst: [],
                        ActualModelID: MODEL_REVIEWER,
                        CostUSD: 0.02,
                        PromptExecuted: true,
                    };
                }),
            },
            ContextUser: USER,
            Provider: scanProvider,
        });
        expect(scanRes.ReviewedCount).toBe(1);
        expect(scanRes.CredentialSkippedCount).toBe(1);
        expect(scanRes.PendingRemainingCount).toBe(1);

        // 3. Astra M6: ResetFailedCanonProposalReview runs validateBeforeResetInTx before mutating!
        const failedResetTarget = makeProposal({
            ID: 'p-reset-m6',
            AIReviewState: 'Failed',
            AIReviewAttemptCount: 3,
            AIReviewLastError: 'timeout',
        });
        const resetM6Provider = {
            EntityByName: (name: string) => (name === 'MJ: Graphs' ? { ID: GRAPHS_ENTITY_ID, Name: name } : undefined),
            GetEntityObject: vi.fn().mockResolvedValue(failedResetTarget),
        } as unknown as IMetadataProvider;
        await expect(
            ResetFailedCanonProposalReview(
                'p-reset-m6',
                OWNER,
                resetM6Provider,
                undefined,
                async () => {
                    throw new Error('Sibling replay target rejected inside reset transaction');
                },
            ),
        ).rejects.toThrow(/Sibling replay target rejected/);
        expect(failedResetTarget.Save).not.toHaveBeenCalled();
    });
});
