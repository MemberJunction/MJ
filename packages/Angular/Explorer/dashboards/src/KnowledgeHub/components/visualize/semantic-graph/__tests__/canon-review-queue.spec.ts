import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCdr = vi.hoisted(() => ({
    markForCheck: vi.fn(),
    detectChanges: vi.fn(),
    checkNoChanges: vi.fn(),
    detach: vi.fn(),
    reattach: vi.fn(),
}));

vi.mock('@angular/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@angular/core')>();
    return {
        ...actual,
        inject: (token: { name?: string }) => {
            if (token?.name === 'ChangeDetectorRef') return mockCdr;
            return {};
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
import { UUIDsEqual } from '@memberjunction/global';
import {
    BuildFleetRowsForReadableGraph,
    BuildSimilarRequestBatchGroups,
    CategorizeFleetOverruleReason,
    EvaluateSoleSourceApprovedConcepts,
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

const GRAPH_A = 'A1000000-0000-4000-8000-000000000001';
const GRAPH_SECRET = 'A1000000-0000-4000-8000-000000000002';
const ENTITY_GRAPHS = 'E1000000-0000-4000-8000-000000000001';
const ENTITY_CONCEPTS = 'E1000000-0000-4000-8000-000000000002';
const ENTITY_DOCS = 'E1000000-0000-4000-8000-000000000003';
const USER_STEWARD = 'U1000000-0000-4000-8000-000000000001';
const DOC_SOLE = 'D1000000-0000-4000-8000-000000000001';
const DOC_BACKUP = 'D1000000-0000-4000-8000-000000000002';
const CONCEPT_SOLE = 'C1000000-0000-4000-8000-000000000001';
const CONCEPT_MULTI = 'C1000000-0000-4000-8000-000000000002';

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
        this.entityMap.set('MJ: Applications', { ID: makeUuid('E2000000', 1), Name: 'MJ: Applications' } as EntityInfo);
        this.entityMap.set('MJ: Application Settings', { ID: makeUuid('E2000000', 2), Name: 'MJ: Application Settings' } as EntityInfo);
    }

    public override get ProviderType(): ProviderType {
        return ProviderType.Network;
    }

    public override get DatabaseConnection(): Record<string, never> {
        return {};
    }

    public override get InstanceConnectionString(): string {
        return 'mock://canon-review-queue-test';
    }

    public override get LocalStorageProvider(): ILocalStorageProvider {
        return new InMemoryLocalStorageProvider();
    }

    protected override get Metadata(): IMetadataProvider {
        return this;
    }

    public override get CurrentUser(): UserInfo {
        return this.user;
    }

    protected override async GetCurrentUser(): Promise<UserInfo> {
        return this.user;
    }

    protected override get AllowRefresh(): boolean {
        return false;
    }

    public override EntityByName(name: string): EntityInfo {
        return this.entityMap.get(name)!;
    }

    protected override async InternalGetEntityRecordName(): Promise<string> {
        return '';
    }

    protected override async InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        return [];
    }

    public override async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }

    public override async SetRecordFavoriteStatus(): Promise<void> {
        return undefined;
    }

    protected override async InternalRunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        return this.runViewHandler(params) as RunViewResult<T>;
    }

    protected override async InternalRunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return paramsList.map((p) => this.runViewHandler(p) as RunViewResult<T>);
    }

    protected override async InternalRunQuery(): Promise<RunQueryResult> {
        return {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
            QueryID: '',
            QueryName: '',
        };
    }

    protected override async InternalRunQueries(): Promise<RunQueryResult[]> {
        return [];
    }

    protected override async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        return [];
    }

    protected override async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
        throw new Error('ExecuteQueryFromSpec not implemented in MockDashboardProvider');
    }

    public override async GetRecordDependencies(): Promise<RecordDependency[]> {
        return [];
    }

    public override async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        return new PotentialDuplicateResponse();
    }

    public override async MergeRecords(): Promise<RecordMergeResult> {
        return new RecordMergeResult();
    }

    public override async GetDatasetByName(datasetName: string): Promise<DatasetResultType> {
        return {
            DatasetID: '',
            DatasetName: datasetName,
            Success: true,
            Status: 'Success',
            LatestUpdateDate: new Date(),
            Results: [],
        };
    }

    public override async GetDatasetStatusByName(datasetName: string): Promise<DatasetStatusResultType> {
        return {
            DatasetID: '',
            DatasetName: datasetName,
            Success: true,
            Status: 'Ready',
            LatestUpdateDate: new Date(),
            EntityUpdateDates: [],
        };
    }

    public override async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('TransactionGroup not implemented in MockDashboardProvider');
    }

    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        return this.runViewHandler(params) as RunViewResult<T>;
    }

    public override async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return paramsList.map((p) => this.runViewHandler(p) as RunViewResult<T>);
    }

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

        const dcStub = {
            ID: '',
            GraphID: '',
            DecisionClass: '',
            Mode: 'Review' as MJGraphDecisionClassEntity['Mode'],
            LatestResult: { CompleteMessage: '' },
            NewRecord: (): boolean => {
                dcStub.ID = makeUuid('99000000', this.SavedRecords.length + 1);
                return true;
            },
            InnerLoad: async (key: CompositeKey): Promise<boolean> => {
                dcStub.ID = String(key.KeyValuePairs[0]?.Value ?? '');
                return true;
            },
            Save: async (): Promise<boolean> => {
                this.SavedRecords.push({
                    EntityName: entityName,
                    ID: dcStub.ID,
                    Mode: dcStub.Mode,
                });
                return true;
            },
        } as MJGraphDecisionClassEntity;
        return dcStub as T;
    }

    public AsMetadataProvider(): IMetadataProvider {
        return this;
    }
}

describe('Wave 5 Slice 5.4: Stewards Review Queue, D41 Fleet View & D43 Delete Warning', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser('00000000-0000-4000-8000-000000000000'));
    });

    describe('Pure Review Queue, Fleet View & D43 Helpers', () => {
        it('parses ReviewBrief JSON and strictly hides Recommendation on D41 blind samples', () => {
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
            expect(parsed.ExcerptsWithheldReason).toBe('1 evidence excerpt withheld due to source graph scope.');
            expect(parsed.Dependents).toHaveLength(1);
            expect(IsDecisionOverrulingAI(parsed, 'Rejected')).toBe(false);

            // Finding 741: approving a visible 'Needs Revision' recommendation IS an overrule (matches server!)
            const needsRevBrief = ParseCanonReviewBrief(null, {
                Claim: 'Ambiguous scope',
                AIReviewerDecision: 'Needs Revision',
                AIReviewerRationale: 'Clarify international scope',
            });
            expect(needsRevBrief.ExcerptsWithheld).toBe(false);
            expect(needsRevBrief.ExcerptsWithheldReason).toBeNull();
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Approved')).toBe(true);
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Provisional')).toBe(true);
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Rejected')).toBe(false);

            // Finding 767: unparseable/corrupt ReviewBrief with visible AIReviewerDecision still exposes
            // DisplayedRecommendation so the UI prompts for HumanOverruleReason instead of failing at save time.
            const corruptBrief = ParseCanonReviewBrief('{corrupt json', {
                Claim: 'Corrupt brief fallback',
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'Fallback rationale',
            });
            expect(corruptBrief.IsRecommendationHidden).toBe(false);
            expect(corruptBrief.DisplayedRecommendation?.Decision).toBe('Approve');
            expect(IsDecisionOverrulingAI(corruptBrief, 'Rejected')).toBe(true);

            // Finding 758: FormatAIReviewStatusLabel renders dedicated retry/failed column states cleanly
            expect(FormatAIReviewStatusLabel('Failed', 3)).toContain('Failed (3 attempts)');
            expect(FormatAIReviewStatusLabel('Retrying', 2)).toContain('Retrying (attempt 2)');
            expect(FormatAIReviewStatusLabel('Pending', 0)).toBe('AI Review Pending');
            expect(FormatAIReviewStatusLabel('Completed', 1)).toBeNull();
        });

        it('sorts queue by impact and groups similar low-impact requests as batch-eligible suggestions (D67)', () => {
            const makeItem = (idx: number, impact: CanonReviewQueueViewItem['ImpactLevel']): CanonReviewQueueViewItem => ({
                RequestID: makeUuid('11000000', idx),
                ProposalID: makeUuid('22000000', idx),
                GraphID: GRAPH_A,
                GraphName: 'Core Canon',
                Title: `Proposal ${idx}`,
                Claim: `Claim ${idx}`,
                ProposalType: impact === 'Low' ? 'Add Synonym' : 'Revise Concept',
                ConceptTypeName: impact === 'Low' ? 'Term' : 'Policy',
                ImpactLevel: impact,
                ConfidenceScore: 0.9,
                PromotionRoute: 'Human',
                IsProvisional: false,
                ReviewByDate: null,
                RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, idx)),
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'Consistent with sources',
                AIReviewerConfidence: 0.9,
                Brief: ParseCanonReviewBrief(null, { Claim: `Claim ${idx}`, AIReviewerDecision: 'Approve' }),
            });

            const items = [makeItem(1, 'Low'), makeItem(2, 'Critical'), makeItem(3, 'Low'), makeItem(4, 'Low')];
            const ordered = SortReviewQueueByImpact(items);
            expect(ordered[0].ImpactLevel).toBe('Critical');

            const grouped = BuildSimilarRequestBatchGroups(items);
            expect(grouped.Groups).toHaveLength(1);
            expect(grouped.Groups[0].BatchEligible).toBe(true);
            expect(grouped.Groups[0].IsSuggestionOnly).toBe(true);
            expect(grouped.Groups[0].Items).toHaveLength(3);
            expect(grouped.Ungrouped).toHaveLength(1);
            expect(grouped.Ungrouped[0].ImpactLevel).toBe('Critical');
        });

        it('computes D41 counts-only Fleet View rows using unbiased blind-sample agreement (Finding 739) and D43 sole-source concept warnings', () => {
            // Visible-only proposals MUST NOT inflate AgreementRate or trigger AutonomySuggestion!
            const visibleReqIds = new Set(Array.from({ length: 51 }, (_, i) => makeUuid('76000000', i + 1)));
            const visibleOnly = Array.from({ length: 51 }, (_, i) => ({
                ProposalType: 'Add Synonym' as const,
                Status: i < 50 ? ('Applied' as const) : ('Rejected' as const),
                AIReviewerDecision: 'Approve' as const,
                PromotionRoute: 'Human' as const,
                ApprovalRequestID: makeUuid('76000000', i + 1),
                HumanOverruleReason: i < 50 ? null : 'Duplicate synonym already exists',
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
            }));
            const visibleRows = BuildFleetRowsForReadableGraph(
                { ID: GRAPH_A, Name: 'Core Canon', CanApprove: true },
                [],
                visibleOnly,
                { HumanSettledRequestIds: visibleReqIds },
            );
            expect(visibleRows[0].BlindDecisionCount).toBe(0);
            expect(visibleRows[0].AgreementRate).toBeNull();
            expect(visibleRows[0].OverallAgreementRate).toBeCloseTo(50 / 51, 5);
            expect(visibleRows[0].AutonomySuggestion).toBe(false);

            // Blind-sampled proposals drive unbiased AgreementRate and AutonomySuggestion;
            // Finding 753: auto-promoted rows (PromotionRoute='Approved by Policy', no human request) MUST be excluded!
            const blindReqIds = new Set(Array.from({ length: 51 }, (_, i) => makeUuid('77000000', i + 1)));
            const blindSettled = [
                ...Array.from({ length: 51 }, (_, i) => ({
                    ProposalType: 'Add Synonym' as const,
                    Status: i < 50 ? ('Applied' as const) : ('Rejected' as const),
                    AIReviewerDecision: 'Approve' as const,
                    PromotionRoute: 'Human' as const,
                    ApprovalRequestID: makeUuid('77000000', i + 1),
                    HumanOverruleReason: i < 50 ? null : 'Duplicate synonym already exists',
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                })),
                {
                    ProposalType: 'Add Synonym' as const,
                    Status: 'Applied' as const,
                    AIReviewerDecision: 'Approve' as const,
                    PromotionRoute: 'Approved by Policy' as const,
                    ApprovalRequestID: null,
                    HumanOverruleReason: null,
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                },
            ];
            const rows = BuildFleetRowsForReadableGraph(
                { ID: GRAPH_A, Name: 'Core Canon', CanApprove: true },
                [],
                blindSettled,
                { HumanSettledRequestIds: blindReqIds },
            );
            expect(rows).toHaveLength(1);
            expect(rows[0].Mode).toBe('Review');
            expect(rows[0].DecisionCount).toBe(51);
            expect(rows[0].BlindDecisionCount).toBe(51);
            expect(rows[0].AgreementRate).toBeCloseTo(50 / 51, 5);
            expect(rows[0].AutonomySuggestion).toBe(true);
            expect(rows[0].OverruleReasonCounts).toEqual([{ Category: 'Duplicate / Redundant', Count: 1 }]);
            expect(CategorizeFleetOverruleReason('Outdated rule')).toBe('Timing / Superseded');

            // Finding 753: ConceptType produces canonical FormatDecisionClassKey ("Create Canon Concept: Policy")
            const typedRows = BuildFleetRowsForReadableGraph(
                { ID: GRAPH_A, Name: 'Core Canon', CanApprove: true },
                [],
                [
                    {
                        ProposalType: 'Create Canon Concept',
                        ConceptTypeName: 'Policy',
                        Status: 'Applied',
                        AIReviewerDecision: 'Approve',
                        PromotionRoute: 'Human',
                        ApprovalRequestID: makeUuid('78000000', 1),
                        HumanOverruleReason: null,
                        ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                    },
                ],
                { HumanSettledRequestIds: new Set([makeUuid('78000000', 1)]) },
            );
            expect(typedRows[0].DecisionClass).toBe('Create Canon Concept:Policy');

            const warnings = EvaluateSoleSourceApprovedConcepts(
                'MJ: Content Items',
                ENTITY_DOCS,
                DOC_SOLE,
                [
                    { ID: CONCEPT_SOLE, Name: 'Sole Concept', GraphID: GRAPH_A, Graph: 'Core Canon', Status: 'Approved', ApprovalMode: 'Policy' },
                    { ID: CONCEPT_MULTI, Name: 'Multi Concept', GraphID: GRAPH_A, Graph: 'Core Canon', Status: 'Approved', ApprovalMode: 'Person' },
                ],
                [
                    { EdgeType: 'SourcedFrom', SourceRecordID: CONCEPT_SOLE, TargetEntityID: ENTITY_DOCS, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE, Status: 'Approved' },
                    { EdgeType: 'SourcedFrom', SourceRecordID: CONCEPT_MULTI, TargetEntityID: ENTITY_DOCS, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE, Status: 'Approved' },
                    { EdgeType: 'SourcedFrom', SourceRecordID: CONCEPT_MULTI, TargetEntityID: ENTITY_DOCS, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_BACKUP, Status: 'Approved' },
                ],
            );
            expect(warnings).toHaveLength(1);
            expect(warnings[0].ConceptID).toBe(CONCEPT_SOLE);
        });
    });

    describe('CanonReviewQueueComponent', () => {
        it('loads impact-ordered items, labels Provisional, enforces overrule reason, and batch-approves recording each row singly', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const reqRows = [
                { ID: makeUuid('10000001', 1), Status: 'Requested', Request: 'Low 1', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 25, RequestedAt: new Date('2026-12-01T00:01:00Z'), ResponseSchema: null },
                { ID: makeUuid('10000001', 2), Status: 'Requested', Request: 'Low 2', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 25, RequestedAt: new Date('2026-12-01T00:02:00Z'), ResponseSchema: null },
                { ID: makeUuid('10000001', 3), Status: 'Requested', Request: 'Critical 1', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 90, RequestedAt: new Date('2026-12-01T00:03:00Z'), ResponseSchema: null },
            ];
            const propRows = [
                { ID: makeUuid('20000001', 1), ApprovalRequestID: reqRows[0].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Low Synonym 1', Claim: 'Alias A', Rationale: 'Match', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.9, PromotionRoute: 'Human', ReviewByDate: null, ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Good', AIReviewerConfidence: 0.9, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
                { ID: makeUuid('20000001', 2), ApprovalRequestID: reqRows[1].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Low Synonym 2', Claim: 'Alias B', Rationale: 'Match', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.91, PromotionRoute: 'Human', ReviewByDate: null, ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Good', AIReviewerConfidence: 0.91, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
                { ID: makeUuid('20000001', 3), ApprovalRequestID: reqRows[2].ID, PrimaryScopeRecordID: GRAPH_A, Title: 'Critical Policy', Claim: 'Policy change', Rationale: 'Update', ProposalType: 'Revise Concept', ImpactLevel: 'Critical', ConfidenceScore: 0.65, PromotionRoute: 'Provisional', ReviewByDate: new Date('2026-12-31T00:00:00Z'), ReviewBrief: null, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Looks valid', AIReviewerConfidence: 0.88, AIReviewerModelID: 'm-rev', Status: 'Awaiting Approval' },
            ];

            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === AGENT_REQUESTS_ENTITY) return makeOkResult(reqRows);
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') return makeOkResult(propRows);
                return makeOkResult([]);
            });

            const comp = new CanonReviewQueueComponent();
            comp.Provider = provider.AsMetadataProvider();
            await comp.ngOnInit();

            // Ordered Critical first
            expect(comp.VisibleItems.map((i) => i.Title)).toEqual(['Critical Policy', 'Low Synonym 1', 'Low Synonym 2']);
            expect(comp.VisibleItems[0].IsProvisional).toBe(true);
            expect(comp.VisibleItems[0].ReviewByDate).toBeInstanceOf(Date);

            // Rejecting Critical Policy (overruling AI 'Approve') requires HumanOverruleReason
            await comp.SettleSingleItem(comp.VisibleItems[0], 'Rejected');
            expect(comp.LoadError).toContain('Human Overrule Reason');
            expect(provider.SavedRecords).toHaveLength(0);

            // Providing HumanOverruleReason persists single settlement with humanOverruleReason
            comp.HumanOverruleReasonInput = 'Conflicts with Bylaws authority tier';
            await comp.SettleSingleItem(comp.VisibleItems[0], 'Rejected');
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].Status).toBe('Rejected');
            expect(provider.SavedRecords[0].ResponseData).toContain('Conflicts with Bylaws authority tier');

            // Batch approve remaining 2 similar low-impact items -> saves EACH row singly
            expect(comp.BatchGroups).toHaveLength(1);
            expect(comp.BatchGroups[0].Items).toHaveLength(2);
            await comp.BatchSettleGroup(comp.BatchGroups[0], 'Approved');
            expect(provider.SavedRecords).toHaveLength(3);
            expect(provider.SavedRecords.slice(1).every((r) => r.Status === 'Approved')).toBe(true);
            expect(comp.VisibleItems).toHaveLength(0);
        });

        it('Findings 782, 785, 842 & 870: surfaces AIReviewState failure label, invokes real GraphQLActionClient reset path gated by CanApprove, and requires/sends extensionReason separately', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const ratReqId = makeUuid('10000002', 1);
            const ratPropId = makeUuid('20000002', 1);
            const actionId = makeUuid('30000002', 1);
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Actions') {
                    return makeOkResult([{ ID: actionId }]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult([
                        { ID: ratReqId, Status: 'Requested', Request: 'Ratify', RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Priority: 60, RequestedAt: new Date('2026-12-01T00:00:00Z'), ResponseSchema: null },
                    ]);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return makeOkResult([
                        {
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
                        },
                    ]);
                }
                return makeOkResult([]);
            });

            const comp = new CanonReviewQueueComponent();
            comp.Provider = provider.AsMetadataProvider();
            comp.GraphNameByID = new Map([[GRAPH_A, 'Core Canon']]);
            // Finding 870: exercise the REAL ResetFailedAIReview path (NO ResetAIReviewHandler override!)
            const runActionSpy = vi
                .spyOn(GraphQLActionClient.prototype, 'RunAction')
                .mockResolvedValueOnce({
                    Success: false,
                    Message: 'Reset denied',
                    ResultCode: 'FAILED',
                    Params: [],
                    RunParams: { Action: undefined as never, ContextUser: undefined as never, Filters: [], Params: [] },
                })
                .mockResolvedValueOnce({
                    Success: true,
                    Message: 'Reset OK',
                    ResultCode: 'SUCCESS',
                    Params: [],
                    RunParams: { Action: undefined as never, ContextUser: undefined as never, Filters: [], Params: [] },
                });
            const resetEmitted: Array<{ ProposalID: string; GraphName: string }> = [];
            comp.ResetAIReviewRequested.subscribe((ev) => resetEmitted.push(ev));
            await comp.ngOnInit();

            expect(comp.VisibleItems).toHaveLength(1);
            const item = comp.VisibleItems[0];
            expect(item.CanApprove).toBe(true);
            expect(comp.FormatAIReviewStatus(item)).toContain('AI Review Failed (3 attempts)');
            expect(comp.IsRatificationProposal(item)).toBe(true);

            // Finding 842: failed reset MUST NOT emit ResetAIReviewRequested
            await comp.ResetFailedAIReview(item);
            expect(runActionSpy).toHaveBeenCalledTimes(1);
            expect(resetEmitted).toHaveLength(0);
            expect(comp.LoadError).toContain('Reset denied');

            // Findings 782, 842 & 870: successful real GraphQLActionClient reset emits ONLY after Success
            await comp.ResetFailedAIReview(item);
            expect(runActionSpy).toHaveBeenCalledTimes(2);
            const [calledActionId, calledParams] = runActionSpy.mock.calls[1];
            expect(calledActionId).toBe(actionId);
            expect(calledParams).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ Name: 'ResetProposalID', Value: ratPropId }),
                    expect.objectContaining({ Name: 'RunAIReview', Value: 'false' }),
                    expect.objectContaining({ Name: 'RunProvisionalExpiry', Value: 'false' }),
                    expect.objectContaining({ Name: 'GraphName', Value: 'Core Canon' }),
                ]),
            );
            expect(resetEmitted).toEqual([{ ProposalID: ratPropId, GraphName: 'Core Canon' }]);

            // Finding 842: non-approver cannot trigger ResetFailedAIReview
            await comp.ResetFailedAIReview({ ...item, CanApprove: false });
            expect(runActionSpy).toHaveBeenCalledTimes(2);

            // Finding 785: extending Provisional ratification without ExtensionReasonInput is blocked
            await comp.SettleSingleItem(item, 'Provisional');
            expect(comp.LoadError).toContain('Extension Reason');
            expect(provider.SavedRecords).toHaveLength(0);

            // Providing ExtensionReasonInput sends extensionReason separately (no humanOverruleReason)
            comp.ExtensionReasonInput = 'Waiting for legal sign-off in Q1';
            await comp.SettleSingleItem(item, 'Provisional');
            expect(provider.SavedRecords).toHaveLength(1);
            const parsedPayload = JSON.parse(provider.SavedRecords[0].ResponseData ?? '{}') as Record<string, string>;
            expect(parsedPayload['decision']).toBe('provisional');
            expect(parsedPayload['extensionReason']).toBe('Waiting for legal sign-off in Q1');
            expect(parsedPayload['humanOverruleReason']).toBeUndefined();
        });
    });

    describe('CanonFleetViewComponent (D41)', () => {
        it('excludes unreadable graphs, carries zero secret text, and enforces Approve permission for explicit mode switching', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, graphId) =>
                UUIDsEqual(graphId, GRAPH_A),
            );
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(async (_u, graphId) =>
                UUIDsEqual(graphId, GRAPH_A),
            );

            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return makeOkResult([
                        { ID: GRAPH_A, Name: 'Core Canon', GraphType: 'Canon', Status: 'Active' },
                        { ID: GRAPH_SECRET, Name: 'Confidential Graph', GraphType: 'Canon', Status: 'Active' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    return makeOkResult([
                        { ID: makeUuid('60000001', 1), GraphID: GRAPH_A, DecisionClass: 'Add Synonym', Mode: 'Review', LastChangedByUser: null, LastChangedAt: null },
                        { ID: makeUuid('60000001', 2), GraphID: GRAPH_SECRET, DecisionClass: 'Create Canon Concept', Mode: 'Auto', LastChangedByUser: null, LastChangedAt: null },
                    ]);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return makeOkResult([
                        { PrimaryScopeRecordID: GRAPH_A, ProposalType: 'Add Synonym', Status: 'Applied', AIReviewerDecision: 'Approve', ApprovalRequestID: makeUuid('71000001', 1), PromotionRoute: 'Human', AppliedGraphConceptID: null, HumanOverruleReason: null },
                        { PrimaryScopeRecordID: GRAPH_SECRET, ProposalType: 'Create Canon Concept', Status: 'Rejected', AIReviewerDecision: 'Approve', ApprovalRequestID: makeUuid('71000001', 2), PromotionRoute: 'Human', AppliedGraphConceptID: null, HumanOverruleReason: 'SECRET_UNREADABLE_TEXT' },
                    ]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult([
                        { ID: makeUuid('71000001', 1), ResponseByUserID: USER_STEWARD },
                    ]);
                }
                return makeOkResult([]);
            });

            const fleet = new CanonFleetViewComponent();
            fleet.Provider = provider.AsMetadataProvider();
            await fleet.ngOnInit();

            expect(fleet.GraphGroups).toHaveLength(1);
            expect(fleet.GraphGroups[0].GraphID).toBe(GRAPH_A);
            expect(JSON.stringify(fleet.GraphGroups)).not.toContain('Confidential Graph');
            expect(JSON.stringify(fleet.GraphGroups)).not.toContain('SECRET_UNREADABLE_TEXT');

            // Approver explicitly switches mode -> saves MJ: Graph Decision Classes row directly
            await fleet.OnModeChanged(fleet.AllRows[0], 'Auto With Audit');
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].EntityName).toBe('MJ: Graph Decision Classes');
            expect(provider.SavedRecords[0].Mode).toBe('Auto With Audit');

            // Non-approver is blocked from switching mode
            const readOnlyRow = { ...fleet.AllRows[0], CanApprove: false };
            await fleet.OnModeChanged(readOnlyRow, 'Auto');
            expect(fleet.LoadError).toContain('requires Approve permission');
            expect(provider.SavedRecords).toHaveLength(1);
        });

        it('Findings 787 & 793: fails closed on MJ: AI Agent Requests read error instead of showing zero', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const failProvider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return makeOkResult([{ ID: GRAPH_A, Name: 'Core Canon', GraphType: 'Canon', Status: 'Active' }]);
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    return makeOkResult([]);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return makeOkResult([
                        { PrimaryScopeRecordID: GRAPH_A, ProposalType: 'Add Synonym', Status: 'Applied', AIReviewerDecision: 'Approve', ApprovalRequestID: makeUuid('71000001', 1), PromotionRoute: 'Human', AppliedGraphConceptID: null, HumanOverruleReason: null },
                    ]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return { ...makeOkResult([]), Success: false, ErrorMessage: 'request store offline' };
                }
                return makeOkResult([]);
            });

            const fleet = new CanonFleetViewComponent();
            fleet.Provider = failProvider.AsMetadataProvider();
            await fleet.ngOnInit();
            expect(fleet.LoadError).toContain('request store offline');
            expect(fleet.GraphGroups).toHaveLength(0);
        });

        it('Findings 835 & 839: bounds settled history per graph using setting cap, exposes truncation banner metadata without starving quiet graphs, and fails closed when system user is unresolved', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const GRAPH_QUIET = makeUuid('A1000000', 99);
            const busyRows = Array.from({ length: 11 }, (_, i) => ({
                PrimaryScopeRecordID: GRAPH_A,
                ProposalType: 'Add Synonym',
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                ApprovalRequestID: makeUuid('72000001', i + 1),
                PromotionRoute: 'Human',
                AppliedGraphConceptID: null,
                HumanOverruleReason: null,
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            }));
            const quietRows = Array.from({ length: 2 }, (_, i) => ({
                PrimaryScopeRecordID: GRAPH_QUIET,
                ProposalType: 'Add Synonym',
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                ApprovalRequestID: makeUuid('72000002', i + 1),
                PromotionRoute: 'Human',
                AppliedGraphConceptID: null,
                HumanOverruleReason: null,
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            }));
            const allReqIds = [...busyRows, ...quietRows].map((r) => ({ ID: r.ApprovalRequestID, ResponseByUserID: USER_STEWARD }));

            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return makeOkResult([
                        { ID: GRAPH_A, Name: 'Busy Canon', GraphType: 'Canon', Status: 'Active' },
                        { ID: GRAPH_QUIET, Name: 'Quiet Canon', GraphType: 'Canon', Status: 'Active' },
                    ]);
                }
                if (params.EntityName === 'MJ: Applications') {
                    return makeOkResult([{ ID: makeUuid('A9000000', 1) }]);
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return makeOkResult([{ Value: '10' }]);
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    return makeOkResult([]);
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    const filterStr = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                    if (filterStr.includes(GRAPH_A)) return makeOkResult(busyRows);
                    if (filterStr.includes(GRAPH_QUIET)) return makeOkResult(quietRows);
                    return makeOkResult([]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult(allReqIds);
                }
                return makeOkResult([]);
            });

            const fleet = new CanonFleetViewComponent();
            fleet.Provider = provider.AsMetadataProvider();
            await fleet.ngOnInit();

            expect(fleet.LoadError).toBeNull();
            expect(fleet.HistoryLimitPerGraph).toBe(10);
            expect(fleet.HistoryTruncated).toBe(true);
            expect(fleet.TruncatedGraphNames).toEqual(['Busy Canon']);
            const busyGroup = fleet.GraphGroups.find((g) => UUIDsEqual(g.GraphID, GRAPH_A));
            const quietGroup = fleet.GraphGroups.find((g) => UUIDsEqual(g.GraphID, GRAPH_QUIET));
            expect(busyGroup?.HistoryTruncated).toBe(true);
            expect(busyGroup?.TotalDecisions).toBe(10);
            expect(quietGroup?.HistoryTruncated).toBe(false);
            expect(quietGroup?.TotalDecisions).toBe(2);

            // Finding 839: unresolved system user fails closed instead of miscounting system settlements as human
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValueOnce(null);
            const failSysFleet = new CanonFleetViewComponent();
            failSysFleet.Provider = provider.AsMetadataProvider();
            await failSysFleet.ngOnInit();
            expect(failSysFleet.LoadError).toContain('system user');
            expect(failSysFleet.GraphGroups).toHaveLength(0);
        });
    });

    describe('CanonDeleteWarningComponent (D43) & SemanticGraphExplorerComponent tabs', () => {
        it('warns on sole-source Approved concepts and allows delete to proceed without blocking', async () => {
            const warningComp = new CanonDeleteWarningComponent();
            warningComp.Visible = true;
            warningComp.PreloadedAffectedConcepts = [
                {
                    ConceptID: CONCEPT_SOLE,
                    ConceptName: 'Renewal Grace Period',
                    GraphID: GRAPH_A,
                    GraphName: 'Core Canon',
                    ApprovalMode: 'Person',
                    WarningMessage: 'Sole source warning',
                },
            ];

            expect(warningComp.HasWarnings).toBe(true);
            let proceeded = false;
            warningComp.ProceedWithDelete.subscribe(() => {
                proceeded = true;
            });
            warningComp.OnConfirmDelete();
            expect(proceeded).toBe(true);
            expect(warningComp.Visible).toBe(false);
        });

        it('switches SemanticGraphExplorerComponent cleanly across canvas, review-queue, and fleet-view tabs', () => {
            const explorer = new SemanticGraphExplorerComponent();
            expect(explorer.ActiveTab).toBe('canvas');
            explorer.SetActiveTab('review-queue');
            expect(explorer.ActiveTab).toBe('review-queue');
            explorer.SetActiveTab('fleet-view');
            expect(explorer.ActiveTab).toBe('fleet-view');
        });
    });
});
