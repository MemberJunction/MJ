import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCdr = vi.hoisted(() => ({
    markForCheck: vi.fn(),
    detectChanges: vi.fn(),
    checkNoChanges: vi.fn(),
    detach: vi.fn(),
    reattach: vi.fn(),
}));
const mockConfirmDelete = vi.hoisted(() => vi.fn(async () => true));

vi.mock('@angular/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@angular/core')>();
    return {
        ...actual,
        inject: (token: { name?: string }) => {
            if (token?.name === 'ChangeDetectorRef') return mockCdr;
            if (token?.name === 'MJConfirmService') return { ConfirmDelete: mockConfirmDelete };
            return {};
        },
    };
});

vi.mock('@memberjunction/ng-notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ng-notifications')>();
    return {
        ...actual,
        MJNotificationService: {
            Instance: {
                CreateSimpleNotification: vi.fn(),
            },
        },
    };
});

import {
    InMemoryLocalStorageProvider,
    PotentialDuplicateResponse,
    ProviderBase,
    ProviderType,
    RecordMergeResult,
    UserInfo,
    WellKnownUserSource,
    type CompositeKey,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityInfo,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type RecordDependency,
    type RunQueryResult,
    type RunViewParams,
    type RunViewResult,
    type ScoredCandidate,
    type TransactionGroupBase,
} from '@memberjunction/core';
import { GraphQLActionClient } from '@memberjunction/graphql-dataprovider';
import {
    AGENT_REQUESTS_ENTITY,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    type MJAIAgentRequestEntity,
    type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import {
    FormatAIReviewStatusLabel,
    IsDecisionOverrulingAI,
    ParseCanonReviewBrief,
    SortReviewQueueByImpact,
    type CanonReviewQueueViewItem,
} from '../canon-review-queue.helpers';
import { CanonReviewQueueComponent } from '../canon-review-queue.component';
import { CanonFleetViewComponent } from '../canon-fleet-view.component';
import { CanonDeleteWarningComponent } from '../canon-delete-warning.component';
import { SemanticGraphExplorerComponent } from '../semantic-graph-explorer.component';
import { ClassifySourcesTabComponent } from '../../../../../AI/components/autotagging/tabs/sources-tab.component';
import type { SourceCard } from '../../../../../AI/components/autotagging/shared/classify.types';

const GRAPH_A = 'A1000000-0000-4000-8000-000000000001';
const ENTITY_GRAPHS = 'E1000000-0000-4000-8000-000000000001';
const ENTITY_CONCEPTS = 'E1000000-0000-4000-8000-000000000002';
const ENTITY_DOCS = 'E1000000-0000-4000-8000-000000000003';
const USER_STEWARD = 'U1000000-0000-4000-8000-000000000001';
const DOC_SOLE = 'D1000000-0000-4000-8000-000000000001';
const CONCEPT_SOLE = 'C1000000-0000-4000-8000-000000000001';

function makeUuid(prefix: string, n: number): string {
    return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: 'Steward User',
        Email: 'steward@example.com',
        Type: 'User',
        UserRoles: [],
    });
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

interface SavedEntityRecord {
    EntityName: string;
    ID: string;
    Status?: string;
    Mode?: string;
    ResponseData?: string | null;
    Deleted?: boolean;
}

class MockDashboardProvider extends ProviderBase {
    public readonly SavedRecords: SavedEntityRecord[] = [];
    public readonly GetEntityObjectCalls: string[] = [];
    private readonly user: UserInfo;
    private readonly entityMap = new Map<string, EntityInfo>();

    constructor(
        user: UserInfo,
        private readonly runViewHandler: (params: RunViewParams) => RunViewResult,
    ) {
        super();
        this.user = user;
        this.entityMap.set('MJ: Graphs', { ID: ENTITY_GRAPHS, Name: 'MJ: Graphs' } as EntityInfo);
        this.entityMap.set('MJ: Graph Concepts', { ID: ENTITY_CONCEPTS, Name: 'MJ: Graph Concepts' } as EntityInfo);
        this.entityMap.set('MJ: Content Items', { ID: ENTITY_DOCS, Name: 'MJ: Content Items' } as EntityInfo);
    }

    public override get ProviderType(): ProviderType { return ProviderType.Network; }
    public override get DatabaseConnection(): Record<string, never> { return {}; }
    public override get InstanceConnectionString(): string { return 'mock://canon-review-queue-test'; }
    public override get LocalStorageProvider(): ILocalStorageProvider { return new InMemoryLocalStorageProvider(); }
    protected override get Metadata(): IMetadataProvider { return this; }
    public override get CurrentUser(): UserInfo { return this.user; }
    protected override async GetCurrentUser(): Promise<UserInfo> { return this.user; }
    protected override get AllowRefresh(): boolean { return false; }
    public override EntityByName(name: string): EntityInfo { return this.entityMap.get(name)!; }
    protected override async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected override async InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { return []; }
    public override async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public override async SetRecordFavoriteStatus(): Promise<void> { return undefined; }
    protected override async InternalRunView<T>(params: RunViewParams): Promise<RunViewResult<T>> { return this.runViewHandler(params) as RunViewResult<T>; }
    protected override async InternalRunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> { return paramsList.map((p) => this.runViewHandler(p) as RunViewResult<T>); }
    protected override async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', QueryID: '', QueryName: '' }; }
    protected override async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected override async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { return []; }
    protected override async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { throw new Error('Not used'); }
    public override async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
    public override async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return new PotentialDuplicateResponse(); }
    public override async MergeRecords(): Promise<RecordMergeResult> { return new RecordMergeResult(); }
    public override async GetDatasetByName(datasetName: string): Promise<DatasetResultType> { return { DatasetID: '', DatasetName: datasetName, Success: true, Status: 'Success', LatestUpdateDate: new Date(), Results: [] }; }
    public override async GetDatasetStatusByName(datasetName: string): Promise<DatasetStatusResultType> { return { DatasetID: '', DatasetName: datasetName, Success: true, Status: 'Ready', LatestUpdateDate: new Date(), EntityUpdateDates: [] }; }
    public override async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('Not used'); }
    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> { return this.runViewHandler(params) as RunViewResult<T>; }
    public override async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> { return paramsList.map((p) => this.runViewHandler(p) as RunViewResult<T>); }

    public override async GetEntityObject<T>(entityName: string): Promise<T> {
        this.GetEntityObjectCalls.push(entityName);
        if (entityName === AGENT_REQUESTS_ENTITY) {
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
                    stub.ID = String(key.KeyValuePairs[0]?.Value ?? '');
                    return stub.ID.length > 0;
                },
                Save: async (): Promise<boolean> => {
                    this.SavedRecords.push({
                        EntityName: entityName,
                        ID: stub.ID,
                        Status: stub.Status,
                        ResponseData: stub.ResponseData,
                    });
                    return true;
                },
            } as MJAIAgentRequestEntity;
            return stub as T;
        }

        const genericStub = {
            ID: '',
            GraphID: '',
            DecisionClass: '',
            Mode: 'Review' as MJGraphDecisionClassEntity['Mode'],
            LatestResult: { CompleteMessage: '' },
            NewRecord: (): boolean => {
                genericStub.ID = makeUuid('99000000', this.SavedRecords.length + 1);
                return true;
            },
            InnerLoad: async (key: CompositeKey): Promise<boolean> => {
                genericStub.ID = String(key.KeyValuePairs[0]?.Value ?? '');
                return true;
            },
            Save: async (): Promise<boolean> => {
                this.SavedRecords.push({
                    EntityName: entityName,
                    ID: genericStub.ID,
                    Mode: genericStub.Mode,
                });
                return true;
            },
            Delete: async (): Promise<boolean> => {
                this.SavedRecords.push({
                    EntityName: entityName,
                    ID: genericStub.ID,
                    Deleted: true,
                });
                return true;
            },
        } as unknown as MJGraphDecisionClassEntity;
        return genericStub as T;
    }

    public AsMetadataProvider(): IMetadataProvider {
        return this;
    }
}

describe('Wave 5 Slice 5.4: Stewards Review Queue, D41 Fleet View & D43 Delete Warning', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        mockConfirmDelete.mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser('00000000-0000-4000-8000-000000000000'));
    });

    describe('Pure Review Queue Presentation Helpers', () => {
        it('parses ReviewBrief JSON, hides Recommendation on D41 blind samples, and sorts queue by impact', () => {
            const blindBriefJson = JSON.stringify({
                WhatIsProposed: { Title: 'Grace Period', Claim: '60 calendar days', TargetSummary: 'Core Canon' },
                EvidenceLinks: [{ SourceEntityName: 'MJ: Content Item Chunks', SourceRecordID: 'chunk-1', Label: 'Bylaws §4.2', AuthorityTier: 'Bylaws', Excerpt: '60 days' }],
                ExcerptsWithheld: true,
                ExcerptsWithheldReason: '1 evidence excerpt withheld due to source graph scope.',
                Dependents: [{ Kind: 'Metric', ID: 'm-1', Name: 'NRR', Relationship: 'DependsOn' }],
                CaseFor: ['Explicitly stated in Bylaws'],
                CaseAgainst: ['Desk manual says 90 days'],
                IsRecommendationHidden: true,
                Recommendation: { Decision: 'Approve', Rationale: 'Secret AI rationale', Confidence: 0.92 },
                DisplayedRecommendation: null,
            });

            const parsed = ParseCanonReviewBrief(blindBriefJson, {
                Claim: '60 calendar days',
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'Secret AI rationale',
                AIReviewerConfidence: 0.92,
            });

            expect(parsed.IsRecommendationHidden).toBe(true);
            expect(parsed.DisplayedRecommendation).toBeNull();
            expect(parsed.EvidenceLinks).toHaveLength(1);
            expect(parsed.ExcerptsWithheld).toBe(true);
            expect(IsDecisionOverrulingAI(parsed, 'Rejected')).toBe(false);

            const needsRevBrief = ParseCanonReviewBrief(null, {
                Claim: 'Ambiguous scope',
                AIReviewerDecision: 'Needs Revision',
                AIReviewerRationale: 'Clarify international scope',
            });
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Approved')).toBe(true);
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Rejected')).toBe(false);

            expect(FormatAIReviewStatusLabel('Failed', 3)).toContain('Failed (3 attempts)');
            expect(FormatAIReviewStatusLabel('Retrying', 2)).toContain('Retrying (attempt 2)');
            expect(FormatAIReviewStatusLabel('Pending', 0)).toBe('AI Review Pending');
            expect(FormatAIReviewStatusLabel('Completed', 1)).toBeNull();

            const items: CanonReviewQueueViewItem[] = [
                {
                    RequestID: makeUuid('11000000', 1),
                    ProposalID: makeUuid('22000000', 1),
                    GraphID: GRAPH_A,
                    GraphName: 'Core Canon',
                    Title: 'Low',
                    Claim: 'c',
                    ProposalType: 'Add Synonym',
                    ConceptTypeName: 'Term',
                    ImpactLevel: 'Low',
                    ConfidenceScore: 0.9,
                    PromotionRoute: 'Human',
                    IsProvisional: false,
                    ReviewByDate: null,
                    RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, 1)),
                    AIReviewerDecision: 'Approve',
                    AIReviewerRationale: null,
                    AIReviewerConfidence: 0.9,
                    Brief: parsed,
                },
                {
                    RequestID: makeUuid('11000000', 2),
                    ProposalID: makeUuid('22000000', 2),
                    GraphID: GRAPH_A,
                    GraphName: 'Core Canon',
                    Title: 'Critical',
                    Claim: 'c',
                    ProposalType: 'Revise Concept',
                    ConceptTypeName: 'Policy',
                    ImpactLevel: 'Critical',
                    ConfidenceScore: 0.9,
                    PromotionRoute: 'Human',
                    IsProvisional: false,
                    ReviewByDate: null,
                    RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, 2)),
                    AIReviewerDecision: 'Approve',
                    AIReviewerRationale: null,
                    AIReviewerConfidence: 0.9,
                    Brief: parsed,
                },
            ];
            expect(SortReviewQueueByImpact(items).map((i) => i.ImpactLevel)).toEqual(['Critical', 'Low']);
        });
    });

    describe('CanonReviewQueueComponent (server D67 grouping & batch settlement, Finding 617 full error display)', () => {
        it('uses server grouping & batch settlement and shows ALL batch failure messages without slicing to 2', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const reqRows = [
                { ID: makeUuid('10000001', 1), Status: 'Requested', Request: 'Low 1', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 25, RequestedAt: new Date('2026-12-01T00:01:00Z'), ResponseSchema: null },
                { ID: makeUuid('10000001', 2), Status: 'Requested', Request: 'Low 2', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 25, RequestedAt: new Date('2026-12-01T00:02:00Z'), ResponseSchema: null },
                { ID: makeUuid('10000001', 3), Status: 'Requested', Request: 'Low 3', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 25, RequestedAt: new Date('2026-12-01T00:03:00Z'), ResponseSchema: null },
                { ID: makeUuid('10000001', 4), Status: 'Requested', Request: 'Critical 1', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 90, RequestedAt: new Date('2026-12-01T00:04:00Z'), ResponseSchema: null },
            ];
            const propRows = [
                { ID: makeUuid('20000001', 1), ApprovalRequestID: reqRows[0].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Low Synonym 1', Claim: 'Alias A', Rationale: 'Match', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.9, PromotionRoute: 'Human', ReviewByDate: null, ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Good', AIReviewerConfidence: 0.9, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
                { ID: makeUuid('20000001', 2), ApprovalRequestID: reqRows[1].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Low Synonym 2', Claim: 'Alias B', Rationale: 'Match', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.91, PromotionRoute: 'Human', ReviewByDate: null, ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Good', AIReviewerConfidence: 0.91, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
                { ID: makeUuid('20000001', 3), ApprovalRequestID: reqRows[2].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Low Synonym 3', Claim: 'Alias C', Rationale: 'Match', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.92, PromotionRoute: 'Human', ReviewByDate: null, ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Good', AIReviewerConfidence: 0.92, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
                { ID: makeUuid('20000001', 4), ApprovalRequestID: reqRows[3].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Critical Policy', Claim: 'Policy change', Rationale: 'Update', ProposalType: 'Revise Concept', ImpactLevel: 'Critical', ConfidenceScore: 0.65, PromotionRoute: 'Provisional', ReviewByDate: new Date('2026-12-31T00:00:00Z'), ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Looks valid', AIReviewerConfidence: 0.88, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
            ];

            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === AGENT_REQUESTS_ENTITY) return makeOkResult(reqRows);
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') return makeOkResult(propRows);
                return makeOkResult([]);
            });

            const comp = new CanonReviewQueueComponent();
            comp.Provider = provider.AsMetadataProvider();
            comp.ReviewQueueGroupsHandler = async () => ({
                Success: true,
                IsSuggestionOnly: true,
                Groups: [
                    {
                        GroupID: 'canon-review-group-0',
                        ClusterIndex: 0,
                        Label: 'Add Synonym · Term (3 requests)',
                        Color: 'var(--mj-brand-primary)',
                        ProposalTypeSummary: 'Add Synonym',
                        HighestImpactLevel: 'Low',
                        BatchEligible: true,
                        Items: [reqRows[0], reqRows[1], reqRows[2]].map((r, i) => ({
                            RequestID: r.ID,
                            ProposalID: propRows[i].ID,
                            GraphID: GRAPH_A,
                            Title: propRows[i].Title,
                            ProposalType: 'Add Synonym',
                            ConceptTypeName: 'Term',
                            ImpactLevel: 'Low',
                            ConfidenceScore: propRows[i].ConfidenceScore,
                        })),
                    },
                ],
            });
            await comp.ngOnInit();

            expect(comp.VisibleItems[0].Title).toBe('Critical Policy');
            expect(comp.BatchGroups).toHaveLength(1);
            expect(comp.BatchGroups[0].Items).toHaveLength(3);

            // Finding 617: all 3 failure messages are surfaced (never sliced to 2)
            comp.BatchSettleHandler = async ({ RequestIDs }) => ({
                Success: false,
                TotalRequested: RequestIDs.length,
                SucceededCount: 0,
                FailedCount: 3,
                Results: [
                    { RequestID: RequestIDs[0], Succeeded: false, ErrorMessage: 'Failure One', RecordedStatus: null },
                    { RequestID: RequestIDs[1], Succeeded: false, ErrorMessage: 'Failure Two', RecordedStatus: null },
                    { RequestID: RequestIDs[2], Succeeded: false, ErrorMessage: 'Failure Three', RecordedStatus: null },
                ],
            });
            await comp.BatchSettleGroup(comp.BatchGroups[0], 'Approved');
            expect(comp.LoadError).toContain('Failure One');
            expect(comp.LoadError).toContain('Failure Two');
            expect(comp.LoadError).toContain('Failure Three');

            // Successful server batch settlement removes settled items from queue
            comp.BatchSettleHandler = async ({ RequestIDs }) => ({
                Success: true,
                TotalRequested: RequestIDs.length,
                SucceededCount: RequestIDs.length,
                FailedCount: 0,
                Results: RequestIDs.map((id) => ({ RequestID: id, Succeeded: true, ErrorMessage: null, RecordedStatus: 'Approved' })),
            });
            await comp.BatchSettleGroup(comp.BatchGroups[0], 'Approved');
            expect(comp.LoadError).toBeNull();
            expect(comp.VisibleItems.map((i) => i.Title)).toEqual(['Critical Policy']);
        });

        it('Findings 782, 785, 842 & 870: invokes real GraphQLActionClient reset path gated by CanApprove and sends extensionReason separately', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const ratReqId = makeUuid('10000002', 1);
            const ratPropId = makeUuid('20000002', 1);
            const actionId = makeUuid('30000002', 1);
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Actions') return makeOkResult([{ ID: actionId }]);
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult([{ ID: ratReqId, Status: 'Requested', Request: 'Ratify', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 60, RequestedAt: new Date('2026-12-01T00:00:00Z'), ResponseSchema: null }]);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return makeOkResult([{
                        ID: ratPropId,
                        ApprovalRequestID: ratReqId,
                        PrimaryScopeRecordID: GRAPH_A,
                        Title: 'Ratify Provisional Term',
                        Claim: 'Expired provisional term',
                        Rationale: 'Window elapsed',
                        ProposalType: 'Ratify Provisional Item',
                        ImpactLevel: 'Medium',
                        ConfidenceScore: 0.7,
                        PromotionRoute: 'Provisional',
                        ReviewByDate: new Date('2026-11-30T00:00:00Z'),
                        ReviewBrief: null,
                        AIReviewerDecision: null,
                        AIReviewerRationale: null,
                        AIReviewerConfidence: null,
                        AIReviewerModelID: null,
                        AIReviewState: 'Failed',
                        AIReviewAttemptCount: 3,
                        AIReviewLastError: 'Reviewer model timeout',
                        Status: 'Awaiting Approval',
                    }]);
                }
                return makeOkResult([]);
            });

            const comp = new CanonReviewQueueComponent();
            comp.Provider = provider.AsMetadataProvider();
            comp.GraphNameByID = new Map([[GRAPH_A, 'Core Canon']]);
            const runActionSpy = vi
                .spyOn(GraphQLActionClient.prototype, 'RunAction')
                .mockResolvedValueOnce({ Success: false, Message: 'Reset denied', ResultCode: 'FAILED', Params: [], RunParams: { Action: undefined as never, ContextUser: undefined as never, Filters: [], Params: [] } })
                .mockResolvedValueOnce({ Success: true, Message: 'Reset OK', ResultCode: 'SUCCESS', Params: [], RunParams: { Action: undefined as never, ContextUser: undefined as never, Filters: [], Params: [] } });
            const resetEmitted: Array<{ ProposalID: string; GraphName: string }> = [];
            comp.ResetAIReviewRequested.subscribe((ev) => resetEmitted.push(ev));
            await comp.ngOnInit();

            const item = comp.VisibleItems[0];
            await comp.ResetFailedAIReview(item);
            expect(resetEmitted).toHaveLength(0);
            expect(comp.LoadError).toContain('Reset denied');

            await comp.ResetFailedAIReview(item);
            expect(runActionSpy).toHaveBeenCalledTimes(2);
            expect(resetEmitted).toEqual([{ ProposalID: ratPropId, GraphName: 'Core Canon' }]);

            comp.ExtensionReasonInput = 'Waiting for legal sign-off in Q1';
            await comp.SettleSingleItem(item, 'Provisional');
            expect(provider.SavedRecords).toHaveLength(1);
            const parsedPayload = JSON.parse(provider.SavedRecords[0].ResponseData ?? '{}') as Record<string, string>;
            expect(parsedPayload['extensionReason']).toBe('Waiting for legal sign-off in Q1');
        });
    });

    describe('CanonFleetViewComponent (server-delegated D41 Fleet View)', () => {
        it('loads server Fleet View payload, enforces Approve permission for explicit mode switching, and surfaces server errors', async () => {
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), () => makeOkResult([]));
            const fleet = new CanonFleetViewComponent();
            fleet.Provider = provider.AsMetadataProvider();
            fleet.LoadFleetViewHandler = async () => ({
                Success: true,
                FleetView: {
                    ViewerUserID: USER_STEWARD,
                    GeneratedAt: '2026-12-03T00:00:00Z',
                    HistoryLimitPerGraph: 250,
                    HistoryTruncated: true,
                    TruncatedGraphNames: ['Core Canon'],
                    Graphs: [
                        {
                            GraphID: GRAPH_A,
                            GraphName: 'Core Canon',
                            GraphType: 'Canon',
                            IsCanon: true,
                            CanApprove: true,
                            HistoryTruncated: true,
                            TotalDecisions: 52,
                            Classes: [
                                {
                                    GraphID: GRAPH_A,
                                    GraphName: 'Core Canon',
                                    DecisionClassID: makeUuid('60000001', 1),
                                    DecisionClass: 'Create Canon Concept:Term',
                                    Mode: 'Review',
                                    LastChangedByUserID: USER_STEWARD,
                                    LastChangedByUser: 'Steward',
                                    LastChangedAt: '2026-12-01T00:00:00Z',
                                    DecisionCount: 52,
                                    BlindDecisionCount: 52,
                                    AgreedWithAICount: 50,
                                    OverruledAICount: 2,
                                    AgreementRate: 50 / 52,
                                    OverallAgreedWithAICount: 50,
                                    OverallOverruledAICount: 2,
                                    OverallAgreementRate: 50 / 52,
                                    OverruleReasonCounts: [{ Category: 'Insufficient Evidence', Count: 2 }],
                                    AutonomySuggestion: true,
                                    AutonomySuggestionNote: '96.2% agreement over 52 decisions',
                                },
                            ],
                        },
                    ],
                    Rows: [],
                },
            });
            await fleet.ngOnInit();

            expect(fleet.GraphGroups).toHaveLength(1);
            expect(fleet.HistoryTruncated).toBe(true);
            expect(fleet.HistoryLimitPerGraph).toBe(250);
            expect(fleet.AllRows[0].DecisionClass).toBe('Create Canon Concept:Term');
            expect(fleet.AllRows[0].AutonomySuggestion).toBe(true);

            // Approver explicitly switches mode -> direct human save on MJ: Graph Decision Classes
            await fleet.OnModeChanged(fleet.AllRows[0], 'Auto With Audit');
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].EntityName).toBe('MJ: Graph Decision Classes');
            expect(provider.SavedRecords[0].Mode).toBe('Auto With Audit');

            // Non-approver is blocked
            await fleet.OnModeChanged({ ...fleet.AllRows[0], CanApprove: false }, 'Auto');
            expect(fleet.LoadError).toContain('requires Approve permission');
            expect(provider.SavedRecords).toHaveLength(1);

            // Server failure surfaces cleanly
            fleet.LoadFleetViewHandler = async () => ({ Success: false, ErrorMessage: 'server fleet offline', FleetView: null });
            await fleet.LoadFleetView();
            expect(fleet.LoadError).toContain('server fleet offline');
        });
    });

    describe('D43 Pre-Delete Warning (CanonDeleteWarningComponent + ClassifySourcesTabComponent) & SemanticGraphExplorerComponent', () => {
        it('delegates CanonDeleteWarningComponent check to server and wires interactive pre-delete warning into ClassifySourcesTabComponent without blocking', async () => {
            const warningComp = new CanonDeleteWarningComponent();
            warningComp.CheckSoleSourceHandler = async () => ({
                Success: true,
                HasWarnings: true,
                SummaryMessage: '1 approved concept',
                AffectedConcepts: [
                    {
                        ConceptID: CONCEPT_SOLE,
                        ConceptName: 'Renewal Grace Period',
                        GraphID: GRAPH_A,
                        GraphName: 'Core Canon',
                        ApprovalMode: 'Person',
                        WarningMessage: 'Sole source warning',
                    },
                ],
            });
            warningComp.DocumentEntityName = 'MJ: Content Items';
            warningComp.DocumentRecordID = DOC_SOLE;
            warningComp.Visible = true;
            await warningComp.ngOnInit();

            expect(warningComp.HasWarnings).toBe(true);
            expect(warningComp.AffectedConcepts[0].ConceptName).toBe('Renewal Grace Period');
            let proceeded = false;
            warningComp.ProceedWithDelete.subscribe(() => { proceeded = true; });
            warningComp.OnConfirmDelete();
            expect(proceeded).toBe(true);
            expect(warningComp.Visible).toBe(false);

            // Finding 599: ClassifySourcesTabComponent opens CanonDeleteWarning dialog on sole-source Content Source delete and allows proceeding
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), () => makeOkResult([]));
            const sourcesTab = new ClassifySourcesTabComponent();
            sourcesTab.Provider = provider.AsMetadataProvider();
            sourcesTab.CheckCanonSoleSourceHandler = async () => ({
                Success: true,
                HasWarnings: true,
                SummaryMessage: '1 approved concept',
                AffectedConcepts: [
                    {
                        ConceptID: CONCEPT_SOLE,
                        ConceptName: 'Renewal Grace Period',
                        GraphID: GRAPH_A,
                        GraphName: 'Core Canon',
                        ApprovalMode: 'Person',
                        WarningMessage: 'Sole source warning',
                    },
                ],
            });
            const card = { ID: makeUuid('88000001', 1), Name: 'Bylaws Source' } as SourceCard;
            await sourcesTab.DeleteSource(card);

            expect(sourcesTab.ShowCanonDeleteWarning).toBe(true);
            expect(sourcesTab.PendingDeleteAffectedConcepts).toHaveLength(1);
            expect(provider.SavedRecords).toHaveLength(0);

            // User clicks "Delete Document Anyway" -> deletion proceeds without blocking!
            await sourcesTab.ConfirmCanonWarningDelete();
            expect(sourcesTab.ShowCanonDeleteWarning).toBe(false);
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].EntityName).toBe('MJ: Content Sources');
            expect(provider.SavedRecords[0].Deleted).toBe(true);
        });

        it('Finding 617: memoizes GraphNameByIDMap and switches SemanticGraphExplorerComponent tabs cleanly', () => {
            const explorer = new SemanticGraphExplorerComponent();
            explorer.GraphOptions = [
                {
                    ID: GRAPH_A,
                    Name: 'Core Canon',
                    Description: '',
                    GraphTypeName: 'Canon',
                    GraphTypeRank: 1,
                    IsCanon: true,
                    IconClass: 'fa-solid fa-star',
                    ConceptCount: 1,
                    ConflictCount: 0,
                },
            ];
            const firstMap = explorer.GraphNameByIDMap;
            const secondMap = explorer.GraphNameByIDMap;
            expect(firstMap).toBe(secondMap);
            expect(firstMap.get(GRAPH_A)).toBe('Core Canon');

            expect(explorer.ActiveTab).toBe('canvas');
            explorer.SetActiveTab('review-queue');
            expect(explorer.ActiveTab).toBe('review-queue');
            explorer.SetActiveTab('fleet-view');
            expect(explorer.ActiveTab).toBe('fleet-view');
        });
    });
});
