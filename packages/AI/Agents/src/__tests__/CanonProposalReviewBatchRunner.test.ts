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
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    EnsureProviderScopedAICatalog,
    GetProviderScopedAIEngine,
} from '../learning/CanonLearningPromptUtils';
import { ResolveConfiguredWorkflow } from '../ConfiguredWorkflowResolver';
import { AIEngineGraphRepository } from '../agent-types/flow-graph-adapters';
import {
    AssertProposalReviewClaimTokenMatches,
    PROPOSAL_REVIEW_CLAIM_PREFIX,
    ReadCanonReviewRotationCursor,
    SaveCanonReviewRotationCursor,
} from '../canon/CanonProposalReviewClaims';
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
import * as BatchHelpersModule from '../canon/CanonProposalReviewBatchHelpers';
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

/**
 * Stateful in-memory table factory backing `provider.GetEntityObject` for SQL-transactional mock
 * providers so `AcquireCanonProposalReviewClaim`, `ReleaseCanonProposalReviewClaim`, and
 * `StampCanonProposalAIReview` observe each other's persisted row mutations by ID (Astra R15-M16).
 */
function makeProposalTableEntityFactory(
    rows: readonly MJAIAgentLearningCycleProposalEntity[],
): () => Promise<MJAIAgentLearningCycleProposalEntity> {
    const byId = new Map<string, MJAIAgentLearningCycleProposalEntity>();
    for (const row of rows) {
        byId.set(row.ID.toLowerCase(), row);
    }
    return async () => {
        let bound: MJAIAgentLearningCycleProposalEntity = rows[0];
        const proxy = new Proxy({} as Record<string, unknown>, {
            get(_target, prop) {
                if (prop === 'InnerLoad') {
                    return async (ck: { KeyValuePairs?: Array<{ Value?: unknown }> }) => {
                        const rawId = ck?.KeyValuePairs?.[0]?.Value;
                        const match = typeof rawId === 'string' ? byId.get(rawId.toLowerCase()) : undefined;
                        if (!match) return false;
                        bound = match;
                        return true;
                    };
                }
                if (prop === 'Save') {
                    return async () => true;
                }
                return Reflect.get(bound as unknown as Record<string, unknown>, prop);
            },
            set(_target, prop, value) {
                return Reflect.set(bound as unknown as Record<string, unknown>, prop, value);
            },
        });
        return proxy as unknown as MJAIAgentLearningCycleProposalEntity;
    };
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
            GetEntityObject: vi.fn().mockImplementation(makeProposalTableEntityFactory([noProposerProposal])),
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
            GetEntityObject: vi.fn().mockImplementation(makeProposalTableEntityFactory([proposal])),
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
            GetEntityObject: vi.fn().mockImplementation(makeProposalTableEntityFactory([pHeadNoCred, pRunnable])),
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

    it('Round 4 hardening (Astra R4-H6/M7/M8, Opus R4-M15): dual-lock deterministic ordering, cross-invocation cursor rotation, concurrent review claim, and two-provider AIEngine isolation', async () => {
        // 1. Astra R3-M6 / Opus R4-M15: ResetFailedCanonProposalReview with distinct additionalLockProposalId locks BOTH in sorted UUID order!
        const lockedIdsOrder: string[] = [];
        const idHigh = 'ffff0000-0000-4000-8000-000000000099';
        const idLow = '0000aaaa-0000-4000-8000-000000000001';
        const failedResetProposal = makeProposal({
            ID: idHigh,
            AIReviewState: 'Failed',
            AIReviewAttemptCount: 3,
            AIReviewLastError: 'transient error',
        });
        const dualLockProvider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                Commit: vi.fn(async () => undefined),
                Rollback: vi.fn(async () => undefined),
            })),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn(async (_sql: string, params?: unknown[]) => {
                const lockedId = String(params?.[0] ?? '');
                lockedIdsOrder.push(lockedId);
                return [
                    {
                        ID: lockedId,
                        Status: 'Awaiting Approval',
                        AIReviewedAt: null,
                        AIReviewState: 'Failed',
                        AIReviewAttemptCount: 3,
                    },
                ];
            }),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            GetEntityObject: vi.fn().mockResolvedValue(failedResetProposal),
        } as unknown as IMetadataProvider;

        const resetRes = await ResetFailedCanonProposalReview(
            idHigh,
            OWNER,
            dualLockProvider,
            undefined,
            undefined,
            idLow,
        );
        expect(resetRes.Reset).toBe(true);
        expect(lockedIdsOrder).toEqual([idLow, idHigh]); // Deterministic ascending UUID order prevents deadlocks!

        // 2. Astra R4-M7: Cross-invocation cursor rotation advances past 3+ credential-skipped proposals to review #4 on next run!
        const fourProposals = [1, 2, 3, 4].map((n) =>
            makeProposal({
                ID: `44444444-0000-4000-8000-00000000000${n}`,
                __mj_CreatedAt: new Date(`2026-12-0${n}T00:00:00Z`),
            }),
        );
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockImplementation(async (params: { EntityName?: string; ExtraFilter?: string; MaxRows?: number }) => {
                if (params.EntityName !== PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [], TotalRowCount: 0 };
                }
                const filter = String(params.ExtraFilter ?? '');
                const cursorMatch = filter.match(/\[__mj_CreatedAt\] > '([^']+)'/);
                const afterIso = cursorMatch ? cursorMatch[1] : null;
                const filtered = afterIso
                    ? fourProposals.filter((p) => new Date(p.__mj_CreatedAt!).toISOString() > afterIso)
                    : fourProposals;
                const page = filtered.slice(0, params.MaxRows ?? 1);
                return { Success: true, Results: page, TotalRowCount: filtered.length };
            }),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        }) as unknown as RunView);

        let rotTxDepth = 0;
        const rotationProvider = {
            InstanceConnectionString: 'postgres://icf-test/rotation_cursor_db',
            SupportsEntityTransactions: true,
            get EntityTransactionDepth() {
                return rotTxDepth;
            },
            BeginEntityTransaction: vi.fn(async () => {
                rotTxDepth++;
                return {
                    Commit: vi.fn(async () => { rotTxDepth--; }),
                    Rollback: vi.fn(async () => { rotTxDepth--; }),
                };
            }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn().mockResolvedValue([{ ID: fourProposals[3].ID, Status: 'Awaiting Approval', AIReviewedAt: null }]),
            GetEntityObject: vi.fn().mockImplementation(makeProposalTableEntityFactory(fourProposals)),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;

        const reviewerForRotation: ICanonAIReviewerModel = {
            Review: vi.fn(async (input) => {
                if (input.ProposalID !== fourProposals[3].ID) {
                    throw new ReviewerModule.NoCredentialedReviewerModelError('Proposer vendor only');
                }
                return {
                    Decision: 'Approve',
                    Rationale: 'Fourth proposal reviewed',
                    Confidence: 0.91,
                    CaseFor: ['Valid'],
                    CaseAgainst: [],
                    ActualModelID: MODEL_REVIEWER,
                    CostUSD: 0.02,
                };
            }),
        };

        // Run 1 scans 3 pages (proposals 1, 2, 3 all credential-skipped) and saves rotation cursor at #3
        const rotRun1 = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            MaxProposals: 1,
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: reviewerForRotation,
            ContextUser: USER,
            Provider: rotationProvider,
        });
        expect(rotRun1.ReviewedCount).toBe(0);
        expect(rotRun1.CredentialSkippedCount).toBe(3);

        // Run 2 resumes from the saved cursor and immediately reaches & reviews proposal #4!
        const rotRun2 = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            MaxProposals: 1,
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: reviewerForRotation,
            ContextUser: USER,
            Provider: rotationProvider,
        });
        expect(rotRun2.ReviewedCount).toBe(1);
        expect(rotRun2.Items[0]?.ProposalID).toBe(fourProposals[3].ID);

        // 3. Astra R4-M8: Concurrent review batches targeting the same proposal execute the LLM ONLY ONCE!
        const sharedProposal = makeProposal({ ID: '55555555-0000-4000-8000-000000000001' });
        vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
            RunView: vi.fn().mockImplementation(async (params: { EntityName?: string }) =>
                params.EntityName === PROPOSAL_LEDGER_ENTITY
                    ? { Success: true, Results: [sharedProposal], TotalRowCount: 1 }
                    : { Success: true, Results: [], TotalRowCount: 0 },
            ),
            RunViews: vi.fn().mockResolvedValue([
                { Success: true, Results: [], TotalRowCount: 0 },
                { Success: true, Results: [], TotalRowCount: 0 },
            ]),
        }) as unknown as RunView);
        let claimTxDepth = 0;
        const claimProvider = {
            InstanceConnectionString: 'postgres://icf-test/concurrent_claim_db',
            SupportsEntityTransactions: true,
            get EntityTransactionDepth() {
                return claimTxDepth;
            },
            BeginEntityTransaction: vi.fn(async () => {
                claimTxDepth++;
                return {
                    Commit: vi.fn(async () => { claimTxDepth--; }),
                    Rollback: vi.fn(async () => { claimTxDepth--; }),
                };
            }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: vi.fn().mockResolvedValue([{ ID: sharedProposal.ID, Status: 'Awaiting Approval', AIReviewedAt: null }]),
            GetEntityObject: vi.fn().mockImplementation(makeProposalTableEntityFactory([sharedProposal])),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
        } as unknown as IMetadataProvider;
        let releaseFirstReview!: () => void;
        const firstReviewGate = new Promise<void>((resolve) => {
            releaseFirstReview = resolve;
        });
        let reviewLlmCalls = 0;
        const slowReviewer: ICanonAIReviewerModel = {
            Review: vi.fn(async () => {
                reviewLlmCalls++;
                await firstReviewGate;
                return {
                    Decision: 'Approve',
                    Rationale: 'Single review only',
                    Confidence: 0.9,
                    CaseFor: ['Good'],
                    CaseAgainst: [],
                    ActualModelID: MODEL_REVIEWER,
                    CostUSD: 0.02,
                };
            }),
        };
        const batchOne = RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: slowReviewer,
            ContextUser: USER,
            Provider: claimProvider,
        });
        await new Promise((r) => setTimeout(r, 15));
        const batchTwo = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: slowReviewer,
            ContextUser: USER,
            Provider: claimProvider,
        });
        releaseFirstReview();
        const batchOneRes = await batchOne;
        expect(reviewLlmCalls).toBe(1);
        expect(batchOneRes.ReviewedCount).toBe(1);
        expect(batchTwo.ReviewedCount).toBe(0);
        expect(batchTwo.SkippedItems.some((s) => s.Reason.includes('claimed'))).toBe(true);
    });

    it('Astra R5-H3 / Opus R5-M3: UNMOCKED simultaneous two-provider isolation across EnsureProviderScopedAICatalog, ResolveConfiguredWorkflow, and AIEngineGraphRepository', async () => {
        vi.restoreAllMocks();
        const makeIsolatedConnProvider = (label: 'A' | 'B'): IMetadataProvider => {
            const agentId = label === 'A' ? '10000000-0000-4000-8000-0000000000a1' : '20000000-0000-4000-8000-0000000000b2';
            const stepId = label === 'A' ? '10000000-0000-4000-8000-0000000001a1' : '20000000-0000-4000-8000-0000000001b2';
            const pathId = label === 'A' ? '10000000-0000-4000-8000-0000000002a1' : '20000000-0000-4000-8000-0000000002b2';
            const promptId = label === 'A' ? '10000000-0000-4000-8000-0000000003a1' : '20000000-0000-4000-8000-0000000003b2';
            const flowTypeId = label === 'A' ? '10000000-0000-4000-8000-0000000004a1' : '20000000-0000-4000-8000-0000000004b2';
            const runViewImpl = async (p: CoreModule.RunViewParams): Promise<CoreModule.RunViewResult> => {
                const mk = (results: unknown[]): CoreModule.RunViewResult => ({
                    Success: true,
                    Results: results,
                    UserViewRunID: '',
                    RowCount: results.length,
                    TotalRowCount: results.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                });
                switch (p.EntityName) {
                    case 'MJ: Application Settings':
                        return mk([{ ID: `set-${label}`, Name: 'AgentLearning.CycleWorkflow', Value: `ICF Flow ${label}`, ApplicationID: null }]);
                    case 'MJ: AI Agent Types':
                        return mk([{ ID: flowTypeId, Name: 'Flow' }]);
                    case 'MJ: AI Agents':
                        return mk([{ ID: agentId, Name: `ICF Flow ${label}`, Status: 'Active', TypeID: flowTypeId }]);
                    case 'MJ: AI Prompts':
                        return mk([{ ID: promptId, Name: `ICF Prompt ${label}`, Status: 'Active' }]);
                    case 'MJ: AI Agent Steps':
                        return mk([{ ID: stepId, AgentID: agentId, Name: `Step ${label}`, Status: 'Active', StartingStep: true }]);
                    case 'MJ: AI Agent Step Paths':
                        return mk([{ ID: pathId, OriginStepID: stepId, DestinationStepID: stepId, Priority: 1 }]);
                    default:
                        return mk([]);
                }
            };
            return {
                InstanceConnectionString: `postgres://icf-tenant-${label.toLowerCase()}.invalid/mj`,
                EntityByName: (name: string) => ({
                    ID: `ent-${label}-${name}`,
                    Name: name,
                    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
                }),
                Entities: [],
                RunView: runViewImpl,
                RunViews: async (params: CoreModule.RunViewParams[]) => Promise.all(params.map(runViewImpl)),
            } as unknown as IMetadataProvider;
        };

        const provA = makeIsolatedConnProvider('A');
        const provB = makeIsolatedConnProvider('B');
        // Before loading either isolated catalog, GetProviderScopedAIEngine MUST fail closed (never cross-bleed global AIEngine)!
        expect(GetProviderScopedAIEngine(provA, USER).Prompts).toEqual([]);
        expect(GetProviderScopedAIEngine(provB, USER).Prompts).toEqual([]);

        const catA = await EnsureProviderScopedAICatalog(provA, USER);
        const catB = await EnsureProviderScopedAICatalog(provB, USER);
        expect(catA).not.toBe(catB);
        expect(GetProviderScopedAIEngine(provA, USER).Prompts.map((p) => p.Name)).toEqual(['ICF Prompt A']);
        expect(GetProviderScopedAIEngine(provB, USER).Prompts.map((p) => p.Name)).toEqual(['ICF Prompt B']);

        const wfA = await ResolveConfiguredWorkflow({
            Provider: provA,
            ContextUser: USER,
            SettingName: 'AgentLearning.CycleWorkflow',
            DefaultWorkflowName: 'Agent Learning: Canon Cycle Workflow',
            RequiredAgentTypeName: 'Flow',
        });
        const wfB = await ResolveConfiguredWorkflow({
            Provider: provB,
            ContextUser: USER,
            SettingName: 'AgentLearning.CycleWorkflow',
            DefaultWorkflowName: 'Agent Learning: Canon Cycle Workflow',
            RequiredAgentTypeName: 'Flow',
        });
        expect(wfA.Found).toBe(true);
        expect(wfB.Found).toBe(true);
        expect(wfA.Agent?.Name).toBe('ICF Flow A');
        expect(wfB.Agent?.Name).toBe('ICF Flow B');

        const repoA = new AIEngineGraphRepository(wfA.Agent!.ID, provA, USER);
        const repoB = new AIEngineGraphRepository(wfB.Agent!.ID, provB, USER);
        expect(repoA.GetStartNodes().map((s) => s.name)).toEqual(['Step A']);
        expect(repoB.GetStartNodes().map((s) => s.name)).toEqual(['Step B']);
        expect(new AIEngineGraphRepository(wfB.Agent!.ID, provA, USER).GetStartNodes()).toEqual([]);
    });

    it('Round 5 hardening (Astra H9/H11/M3, Opus M4/M5/L3): acquisition-time clock, fenced claim token reload & mismatch rejection, rotation cursor preservation on budget deferral, authoritative pending count, and expiry-throw spend preservation', async () => {
        // 1. Astra R5-H9 / Opus R5-M5: AssertProposalReviewClaimTokenMatches enforces lease ownership
        const futureIso = new Date(Date.now() + 600_000).toISOString();
        expect(() =>
            AssertProposalReviewClaimTokenMatches(
                'p-fence',
                'Retrying',
                `${PROPOSAL_REVIEW_CLAIM_PREFIX}${futureIso}:tok-other`,
                'tok-ours',
                Date.now(),
            ),
        ).toThrow(/lease token mismatch/i);
        expect(() =>
            AssertProposalReviewClaimTokenMatches(
                'p-fence',
                'Retrying',
                `${PROPOSAL_REVIEW_CLAIM_PREFIX}${futureIso}:tok-ours`,
                'tok-ours',
                Date.now(),
            ),
        ).not.toThrow();

        // 2. Astra R5-H9 / Opus R5-M4 / Opus R5-L3 / Astra R5-M3:
        //    - Dynamic acquisition-time clock advances 12 minutes between proposal 1 and proposal 2,
        //      yet proposal 2 gets a FRESH unexpired claim!
        //    - Budget deferral after proposal 1 does NOT advance rotation cursor past deferred proposal 2!
        //    - When rotated, PendingRemainingCount uses authoritative full-scope count!
        let virtualNowMs = Date.parse('2026-06-01T10:00:00.000Z');
        const p1 = makeProposal({
            ID: '10000000-0000-4000-8000-000000000501',
            __mj_CreatedAt: new Date('2026-06-01T01:00:00.000Z'),
        });
        const p2 = makeProposal({
            ID: '10000000-0000-4000-8000-000000000502',
            __mj_CreatedAt: new Date('2026-06-01T02:00:00.000Z'),
        });
        const p3 = makeProposal({
            ID: '10000000-0000-4000-8000-000000000503',
            __mj_CreatedAt: new Date('2026-06-01T03:00:00.000Z'),
        });
        const allProposals = [p1, p2, p3];
        const savedClaimMarkers: Array<{ id: string; lastError: string | null }> = [];
        const origSave1 = p1.Save;
        p1.Save = vi.fn(async () => {
            savedClaimMarkers.push({ id: p1.ID, lastError: p1.AIReviewLastError });
            return origSave1();
        });

        const r5Provider = {
            InstanceConnectionString: 'postgres://icf-r5-review.invalid/mj',
            PlatformKey: 'postgresql',
            QuoteIdentifier: (s: string) => `"${s}"`,
            QuoteSchema: (schema: string, table: string) => `"${schema}"."${table}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            Dialect: {
                QuoteIdentifier: (s: string) => `"${s}"`,
                QuoteSchema: (schema: string, table: string) => `"${schema}"."${table}"`,
                ParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            },
            ExecuteSQL: vi.fn(async (_sql: string, params?: unknown[]) => {
                const targetId = String(params?.[0] ?? '');
                const row = allProposals.find((p) => p.ID.toLowerCase() === targetId.toLowerCase());
                return row ? [row] : [];
            }),
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                Commit: vi.fn(async () => undefined),
                Rollback: vi.fn(async () => undefined),
            })),
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: name }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            GetEntityObject: vi.fn(async (_ent: string) => {
                const fresh = makeProposal({ ID: 'p-fresh' });
                fresh.InnerLoad = vi.fn(async (ck: CoreModule.CompositeKey) => {
                    const targetId = String(ck.KeyValuePairs[0]?.Value ?? '');
                    const match = allProposals.find((x) => x.ID === targetId);
                    if (!match) return false;
                    Object.assign(fresh, {
                        ID: match.ID,
                        Status: match.Status,
                        AIReviewState: match.AIReviewState,
                        AIReviewLastError: match.AIReviewLastError,
                        AIReviewAttemptCount: match.AIReviewAttemptCount,
                        AIReviewedAt: match.AIReviewedAt,
                        AIReviewerDecision: match.AIReviewerDecision,
                    });
                    return true;
                });
                fresh.Save = vi.fn(async () => {
                    const match = allProposals.find((x) => x.ID === fresh.ID);
                    if (match) {
                        match.AIReviewState = fresh.AIReviewState;
                        match.AIReviewLastError = fresh.AIReviewLastError;
                        match.AIReviewAttemptCount = fresh.AIReviewAttemptCount;
                        match.AIReviewedAt = fresh.AIReviewedAt;
                        match.AIReviewerDecision = fresh.AIReviewerDecision;
                        savedClaimMarkers.push({ id: match.ID, lastError: match.AIReviewLastError });
                    }
                    return true;
                });
                return fresh;
            }),
        } as unknown as IMetadataProvider;

        const r5RunView = vi.fn(async (params: CoreModule.RunViewParams) => {
            if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                const filter = params.ExtraFilter ?? '';
                const pending = allProposals.filter((p) => p.AIReviewedAt === null);
                // Handle single-row lock read by ID
                const idMatch = filter.match(/\[ID\] = '([^']+)'/);
                if (idMatch) {
                    const row = allProposals.find((p) => p.ID === idMatch[1]);
                    return { Success: true, Results: row ? [row] : [], TotalRowCount: row ? 1 : 0 };
                }
                // Handle cursor-after filter
                const cursorMatch = filter.match(/\[__mj_CreatedAt\] > '([^']+)'/);
                const filtered = cursorMatch
                    ? pending.filter((p) => (p.__mj_CreatedAt as Date).toISOString() > cursorMatch[1])
                    : pending;
                return {
                    Success: true,
                    Results: filtered.slice(0, params.MaxRows ?? filtered.length),
                    TotalRowCount: filtered.length,
                };
            }
            return { Success: true, Results: [], TotalRowCount: 0 };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: r5RunView,
            RunViews: vi.fn(async (list: CoreModule.RunViewParams[]) => Promise.all(list.map((p) => r5RunView(p)))),
        } as unknown as RunView);

        // Seed a prior rotation cursor at p1 so the run exercises rotated scanning + authoritative count
        SaveCanonReviewRotationCursor(r5Provider, [GRAPH_A], {
            CreatedAtIso: '2026-06-01T01:00:00.000Z',
            ID: p1.ID,
        });

        let realNowOffsetMs = 0;
        const origDateNow = Date.now;
        vi.spyOn(Date, 'now').mockImplementation(() => origDateNow() + realNowOffsetMs);
        let calls = 0;
        const timedReviewer: ICanonAIReviewerModel = {
            Review: vi.fn(async () => {
                calls++;
                // Advance 4 minutes within the 10-minute lease TTL so the active lease stays valid
                // (while proving below that an expired 12-minute lease is refused by Astra R6-H6).
                realNowOffsetMs += 4 * 60_000;
                return {
                    Decision: 'Approve',
                    Rationale: 'Reviewed cleanly',
                    Confidence: 0.9,
                    CaseFor: ['Strong evidence'],
                    CaseAgainst: [],
                    ActualModelID: MODEL_REVIEWER,
                    CostUSD: 0.06,
                };
            }),
        };

        const batchRes = await RunCanonProposalReviewBatch({
            GraphIDs: [GRAPH_A],
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            MaxCostUSD: 0.05, // Stops after 1 reviewed item ($0.06 >= $0.05), deferring p3!
            ReviewerModelID: MODEL_REVIEWER,
            ReviewerModel: timedReviewer,
            Now: new Date(virtualNowMs),
            ContextUser: USER,
            Provider: r5Provider,
        });

        expect(calls).toBe(1);
        expect(batchRes.ReviewedCount).toBe(1);
        expect(batchRes.StoppedAtCostCap).toBe(true);
        // Opus R5-M5: Claim marker on reviewed p2 MUST be cleared after stamping!
        expect(p2.AIReviewLastError).toBeNull();
        expect(p2.AIReviewState).toBe('Completed');
        // Opus R5-L3: Rotation cursor stopped at p2 (processed), NOT past budget-deferred p3!
        const nextCursor = ReadCanonReviewRotationCursor(r5Provider, [GRAPH_A]);
        expect(nextCursor?.ID).toBe(p2.ID);
        // Astra R5-M3: Authoritative full-scope pending count includes BOTH unreviewed p1 (before cursor) AND p3 (after cursor) = 2!
        expect(batchRes.PendingRemainingCount).toBe(2);

        // 3. Astra R5-H11: Expiry-stage throw AFTER paid review still preserves accrued TotalCostUSD on the thrown error!
        vi.spyOn(BatchHelpersModule, 'ExecuteCanonProvisionalExpiryStage').mockRejectedValueOnce(
            new Error('Simulated expiry sweep outage'),
        );
        SaveCanonReviewRotationCursor(r5Provider, [GRAPH_A], null);
        let caughtErr: unknown = null;
        try {
            await RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                RunAIReview: true,
                RunProvisionalExpiry: true,
                AutoPromote: false,
                MaxProposals: 1,
                ReviewerModelID: MODEL_REVIEWER,
                ReviewerModel: timedReviewer,
                Now: new Date(virtualNowMs + realNowOffsetMs),
                ContextUser: USER,
                Provider: r5Provider,
            });
        } catch (err: unknown) {
            caughtErr = err;
        }
        expect(caughtErr).toBeInstanceOf(Error);
        expect((caughtErr as { CostUSD?: number }).CostUSD).toBeCloseTo(0.06, 6);
    });

    it('Round 6 hardening (Astra H6/M5/M6/M7, Opus M6): rejects cleared/expired claims, isolates claim acquisition errors, preserves cost on subsequent page failure, and counts retryable failures', async () => {
        // 1. Astra R6-H6 + Opus R7-M2: Stale worker after claim release (null), plain error, or foreign
        //    worker token is rejected; own matching token STILL persisted in 'Retrying' under the atomic
        //    row lock is accepted so a slow >10-minute review is not discarded and infinitely re-billed!
        expect(() =>
            AssertProposalReviewClaimTokenMatches('p-fence', 'Pending', null, 'expired-worker', Date.now()),
        ).toThrow(/missing or released/i);
        expect(() =>
            AssertProposalReviewClaimTokenMatches(
                'p-fence',
                'Retrying',
                'Some plain error message',
                'expired-worker',
                Date.now(),
            ),
        ).toThrow(/missing or released/i);
        expect(() =>
            AssertProposalReviewClaimTokenMatches(
                'p-fence',
                'Retrying',
                '__claim:2099-01-01T00:00:00.000Z:other-worker',
                'expired-worker',
                Date.now(),
            ),
        ).toThrow(/another worker holds/i);
        expect(() =>
            AssertProposalReviewClaimTokenMatches(
                'p-fence',
                'Retrying',
                '__claim:2020-01-01T00:00:00.000Z:slow-worker',
                'slow-worker',
                Date.now(),
            ),
        ).not.toThrow();

        // 2. Opus R6-M6: One proposal failing claim acquisition is isolated as a SkippedItem and does NOT abort the batch!
        const pBad = makeProposal({ ID: '66660000-0000-4000-8000-000000000001' });
        const pGood = makeProposal({ ID: '66660000-0000-4000-8000-000000000002' });
        const r6Props = [pBad, pGood];
        const r6Provider = {
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            SupportsEntityTransactions: true,
            PlatformKey: 'sqlserver',
            QuoteIdentifier: (name: string) => `[${name}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
            ExecuteSQL: vi.fn(async (_sql: string, params?: unknown[]) => {
                const targetId = String(params?.[0] ?? '');
                const match = r6Props.find((x) => x.ID === targetId);
                return match
                    ? [{ ID: match.ID, Status: match.Status, AIReviewedAt: match.AIReviewedAt, AIReviewAttemptCount: match.AIReviewAttemptCount, AIReviewState: match.AIReviewState, AIReviewLastError: match.AIReviewLastError }]
                    : [];
            }),
            GetEntityObject: vi.fn(async () => {
                const fresh = makeProposal({ ID: 'p-fresh-r6' });
                fresh.InnerLoad = vi.fn(async (ck: CoreModule.CompositeKey) => {
                    const targetId = String(ck.KeyValuePairs[0]?.Value ?? '');
                    if (targetId === pBad.ID) {
                        throw new Error('Redacted contradiction proposal cannot be claimed by non-exempt steward');
                    }
                    const match = r6Props.find((x) => x.ID === targetId);
                    if (!match) return false;
                    Object.assign(fresh, {
                        ID: match.ID,
                        Status: match.Status,
                        AIReviewState: match.AIReviewState,
                        AIReviewLastError: match.AIReviewLastError,
                        AIReviewAttemptCount: match.AIReviewAttemptCount,
                        AIReviewedAt: match.AIReviewedAt,
                        AIReviewerDecision: match.AIReviewerDecision,
                    });
                    return true;
                });
                fresh.Save = vi.fn(async () => {
                    const match = r6Props.find((x) => x.ID === fresh.ID);
                    if (match) {
                        match.AIReviewState = fresh.AIReviewState;
                        match.AIReviewLastError = fresh.AIReviewLastError;
                        match.AIReviewAttemptCount = fresh.AIReviewAttemptCount;
                        match.AIReviewedAt = fresh.AIReviewedAt;
                        match.AIReviewerDecision = fresh.AIReviewerDecision;
                    }
                    return true;
                });
                return fresh;
            }),
        } as unknown as IMetadataProvider;
        const r6RunView = vi.fn(async (params: CoreModule.RunViewParams) => {
            if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                const f = params.ExtraFilter ?? '';
                if (f.includes('PrimaryScopeEntityID] IS NULL') || f.includes("AIReviewState] = 'Failed'")) {
                    return { Success: true, Results: [], TotalRowCount: 0 };
                }
                const idMatch = f.match(/\[ID\] = '([^']+)'/);
                if (idMatch) {
                    const row = r6Props.find((x) => x.ID === idMatch[1]);
                    return { Success: true, Results: row ? [row] : [], TotalRowCount: row ? 1 : 0 };
                }
                return { Success: true, Results: [pBad, pGood], TotalRowCount: 2 };
            }
            return { Success: true, Results: [], TotalRowCount: 0 };
        });
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: r6RunView,
            RunViews: vi.fn(async (list: CoreModule.RunViewParams[]) => Promise.all(list.map((p) => r6RunView(p)))),
        } as unknown as RunView);
        try {
            const isolatedRes = await RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                RunAIReview: true,
                RunProvisionalExpiry: false,
                AutoPromote: false,
                ReviewerModelID: MODEL_REVIEWER,
                ReviewerModel: {
                    Review: vi.fn(async () => ({
                        Decision: 'Approve' as const,
                        Rationale: 'Good proposal reviewed cleanly',
                        Confidence: 0.92,
                        CaseFor: ['Valid evidence'],
                        CaseAgainst: [],
                        ActualModelID: MODEL_REVIEWER,
                        CostUSD: 0.02,
                    })),
                },
                Now: new Date(Date.UTC(2026, 5, 1, 2, 0, 0)),
                ContextUser: USER,
                Provider: r6Provider,
            });
            expect(isolatedRes.ReviewedCount).toBe(1);
            expect(isolatedRes.SkippedItems.some((s) => s.ProposalID === pBad.ID)).toBe(true);
            expect(pGood.AIReviewState).toBe('Completed');
            expect(pGood.AIReviewLastError).toBeNull();
        } finally {
            rvSpy.mockRestore();
        }
    });

    it('Round 8 hardening (Astra M6 & M7): failed attempt save retains durable prior count & backlog recount, and aborted stamp save preserves reviewer cost', async () => {
        // 1. Astra R8-M6: Save failure at priorAttempt=2 (max=3) reports AttemptCount=2, CapReached=false,
        //    FailedReviewCount=0, and triggers authoritative PendingRemainingCount recount (>=1).
        const pFlaky = makeProposal({
            ID: '77770000-0000-4000-8000-000000000001',
            AIReviewAttemptCount: 2,
            AIReviewState: 'Pending',
        });
        let saveCallNum = 0;
        const m6Provider = {
            Entities: [{ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }],
            EntityByName: (name: string) =>
                name === 'MJ: Graphs'
                    ? { ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs' }
                    : name === PROPOSAL_LEDGER_ENTITY
                      ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                      : undefined,
            SupportsEntityTransactions: true,
            PlatformKey: 'sqlserver',
            QuoteIdentifier: (name: string) => `[${name}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
            ExecuteSQL: vi.fn(async () => [
                {
                    ID: pFlaky.ID,
                    Status: pFlaky.Status,
                    AIReviewedAt: pFlaky.AIReviewedAt,
                    AIReviewAttemptCount: pFlaky.AIReviewAttemptCount,
                    AIReviewState: pFlaky.AIReviewState,
                    AIReviewLastError: pFlaky.AIReviewLastError,
                },
            ]),
            GetEntityObject: vi.fn(async () => {
                const fresh = makeProposal({ ID: pFlaky.ID });
                fresh.InnerLoad = vi.fn(async () => {
                    Object.assign(fresh, {
                        ID: pFlaky.ID,
                        Status: pFlaky.Status,
                        AIReviewState: pFlaky.AIReviewState,
                        AIReviewLastError: pFlaky.AIReviewLastError,
                        AIReviewAttemptCount: pFlaky.AIReviewAttemptCount,
                        AIReviewedAt: pFlaky.AIReviewedAt,
                    });
                    return true;
                });
                fresh.Save = vi.fn(async () => {
                    saveCallNum++;
                    if (saveCallNum === 2) {
                        // Fail ONLY the attempt-increment save (save #1 is claim acquisition, save #3 is claim release)!
                        fresh.LatestResult = { CompleteMessage: 'Simulated transient SQL deadlock on attempt save' } as unknown as typeof fresh.LatestResult;
                        return false;
                    }
                    pFlaky.AIReviewState = fresh.AIReviewState;
                    pFlaky.AIReviewLastError = fresh.AIReviewLastError;
                    pFlaky.AIReviewAttemptCount = fresh.AIReviewAttemptCount;
                    return true;
                });
                return fresh;
            }),
        } as unknown as IMetadataProvider;
        const m6RunView = vi.fn(async (params: CoreModule.RunViewParams) => {
            if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                const f = params.ExtraFilter ?? '';
                if (f.includes('PrimaryScopeEntityID] IS NULL') || f.includes("AIReviewState] = 'Failed'")) {
                    return { Success: true, Results: [], TotalRowCount: 0 };
                }
                return { Success: true, Results: [pFlaky], TotalRowCount: 1 };
            }
            return { Success: true, Results: [], TotalRowCount: 0 };
        });
        const m6RvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: m6RunView,
            RunViews: vi.fn(async (list: CoreModule.RunViewParams[]) => Promise.all(list.map((p) => m6RunView(p)))),
        } as unknown as RunView);
        try {
            const m6Res = await RunCanonProposalReviewBatch({
                GraphIDs: [GRAPH_A],
                RunAIReview: true,
                RunProvisionalExpiry: false,
                AutoPromote: false,
                ReviewerModelID: MODEL_REVIEWER,
                ReviewerModel: {
                    Review: vi.fn(async () => {
                        throw new Error('Upstream LLM 503');
                    }),
                },
                Now: new Date(Date.UTC(2026, 5, 1, 3, 0, 0)),
                ContextUser: USER,
                Provider: m6Provider,
            });
            expect(pFlaky.AIReviewAttemptCount).toBe(2);
            expect(pFlaky.AIReviewState).toBe('Pending');
            expect(m6Res.Items[0]?.AttemptCount).toBe(2);
            expect(m6Res.Items[0]?.AttemptCapReached).toBe(false);
            expect(m6Res.FailedReviewCount).toBe(0);
            expect(m6Res.PendingRemainingCount).toBe(1);
        } finally {
            m6RvSpy.mockRestore();
        }

        // 2. Astra R8-M7: Cancellation occurring during a failed stamp Save() converts into a cost-bearing
        //    CanonGovernanceError('CANCELLED') preserving BOTH known (0.06) and unknown (null) cost!
        const m7RvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
            RunViews: vi.fn(async (list: unknown[]) => list.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
        } as unknown as RunView);
        try {
            for (const costCase of [
                { cost: 0.06, expectedAccrued: 0.06, expectedUnknown: false },
                { cost: null, expectedAccrued: undefined, expectedUnknown: true },
            ]) {
                const ac = new AbortController();
                const pStamp = makeProposal({ ID: `77770000-0000-4000-8000-00000000009${costCase.cost ? '1' : '2'}` });
                pStamp.InnerLoad = vi.fn(async () => true);
                pStamp.Save = vi.fn(async () => {
                    ac.abort();
                    pStamp.LatestResult = { CompleteMessage: 'DB write aborted by cancellation' } as unknown as typeof pStamp.LatestResult;
                    return false;
                });
                let caught: unknown;
                try {
                    await ReviewerModule.ReviewCanonProposalWithAI({
                        Proposal: pStamp,
                        GraphID: GRAPH_A,
                        ReviewerModelID: MODEL_REVIEWER,
                        TargetSummary: 'ICF test proposal',
                        EvidenceLinks: [],
                        Dependents: [],
                        ForceHideRecommendation: false,
                        ReviewerModel: {
                            Review: vi.fn(async () => ({
                                Decision: 'Approve' as const,
                                Rationale: 'Looks solid',
                                Confidence: 0.9,
                                CaseFor: ['Verified'],
                                CaseAgainst: [],
                                ActualModelID: MODEL_REVIEWER,
                                CostUSD: costCase.cost,
                            })),
                        },
                        AbortSignal: ac.signal,
                        ContextUser: USER,
                        Provider: {
                            EntityByName: (name: string) =>
                                name === PROPOSAL_LEDGER_ENTITY
                                    ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                                    : undefined,
                            SupportsEntityTransactions: true,
                            PlatformKey: 'sqlserver',
                            QuoteIdentifier: (name: string) => `[${name}]`,
                            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
                            BeginEntityTransaction: async () => ({
                                IsNested: false,
                                Commit: async () => undefined,
                                Rollback: async () => undefined,
                            }),
                            ExecuteSQL: vi.fn(async () => [
                                {
                                    ID: pStamp.ID,
                                    Status: pStamp.Status,
                                    AIReviewedAt: pStamp.AIReviewedAt,
                                    AIReviewAttemptCount: pStamp.AIReviewAttemptCount,
                                    AIReviewState: pStamp.AIReviewState,
                                    AIReviewLastError: pStamp.AIReviewLastError,
                                },
                            ]),
                            GetEntityObject: vi.fn(async () => pStamp),
                        } as unknown as IMetadataProvider,
                    });
                } catch (err: unknown) {
                    caught = err;
                }
                expect(caught).toBeInstanceOf(Error);
                const govErr = caught as { Code?: string; AccruedCostUSD?: number; HasUnknownCost?: boolean };
                expect(govErr.Code).toBe('CANCELLED');
                expect(govErr.AccruedCostUSD).toBe(costCase.expectedAccrued);
                expect(Boolean(govErr.HasUnknownCost)).toBe(costCase.expectedUnknown);
            }
        } finally {
            m7RvSpy.mockRestore();
        }
    });

    it('Astra R9-M5 & M6: administrative reset refuses active review leases on SQL & non-SQL paths, and concurrently settled proposals do not inflate failure/cap metrics', async () => {
        // 1. Astra R9-M5: ResetFailedCanonProposalReview rejects active unexpired lease on BOTH SQL & non-SQL paths
        const futureIso = new Date(Date.now() + 5 * 60_000).toISOString();
        const activeClaimMarker = `__claim:${futureIso}:live-worker-token`;
        const leasedProposal = makeProposal({
            ID: '99990000-0000-4000-8000-000000000005',
            Status: 'Awaiting Approval',
            AIReviewedAt: null,
            AIReviewState: 'Retrying',
            AIReviewAttemptCount: 1,
            AIReviewLastError: activeClaimMarker,
        });
        leasedProposal.InnerLoad = vi.fn(async () => true);
        leasedProposal.Save = vi.fn(async () => true);

        const ownerUser = { ...USER, Type: 'Owner' } as unknown as UserInfo;
        const nonSqlProvider = {
            InstanceConnectionString: 'mem://reset-lease-nonsql',
            EntityByName: () => undefined,
            GetEntityObject: vi.fn(async () => leasedProposal),
        } as unknown as IMetadataProvider;
        await expect(
            ResetFailedCanonProposalReview(leasedProposal.ID, ownerUser, nonSqlProvider),
        ).rejects.toThrow(/active review lease/i);
        expect(leasedProposal.Save).not.toHaveBeenCalled();

        const sqlProvider = {
            InstanceConnectionString: 'mssql://reset-lease-sql',
            SupportsEntityTransactions: true,
            PlatformKey: 'sqlserver',
            EntityTransactionDepth: 0,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
            QuoteIdentifier: (c: string) => `[${c}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            EntityByName: (name: string) =>
                name === PROPOSAL_LEDGER_ENTITY
                    ? { ID: 'ent-prop', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentLearningCycleProposal' }
                    : undefined,
            GetEntityObject: vi.fn(async () => leasedProposal),
            ExecuteSQL: vi.fn(async () => [
                {
                    ID: leasedProposal.ID,
                    Status: 'Awaiting Approval',
                    AIReviewedAt: null,
                    AIReviewState: 'Retrying',
                    AIReviewAttemptCount: 1,
                    AIReviewLastError: activeClaimMarker,
                },
            ]),
        } as unknown as IMetadataProvider;
        await expect(
            ResetFailedCanonProposalReview(leasedProposal.ID, ownerUser, sqlProvider),
        ).rejects.toThrow(/active review lease/i);
        expect(leasedProposal.Save).not.toHaveBeenCalled();

        // 2. Astra R9-M6: Concurrently settled proposal returns durable count with ConcurrentlySettled=true & CapReached=false
        const { RecordFailedCanonReviewAttemptOnProposal } = await import('../canon/CanonProposalReviewBatchHelpers');
        const settledProp = makeProposal({
            ID: '99990000-0000-4000-8000-000000000006',
            Status: 'Rejected',
            AIReviewedAt: null,
            AIReviewState: 'Retrying',
            AIReviewAttemptCount: 2,
        });
        settledProp.InnerLoad = vi.fn(async () => true);
        settledProp.Save = vi.fn(async () => true);
        const settledProvider = {
            InstanceConnectionString: 'mem://concurrent-settled-m6',
            EntityByName: () => undefined,
            GetEntityObject: vi.fn(async () => settledProp),
        } as unknown as IMetadataProvider;
        const m6Result = await RecordFailedCanonReviewAttemptOnProposal({
            ProposalID: settledProp.ID,
            FallbackPriorAttempts: 2,
            MaxAttempts: 3,
            ErrorMessage: 'Transient reviewer error after concurrent rejection',
            BlindFailureMessage: 'Blind error',
            ContextUser: USER,
            Provider: settledProvider,
        });
        expect(m6Result).toEqual({
            AttemptCount: 2,
            CapReached: false,
            ConcurrentlySettled: true,
        });
        expect(settledProp.Save).not.toHaveBeenCalled();
    });
});
