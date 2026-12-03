import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ProviderBase,
    UserInfo,
    type CompositeKey,
    type EntityInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GraphEngine,
    type MJAIAgentRequestEntity,
    type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
    BatchSettleReviewRequests,
    BuildCanonFleetView,
    CategorizeOverruleReason,
    CheckDocumentSoleSourceApprovedConcepts,
    GetImpactLevelSortRank,
    GroupSimilarReviewRequests,
    OrderReviewQueueByImpact,
    type CanonReviewQueueItem,
} from '../canon/CanonReviewRequestClusterer';

const GRAPH_READABLE_A = 'A1000000-0000-4000-8000-000000000001';
const GRAPH_READABLE_B = 'A1000000-0000-4000-8000-000000000002';
const GRAPH_SECRET = 'A1000000-0000-4000-8000-000000000003';
const ENTITY_GRAPHS_ID = 'E1000000-0000-4000-8000-000000000001';
const ENTITY_CONCEPTS_ID = 'E1000000-0000-4000-8000-000000000002';
const ENTITY_DOC_ID = 'E1000000-0000-4000-8000-000000000003';
const STEWARD_USER_ID = 'U1000000-0000-4000-8000-000000000001';
const DOC_SOLE_ID = 'D1000000-0000-4000-8000-000000000001';
const DOC_OTHER_ID = 'D1000000-0000-4000-8000-000000000002';
const CONCEPT_SOLE_ID = 'C1000000-0000-4000-8000-000000000001';
const CONCEPT_MULTI_ID = 'C1000000-0000-4000-8000-000000000002';
const CONCEPT_PROPOSED_ID = 'C1000000-0000-4000-8000-000000000003';

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(-4)}`,
        Email: `user-${id.slice(-4)}@example.com`,
        Type: 'User',
        UserRoles: [],
    });
}

function makeUuid(prefix: string, index: number): string {
    return `${prefix}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

interface MockRequestRow {
    ID: string;
    Status: MJAIAgentRequestEntity['Status'];
}

interface SavedRequestCapture {
    ID: string;
    Status: MJAIAgentRequestEntity['Status'];
    ResponseByUserID: string | null;
    ResponseData: string | null;
}

class MockCanonMetadataProvider extends ProviderBase {
    public readonly GetEntityObjectSpy = vi.fn<(entityName: string) => Promise<MJAIAgentRequestEntity>>();
    private readonly entitiesByName = new Map<string, EntityInfo>();

    constructor(
        private readonly runViewHandler: (params: RunViewParams) => RunViewResult,
        private readonly requestStore?: Map<string, MockRequestRow>,
        private readonly savedCaptures?: SavedRequestCapture[],
    ) {
        super();
        this.entitiesByName.set('MJ: Graphs', { ID: ENTITY_GRAPHS_ID, Name: 'MJ: Graphs' } as EntityInfo);
        this.entitiesByName.set('MJ: Graph Concepts', { ID: ENTITY_CONCEPTS_ID, Name: 'MJ: Graph Concepts' } as EntityInfo);
        this.entitiesByName.set('MJ: Content Items', { ID: ENTITY_DOC_ID, Name: 'MJ: Content Items' } as EntityInfo);
    }

    public override EntityByName(entityName: string): EntityInfo {
        return this.entitiesByName.get(entityName)!;
    }

    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        return this.runViewHandler(params) as RunViewResult<T>;
    }

    public override async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return paramsList.map((p) => this.runViewHandler(p) as RunViewResult<T>);
    }

    public override async GetEntityObject<T>(entityName: string): Promise<T> {
        if (!this.requestStore || !this.savedCaptures) {
            await this.GetEntityObjectSpy(entityName);
            throw new Error(`Unexpected GetEntityObject('${entityName}')`);
        }
        const store = this.requestStore;
        const captures = this.savedCaptures;
        const stub = {
            ID: '',
            Status: 'Requested' as MJAIAgentRequestEntity['Status'],
            ResponseByUserID: null as string | null,
            RespondedAt: null as Date | null,
            ResponseSource: null as MJAIAgentRequestEntity['ResponseSource'],
            Response: null as string | null,
            ResponseData: null as string | null,
            LatestResult: { CompleteMessage: '' },
            InnerLoad: async (key: CompositeKey): Promise<boolean> => {
                const id = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
                const row = store.get(id);
                if (!row) return false;
                stub.ID = row.ID;
                stub.Status = row.Status;
                return true;
            },
            Save: async (): Promise<boolean> => {
                store.set(stub.ID.toLowerCase(), { ID: stub.ID, Status: stub.Status });
                captures.push({
                    ID: stub.ID,
                    Status: stub.Status,
                    ResponseByUserID: stub.ResponseByUserID,
                    ResponseData: stub.ResponseData,
                });
                return true;
            },
        } as MJAIAgentRequestEntity;
        await this.GetEntityObjectSpy(entityName);
        return stub as T;
    }

    // Unused abstract ProviderBase methods
    protected override async GetMetadataInternal(): Promise<never> { throw new Error('Not used in test'); }
    public override async ExecuteGQL(): Promise<never> { throw new Error('Not used in test'); }
    protected override get AllowRefresh(): boolean { return false; }
    public override get InstanceConnectionString(): string { return 'mock://canon-test'; }
    public override async Save(): Promise<never> { throw new Error('Not used in test'); }
    public override async Delete(): Promise<never> { throw new Error('Not used in test'); }
    public override async Load(): Promise<never> { throw new Error('Not used in test'); }
    public override async RunReport(): Promise<never> { throw new Error('Not used in test'); }
    public override async RunQuery(): Promise<never> { throw new Error('Not used in test'); }
    public override async RunQueries(): Promise<never> { throw new Error('Not used in test'); }
    public override async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public override async SetRecordFavoriteStatus(): Promise<void> { return; }
    public override async GetRecordDependencies(): Promise<never[]> { return []; }
    public override async GetRecordDuplicates(): Promise<never> { throw new Error('Not used in test'); }
    public override async MergeRecords(): Promise<never> { throw new Error('Not used in test'); }
    public override async GetEntityRecordName(): Promise<string> { return ''; }
    public override async GetEntityRecordNames(): Promise<never[]> { return []; }
    public override async CreateTransactionGroup(): Promise<never> { throw new Error('Not used in test'); }
}

function makeOkResult<T>(rows: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: rows,
        UserViewRunID: '',
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 1,
        ErrorMessage: '',
    };
}

describe('CanonReviewRequestClusterer (Wave 5 Slice 5.4: D67, D41, D43)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    describe('OrderReviewQueueByImpact', () => {
        it('orders Critical -> High -> Medium -> Low -> null, then oldest first, then lowest confidence', () => {
            const items: CanonReviewQueueItem[] = [
                { RequestID: makeUuid('10000000', 1), ProposalID: makeUuid('20000000', 1), GraphID: GRAPH_READABLE_A, Title: 'Low newer', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.9, RequestedAt: '2026-12-02T10:00:00Z' },
                { RequestID: makeUuid('10000000', 2), ProposalID: makeUuid('20000000', 2), GraphID: GRAPH_READABLE_A, Title: 'Critical policy', ProposalType: 'Create Canon Concept', ImpactLevel: 'Critical', ConfidenceScore: 0.85, RequestedAt: '2026-12-02T11:00:00Z' },
                { RequestID: makeUuid('10000000', 3), ProposalID: makeUuid('20000000', 3), GraphID: GRAPH_READABLE_A, Title: 'High older low confidence', ProposalType: 'Resolve Graph Contradiction', ImpactLevel: 'High', ConfidenceScore: 0.52, RequestedAt: '2026-12-01T08:00:00Z' },
                { RequestID: makeUuid('10000000', 4), ProposalID: makeUuid('20000000', 4), GraphID: GRAPH_READABLE_A, Title: 'High same time higher confidence', ProposalType: 'Resolve Graph Contradiction', ImpactLevel: 'High', ConfidenceScore: 0.91, RequestedAt: '2026-12-01T08:00:00Z' },
                { RequestID: makeUuid('10000000', 5), ProposalID: makeUuid('20000000', 5), GraphID: GRAPH_READABLE_A, Title: 'Null impact', ProposalType: 'Create Note', ImpactLevel: null, ConfidenceScore: 0.7, RequestedAt: '2026-12-01T01:00:00Z' },
                { RequestID: makeUuid('10000000', 6), ProposalID: makeUuid('20000000', 6), GraphID: GRAPH_READABLE_A, Title: 'Medium item', ProposalType: 'Create Graph Edge', ImpactLevel: 'Medium', ConfidenceScore: 0.8, RequestedAt: '2026-12-02T09:00:00Z' },
            ];

            const ordered = OrderReviewQueueByImpact(items);
            expect(ordered.map((i) => i.Title)).toEqual([
                'Critical policy',
                'High older low confidence',
                'High same time higher confidence',
                'Medium item',
                'Low newer',
                'Null impact',
            ]);
            expect(GetImpactLevelSortRank('Critical')).toBe(0);
            expect(GetImpactLevelSortRank('Low')).toBe(3);
            expect(GetImpactLevelSortRank(null)).toBe(4);
        });
    });

    describe('D67 ClusteringEngine grouping + single-row batch settlement of 20 low-impact requests', () => {
        it('clusters 20 similar low-impact requests via ClusteringEngine and clears all 20 recording EACH singly', async () => {
            const requests: CanonReviewQueueItem[] = [];
            for (let i = 1; i <= 20; i++) {
                const delta = (i % 5) * 0.004;
                requests.push({
                    RequestID: makeUuid('30000000', i),
                    ProposalID: makeUuid('40000000', i),
                    GraphID: GRAPH_READABLE_A,
                    GraphName: 'Core Canon',
                    Title: `Add Term synonym #${i}`,
                    ProposalType: 'Add Synonym',
                    ConceptTypeName: 'Term',
                    ImpactLevel: 'Low',
                    ConfidenceScore: 0.88 + delta,
                    RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
                    AIReviewerDecision: 'Approve',
                    Vector: [0.95 + delta, 0.25 - delta, 0.1, 0.05],
                });
            }
            const criticalItem: CanonReviewQueueItem = {
                RequestID: makeUuid('30000000', 99),
                ProposalID: makeUuid('40000000', 99),
                GraphID: GRAPH_READABLE_A,
                GraphName: 'Core Canon',
                Title: 'Revise Bylaws Grace Period Policy',
                ProposalType: 'Revise Concept',
                ConceptTypeName: 'Policy',
                ImpactLevel: 'Critical',
                ConfidenceScore: 0.61,
                RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, 0)).toISOString(),
                AIReviewerDecision: 'Needs Revision',
                Vector: [-0.1, 0.05, 0.98, 0.95],
            };

            const grouping = await GroupSimilarReviewRequests([...requests, criticalItem], {
                Algorithm: 'dbscan',
                Epsilon: 0.2,
                MinPoints: 2,
                DistanceMetric: 'cosine',
            });

            expect(grouping.IsSuggestionOnly).toBe(true);
            expect(grouping.Groups).toHaveLength(1);
            expect(grouping.Groups[0].BatchEligible).toBe(true);
            expect(grouping.Groups[0].Items).toHaveLength(20);
            expect(grouping.UngroupedItems.map((u) => u.RequestID)).toEqual([criticalItem.RequestID]);

            const savedRecords: SavedRequestCapture[] = [];
            const mockStore = new Map<string, MockRequestRow>();
            for (const req of grouping.Groups[0].Items) {
                mockStore.set(req.RequestID.toLowerCase(), { ID: req.RequestID, Status: 'Requested' });
            }

            const provider = new MockCanonMetadataProvider(() => makeOkResult([]), mockStore, savedRecords);
            const batchResult = await BatchSettleReviewRequests(
                grouping.Groups[0].Items.map((i) => i.RequestID),
                'Approved',
                makeUser(STEWARD_USER_ID),
                provider as IMetadataProvider,
            );

            expect(batchResult.TotalRequested).toBe(20);
            expect(batchResult.SucceededCount).toBe(20);
            expect(batchResult.FailedCount).toBe(0);
            expect(batchResult.Results).toHaveLength(20);
            expect(provider.GetEntityObjectSpy).toHaveBeenCalledTimes(20);
            expect(provider.GetEntityObjectSpy).toHaveBeenCalledWith(AGENT_REQUESTS_ENTITY);
            expect(savedRecords).toHaveLength(20);
            expect(savedRecords.every((r) => r.Status === 'Approved')).toBe(true);
            expect(savedRecords.every((r) => UUIDsEqual(r.ResponseByUserID, STEWARD_USER_ID))).toBe(true);
        });

        it('clusters deterministically using feature vectors when precomputed embeddings are omitted', async () => {
            const items: CanonReviewQueueItem[] = [1, 2, 3].map((idx) => ({
                RequestID: makeUuid('31000000', idx),
                ProposalID: makeUuid('41000000', idx),
                GraphID: GRAPH_READABLE_A,
                Title: `Synonym ${idx}`,
                ProposalType: 'Add Synonym',
                ConceptTypeName: 'Term',
                ImpactLevel: 'Low',
                ConfidenceScore: 0.9,
                RequestedAt: `2026-12-01T00:0${idx}:00Z`,
                AIReviewerDecision: 'Approve',
            }));

            const result = await GroupSimilarReviewRequests(items);
            expect(result.IsSuggestionOnly).toBe(true);
            expect(result.Groups).toHaveLength(1);
            expect(result.Groups[0].Items).toHaveLength(3);
            expect(result.Groups[0].BatchEligible).toBe(true);
        });
    });

    describe('D41 BuildCanonFleetView (readable graphs only, counts-only, zero unreadable proposal text)', () => {
        it('returns counts across readable graphs, excludes unreadable graphs completely, and flags >=50 / >95% read-only suggestion', async () => {
            const viewer = makeUser(STEWARD_USER_ID);
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, graphId) =>
                UUIDsEqual(graphId, GRAPH_READABLE_A) || UUIDsEqual(graphId, GRAPH_READABLE_B),
            );
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(async (_u, graphId) =>
                UUIDsEqual(graphId, GRAPH_READABLE_A),
            );

            const proposalsForA = Array.from({ length: 52 }, (_, idx) => ({
                ID: makeUuid('50000000', idx + 1),
                PrimaryScopeRecordID: GRAPH_READABLE_A,
                ProposalType: 'Add Synonym' as const,
                Status: idx < 50 ? ('Applied' as const) : ('Rejected' as const),
                AIReviewerDecision: 'Approve' as const,
                HumanOverruleReason: idx < 50 ? null : 'Insufficient evidence from source chunk',
                Title: 'TOP SECRET PROPOSAL TITLE',
                Claim: 'TOP SECRET CLAIM BODY',
            }));

            const proposalsForB = [
                { ID: makeUuid('51000000', 1), PrimaryScopeRecordID: GRAPH_READABLE_B, ProposalType: 'Create Canon Concept' as const, Status: 'Approved' as const, AIReviewerDecision: 'Approve' as const, HumanOverruleReason: null },
                { ID: makeUuid('51000000', 2), PrimaryScopeRecordID: GRAPH_READABLE_B, ProposalType: 'Create Canon Concept' as const, Status: 'Rejected' as const, AIReviewerDecision: 'Approve' as const, HumanOverruleReason: 'Conflicts with Board policy authority tier' },
            ];

            const secretProposal = {
                ID: makeUuid('59000000', 1),
                PrimaryScopeRecordID: GRAPH_SECRET,
                ProposalType: 'Create Canon Concept' as const,
                Status: 'Rejected' as const,
                AIReviewerDecision: 'Approve' as const,
                HumanOverruleReason: 'SECRET_MERGER_CODE_NAME_LEAK',
                Title: 'SECRET_MERGER_CODE_NAME_LEAK',
                Claim: 'SECRET_MERGER_CODE_NAME_LEAK',
            };

            const decisionClassRows: Array<{
                ID: string;
                GraphID: string;
                DecisionClass: string;
                Mode: MJGraphDecisionClassEntity['Mode'];
                LastChangedByUserID: string | null;
                LastChangedByUser: string | null;
                LastChangedAt: Date | null;
            }> = [
                { ID: makeUuid('60000000', 1), GraphID: GRAPH_READABLE_A, DecisionClass: 'Add Synonym', Mode: 'Review', LastChangedByUserID: STEWARD_USER_ID, LastChangedByUser: 'Steward', LastChangedAt: new Date('2026-11-30T12:00:00Z') },
                { ID: makeUuid('60000000', 2), GraphID: GRAPH_SECRET, DecisionClass: 'Create Canon Concept', Mode: 'Auto', LastChangedByUserID: null, LastChangedByUser: null, LastChangedAt: null },
            ];

            const provider = new MockCanonMetadataProvider((params) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return makeOkResult([
                        { ID: GRAPH_READABLE_A, Name: 'Core Canon', GraphType: 'Canon', Status: 'Active' },
                        { ID: GRAPH_READABLE_B, Name: 'Ops Graph', GraphType: 'Domain', Status: 'Active' },
                        { ID: GRAPH_SECRET, Name: 'Board M&A Secret', GraphType: 'Canon', Status: 'Active' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    return makeOkResult(decisionClassRows);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    expect(params.Fields).not.toContain('Title');
                    expect(params.Fields).not.toContain('Claim');
                    expect(params.Fields).not.toContain('Rationale');
                    expect(params.Fields).not.toContain('ReviewBrief');
                    expect(params.Fields).not.toContain('ProposedPayload');
                    return makeOkResult([...proposalsForA, ...proposalsForB, secretProposal]);
                }
                return makeOkResult([]);
            });

            const fleet = await BuildCanonFleetView(viewer, provider as IMetadataProvider);

            expect(fleet.Graphs.map((g) => g.GraphID)).toEqual([GRAPH_READABLE_A, GRAPH_READABLE_B]);
            expect(fleet.Rows.some((r) => UUIDsEqual(r.GraphID, GRAPH_SECRET))).toBe(false);

            const serialized = JSON.stringify(fleet);
            expect(serialized).not.toContain('SECRET_MERGER_CODE_NAME_LEAK');
            expect(serialized).not.toContain('Board M&A Secret');
            expect(serialized).not.toContain('TOP SECRET PROPOSAL TITLE');
            expect(serialized).not.toContain('TOP SECRET CLAIM BODY');

            const rowA = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, GRAPH_READABLE_A) && r.DecisionClass === 'Add Synonym');
            expect(rowA?.Mode).toBe('Review');
            expect(rowA?.DecisionCount).toBe(52);
            expect(rowA?.AgreedWithAICount).toBe(50);
            expect(rowA?.OverruledAICount).toBe(2);
            expect(rowA?.AgreementRate).toBeCloseTo(50 / 52, 5);
            expect(rowA?.AutonomySuggestion).toBe(true);
            expect(rowA?.OverruleReasonCounts).toEqual([{ Category: 'Insufficient Evidence', Count: 2 }]);

            const rowB = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, GRAPH_READABLE_B) && r.DecisionClass === 'Create Canon Concept');
            expect(rowB?.DecisionClassID).toBeNull();
            expect(rowB?.Mode).toBe('Review');
            expect(rowB?.DecisionCount).toBe(2);
            expect(rowB?.AutonomySuggestion).toBe(false);
            expect(rowB?.OverruleReasonCounts).toEqual([{ Category: 'Authority / Policy Conflict', Count: 1 }]);

            expect(provider.GetEntityObjectSpy).not.toHaveBeenCalled();
            expect(CategorizeOverruleReason('Withdrawn by proposer')).toBe('Withdrawn');
        });
    });

    describe('D43 CheckDocumentSoleSourceApprovedConcepts (sole-source vs multi-source)', () => {
        it('flags Approved concepts with this document as sole SourcedFrom source and skips multi-source or non-Approved concepts', async () => {
            const provider = new MockCanonMetadataProvider((params) => {
                if (params.EntityName === 'MJ: Graph Edges') {
                    const filter = params.ExtraFilter ?? '';
                    const baseEdges = [
                        { ID: makeUuid('70000000', 1), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_SOLE_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE_ID, Status: 'Approved' },
                        { ID: makeUuid('70000000', 2), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_MULTI_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE_ID, Status: 'Approved' },
                        { ID: makeUuid('70000000', 3), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_PROPOSED_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE_ID, Status: 'Proposed' },
                    ];
                    if (filter.includes('TargetRecordID')) {
                        return makeOkResult(baseEdges);
                    }
                    return makeOkResult([
                        ...baseEdges,
                        { ID: makeUuid('70000000', 4), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_MULTI_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_OTHER_ID, Status: 'Approved' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return makeOkResult([
                        { ID: CONCEPT_SOLE_ID, Name: 'Renewal Grace Period', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Approved', ApprovalMode: 'Policy' },
                        { ID: CONCEPT_MULTI_ID, Name: 'Active Member Definition', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Approved', ApprovalMode: 'Person' },
                        { ID: CONCEPT_PROPOSED_ID, Name: 'Draft Concept', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Proposed', ApprovalMode: null },
                    ]);
                }
                return makeOkResult([]);
            });

            const warning = await CheckDocumentSoleSourceApprovedConcepts(
                DOC_SOLE_ID,
                'MJ: Content Items',
                makeUser(STEWARD_USER_ID),
                provider as IMetadataProvider,
            );

            expect(warning.HasWarnings).toBe(true);
            expect(warning.AffectedConcepts).toHaveLength(1);
            expect(warning.AffectedConcepts[0].ConceptID).toBe(CONCEPT_SOLE_ID);
            expect(warning.AffectedConcepts[0].ConceptName).toBe('Renewal Grace Period');
            expect(warning.AffectedConcepts[0].GraphName).toBe('Association Canon');
            expect(warning.AffectedConcepts[0].ApprovalMode).toBe('Policy');
            expect(warning.AffectedConcepts[0].WarningMessage).toContain('no other SourcedFrom source');
            expect(warning.AffectedConcepts[0].WarningMessage).toContain('hidden from non-approvers');
            expect(warning.SummaryMessage).toContain('1 approved concept');
        });
    });
});
