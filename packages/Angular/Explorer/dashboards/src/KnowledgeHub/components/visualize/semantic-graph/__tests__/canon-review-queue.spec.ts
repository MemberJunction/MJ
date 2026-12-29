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
    type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import {
    FormatAIReviewStatusLabel,
    IsDecisionOverrulingAI,
    ParseCanonReviewBrief,
    BuildProvenanceSnippet,
    DescribeEvidenceMatch,
    ParseEvidenceHighlight,
    SortReviewQueueByImpact,
    type CanonReviewQueueViewItem,
} from '../canon-review-queue.helpers';
import { CanonReviewQueueComponent } from '../canon-review-queue.component';
import { CanonFleetViewComponent } from '../canon-fleet-view.component';
import { CanonDeleteWarningComponent } from '../canon-delete-warning.component';
import { SemanticGraphExplorerComponent } from '../semantic-graph-explorer.component';
import { ClassifySourcesTabComponent } from '../../../../../AI/components/autotagging/tabs/sources-tab.component';
import { TagsResourceComponent } from '../../../../../AI/components/tags/tags-resource.component';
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
    Mode?: string;
    Deleted?: boolean;
}

class MockDashboardProvider extends ProviderBase {
    public readonly SavedRecords: SavedEntityRecord[] = [];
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
                this.SavedRecords.push({ EntityName: entityName, ID: genericStub.ID, Mode: genericStub.Mode });
                return true;
            },
            Delete: async (): Promise<boolean> => {
                this.SavedRecords.push({ EntityName: entityName, ID: genericStub.ID, Deleted: true });
                return true;
            },
        } as unknown as MJGraphDecisionClassEntity;
        return genericStub as T;
    }

    public AsMetadataProvider(): IMetadataProvider {
        return this;
    }
}

describe('Wave 5 Slice 5.4: Thin Stewards Review Queue, D41 Fleet View & D43 Delete Warnings', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        mockConfirmDelete.mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser('00000000-0000-4000-8000-000000000000'));
    });

    describe('Evidence highlights in review briefs', () => {
        it('parses a located evidence passage and keeps context around the quote', () => {
            const brief = ParseCanonReviewBrief(
                JSON.stringify({
                    WhatIsProposed: { Title: 'Grace Period', Claim: '60 days' },
                    EvidenceLinks: [
                        {
                            SourceEntityName: 'MJ: Content Item Chunks',
                            SourceRecordID: 'chunk-1',
                            Label: 'Bylaws',
                            Excerpt: 'Renewals are processed monthly.',
                            Highlight: { Status: 'Exact', Quote: 'renew up to 60 days', Before: 'Members may ', Match: 'renew up to 60 days', After: ' after expiry.' },
                        },
                        { SourceEntityName: 'MJ: Content Item Chunks', SourceRecordID: 'chunk-2', Label: 'Old', Excerpt: 'No evidence recorded' },
                    ],
                }),
                { Claim: '60 days' },
            );
            expect(brief.EvidenceLinks[0].Highlight?.Match).toBe('renew up to 60 days');
            expect(brief.EvidenceLinks[0].Highlight?.Before).toBe('Members may ');
            expect(brief.EvidenceLinks[1].Highlight).toBeNull();
        });

        it('drops a highlight without a match and labels each match kind for reviewers', () => {
            expect(ParseEvidenceHighlight({ Status: 'Exact', Match: '   ' })).toBeNull();
            expect(ParseEvidenceHighlight(null)).toBeNull();
            expect(DescribeEvidenceMatch('Exact')).toContain('verbatim');
            expect(DescribeEvidenceMatch('Fuzzy')).toContain('Close match');
        });

        it('shows the located passage ONLY when readable chunk text is supplied, and falls back to chunk reference when unreadable', () => {
            const chunkText = 'Policy: Members may renew up to 60 days after expiry. Late fees apply afterwards.';
            const quote = 'Members may renew up to 60 days after expiry.';
            const start = chunkText.indexOf(quote);
            const locatorAttrs = JSON.stringify({
                Evidence: { Status: 'Exact', StartOffset: start, EndOffset: start + quote.length, Coverage: 1 },
            });
            const legacyAttrs = JSON.stringify({ Evidence: { Status: 'Exact', SourceText: quote } });
            // Readable chunk -> slices exact passage
            expect(BuildProvenanceSnippet(locatorAttrs, 'abcdef0123', 0.9, chunkText)).toBe(`\u201C${quote}\u201D`);
            expect(BuildProvenanceSnippet(legacyAttrs, 'abcdef0123', 0.9, chunkText)).toBe(`\u201C${quote}\u201D`);
            // Unreadable chunk (null / omitted) -> NEVER leaks source text, even from legacy edge attributes
            expect(BuildProvenanceSnippet(locatorAttrs, 'abcdef0123', 0.9, null)).toBe('Chunk abcdef01 (Confidence: 90%)');
            expect(BuildProvenanceSnippet(legacyAttrs, 'abcdef0123', 0.9)).toBe('Chunk abcdef01 (Confidence: 90%)');
            expect(BuildProvenanceSnippet(JSON.stringify({ Evidence: { Status: 'NotFound', StartOffset: null, EndOffset: null } }), 'abcdef0123', 0.9, chunkText)).toBe('Chunk abcdef01 (Confidence: 90%)');
            expect(BuildProvenanceSnippet(null, 'abcdef0123', null, chunkText)).toBe('Chunk abcdef01 (Confidence: 100%)');
        });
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
            expect(IsDecisionOverrulingAI(parsed, 'Rejected')).toBe(false);

            const needsRevBrief = ParseCanonReviewBrief(null, {
                Claim: 'Ambiguous scope',
                AIReviewerDecision: 'Needs Revision',
                AIReviewerRationale: 'Clarify international scope',
            });
            expect(IsDecisionOverrulingAI(needsRevBrief, 'Approved')).toBe(true);
            expect(FormatAIReviewStatusLabel('Failed', 3)).toContain('Failed (3 attempts)');

            const items: CanonReviewQueueViewItem[] = [
                { RequestID: makeUuid('11000000', 1), ProposalID: makeUuid('22000000', 1), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Low', Claim: 'c', ProposalType: 'Add Synonym', ConceptTypeName: 'Term', ImpactLevel: 'Low', ConfidenceScore: 0.9, PromotionRoute: 'Human', IsProvisional: false, ReviewByDate: null, RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, 1)), AIReviewerDecision: 'Approve', AIReviewerRationale: null, AIReviewerConfidence: 0.9, Brief: parsed },
                { RequestID: makeUuid('11000000', 2), ProposalID: makeUuid('22000000', 2), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Critical', Claim: 'c', ProposalType: 'Revise Concept', ConceptTypeName: 'Policy', ImpactLevel: 'Critical', ConfidenceScore: 0.9, PromotionRoute: 'Human', IsProvisional: false, ReviewByDate: null, RequestedAt: new Date(Date.UTC(2026, 11, 1, 0, 2)), AIReviewerDecision: 'Approve', AIReviewerRationale: null, AIReviewerConfidence: 0.9, Brief: parsed },
            ];
            expect(SortReviewQueueByImpact(items).map((i) => i.ImpactLevel)).toEqual(['Critical', 'Low']);
        });
    });

    describe('CanonReviewQueueComponent (Findings 980, A53, 1014, 1015, 1016, 1047, 1081, 1082, 1115)', () => {
        it('loads queue & wording metadata, honors server OverruleRequiredForDecisions, blocks Approve All on overruling groups, removes settled items, and surfaces all failure messages', async () => {
            const reqAgree1 = makeUuid('10000001', 1);
            const reqAgree2 = makeUuid('10000001', 2);
            const reqOverrule = makeUuid('10000001', 3);
            const reqReadOnly = makeUuid('10000001', 4);

            const comp = new CanonReviewQueueComponent();
            comp.ReviewQueueGroupsHandler = async () => ({
                Success: true,
                IsSuggestionOnly: true,
                GroupingBasis: 'wording',
                EffectiveEpsilon: 0.16,
                EffectiveMinPoints: 2,
                Items: [
                    { RequestID: reqAgree1, ProposalID: makeUuid('20000001', 1), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Low Synonym Agree 1', Claim: 'Alias A1', ProposalType: 'Add Synonym', ConceptTypeName: 'Term', ImpactLevel: 'Low', ConfidenceScore: 0.9, RequestedAt: '2026-12-01T00:01:00Z', AIReviewerDecision: 'Approve', OverruleRequiredForDecisions: ['Rejected'], CanApprove: true },
                    { RequestID: reqAgree2, ProposalID: makeUuid('20000001', 2), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Low Synonym Agree 2', Claim: 'Alias A2', ProposalType: 'Add Synonym', ConceptTypeName: 'Term', ImpactLevel: 'Low', ConfidenceScore: 0.91, RequestedAt: '2026-12-01T00:02:00Z', AIReviewerDecision: 'Approve', OverruleRequiredForDecisions: ['Rejected'], CanApprove: true },
                    { RequestID: reqOverrule, ProposalID: makeUuid('20000001', 3), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Needs Revision Item', Claim: 'Alias B', ProposalType: 'Add Synonym', ConceptTypeName: 'Term', ImpactLevel: 'Low', ConfidenceScore: 0.85, RequestedAt: '2026-12-01T00:03:00Z', AIReviewerDecision: 'Needs Revision', OverruleRequiredForDecisions: ['Approved', 'Provisional'], CanApprove: true },
                    { RequestID: reqReadOnly, ProposalID: makeUuid('20000001', 4), GraphID: GRAPH_A, GraphName: 'Core Canon', Title: 'Read-only item', Claim: 'No approve perm', ProposalType: 'Revise Concept', ConceptTypeName: 'Policy', ImpactLevel: 'Critical', ConfidenceScore: 0.7, RequestedAt: '2026-12-01T00:04:00Z', AIReviewerDecision: 'Approve', OverruleRequiredForDecisions: ['Rejected'], CanApprove: false },
                ],
                Groups: [
                    {
                        GroupID: 'canon-review-group-0',
                        ClusterIndex: 0,
                        Label: 'Add Synonym · Term (2 requests)',
                        Color: 'var(--mj-brand-primary)',
                        ProposalTypeSummary: 'Add Synonym',
                        HighestImpactLevel: 'Low',
                        BatchEligible: true,
                        Items: [{ RequestID: reqAgree1, ConceptTypeName: 'Term' }, { RequestID: reqAgree2, ConceptTypeName: 'Term' }],
                    },
                    {
                        GroupID: 'canon-review-group-1',
                        ClusterIndex: 1,
                        Label: 'Mixed Overrule Group (2 requests)',
                        Color: 'var(--mj-brand-primary)',
                        ProposalTypeSummary: 'Add Synonym',
                        HighestImpactLevel: 'Low',
                        BatchEligible: true,
                        Items: [{ RequestID: reqAgree1, ConceptTypeName: 'Term' }, { RequestID: reqOverrule, ConceptTypeName: 'Term' }],
                    },
                ],
            });

            await comp.ngOnInit();
            expect(comp.GroupingBasis).toBe('wording');
            expect(comp.EffectiveEpsilon).toBe(0.16);
            expect(comp.EffectiveMinPoints).toBe(2);
            expect(comp.BatchGroups).toHaveLength(2);
            expect(comp.CanBatchApproveGroup(comp.BatchGroups[0])).toBe(true);
            // Finding 1082: group containing any item where Approve overrules visible AI is excluded from Approve All
            expect(comp.CanBatchApproveGroup(comp.BatchGroups[1])).toBe(false);

            // Finding 1082: BatchSettleGroup refuses overruling group even if selected item has text in HumanOverruleReasonInput
            const batchSpy = vi.fn();
            comp.BatchSettleHandler = batchSpy;
            comp.HumanOverruleReasonInput = 'Selected item note that must never leak to batch';
            await comp.BatchSettleGroup(comp.BatchGroups[1], 'Approved');
            expect(comp.LoadError).toContain('overrules a visible AI reviewer recommendation');
            expect(batchSpy).not.toHaveBeenCalled();

            // Finding 1015: non-approver cannot settle single item
            const readOnlyItem = comp.VisibleItems.find((i) => i.RequestID === reqReadOnly)!;
            await comp.SettleSingleItem(readOnlyItem, 'Approved');
            expect(comp.LoadError).toContain('do not have Approve permission');

            // Finding 1081 & 1151: server OverruleRequiredForDecisions flags Needs Revision + Provisional as overrule,
            // refuses blank reason, and when provided sends ItemOverruleReasons with ResponseText=null!
            const overruleItem = comp.VisibleItems.find((i) => i.RequestID === reqOverrule)!;
            expect(comp.WillOverruleAI(overruleItem, 'Provisional')).toBe(true);
            comp.HumanOverruleReasonInput = '';
            await comp.SettleSingleItem(overruleItem, 'Provisional');
            expect(comp.LoadError).toContain('Human Overrule Reason');

            let capturedOverrulePayload:
                | { ItemOverruleReasons?: Readonly<Record<string, string>>; ResponseText?: string | null; Decision?: string }
                | undefined;
            comp.BatchSettleHandler = async (input) => {
                capturedOverrulePayload = {
                    ItemOverruleReasons: input.ItemOverruleReasons,
                    ResponseText: input.ResponseText,
                    Decision: input.Decision,
                };
                return {
                    Success: true,
                    TotalRequested: 1,
                    SucceededCount: 1,
                    FailedCount: 0,
                    MaxBatchSize: 50,
                    BatchSizeLimitReached: false,
                    Results: [{ RequestID: reqOverrule, Succeeded: true, ErrorMessage: null, RecordedStatus: 'Responded' }],
                };
            };
            comp.HumanOverruleReasonInput = 'Vendor contract confirms provisional acceptance';
            await comp.SettleSingleItem(overruleItem, 'Provisional');
            expect(capturedOverrulePayload?.Decision).toBe('Provisional');
            expect(capturedOverrulePayload?.ItemOverruleReasons).toEqual({
                [reqOverrule]: 'Vendor contract confirms provisional acceptance',
            });
            expect(capturedOverrulePayload?.ResponseText).toBeNull();

            // Finding 1115: partial batch settlement removes settled items from VisibleItems & BatchGroups AND surfaces EVERY failure message
            let capturedBatchPayload: { ItemOverruleReasons?: Readonly<Record<string, string>>; ResponseText?: string | null } | undefined;
            comp.BatchSettleHandler = async (input) => {
                capturedBatchPayload = { ItemOverruleReasons: input.ItemOverruleReasons, ResponseText: input.ResponseText };
                return {
                    Success: false,
                    TotalRequested: input.RequestIDs.length,
                    SucceededCount: 1,
                    FailedCount: 2,
                    MaxBatchSize: 50,
                    BatchSizeLimitReached: false,
                    Results: [
                        { RequestID: reqAgree1, Succeeded: true, ErrorMessage: null, RecordedStatus: 'Approved' },
                        { RequestID: reqAgree2, Succeeded: false, ErrorMessage: 'Failure detail alpha', RecordedStatus: null },
                        { RequestID: makeUuid('10000099', 9), Succeeded: false, ErrorMessage: 'Failure detail beta', RecordedStatus: null },
                    ],
                };
            };
            await comp.BatchSettleGroup(comp.BatchGroups[0], 'Approved');
            expect(capturedBatchPayload?.ItemOverruleReasons).toBeUndefined();
            expect(capturedBatchPayload?.ResponseText).toBeNull();
            // Settled item removed from VisibleItems and group with <2 remaining items removed from BatchGroups
            expect(comp.VisibleItems.some((i) => i.RequestID === reqAgree1)).toBe(false);
            expect(comp.VisibleItems.some((i) => i.RequestID === reqAgree2)).toBe(true);
            expect(comp.BatchGroups.some((g) => g.GroupID === 'canon-review-group-0')).toBe(false);
            // Every batch failure message is surfaced without truncation
            expect(comp.LoadError).toContain('Failure detail alpha');
            expect(comp.LoadError).toContain('Failure detail beta');

            // Finding 1016: grouping failure surfaces LoadError instead of silently showing empty groups
            comp.ReviewQueueGroupsHandler = async () => ({
                Success: false,
                ErrorMessage: 'Clustering service unavailable',
                IsSuggestionOnly: true,
                GroupingBasis: 'wording',
                EffectiveEpsilon: 0,
                EffectiveMinPoints: 0,
                Items: [],
                Groups: [],
            });
            await comp.LoadQueue();
            expect(comp.LoadError).toContain('Clustering service unavailable');
        });

        it('Findings 841, 1157 & A58: exposes Provisional extension counts and group Extend action with its own reason input', async () => {
            const reqExt1 = makeUuid('10000009', 1);
            const reqExt2 = makeUuid('10000009', 2);
            const comp = new CanonReviewQueueComponent();
            comp.ReviewQueueGroupsHandler = async () => ({
                Success: true,
                IsSuggestionOnly: true,
                GroupingBasis: 'wording',
                EffectiveEpsilon: 0.16,
                EffectiveMinPoints: 2,
                Items: [
                    {
                        RequestID: reqExt1,
                        ProposalID: makeUuid('20000009', 1),
                        GraphID: GRAPH_A,
                        GraphName: 'Core Canon',
                        Title: 'Ratify Term A',
                        Claim: 'Expired provisional term A',
                        ProposalType: 'Ratify Provisional Item',
                        ConceptTypeName: 'Term',
                        ImpactLevel: null,
                        ConfidenceScore: 0.88,
                        RequestedAt: '2026-12-01T00:01:00Z',
                        CanApprove: true,
                        ProvisionalExtensionsUsed: 1,
                        ProvisionalExtensionsRemaining: 1,
                        MaxProvisionalExtensions: 2,
                    },
                    {
                        RequestID: reqExt2,
                        ProposalID: makeUuid('20000009', 2),
                        GraphID: GRAPH_A,
                        GraphName: 'Core Canon',
                        Title: 'Ratify Term B',
                        Claim: 'Expired provisional term B',
                        ProposalType: 'Ratify Provisional Item',
                        ConceptTypeName: 'Term',
                        ImpactLevel: null,
                        ConfidenceScore: 0.89,
                        RequestedAt: '2026-12-01T00:02:00Z',
                        CanApprove: true,
                        ProvisionalExtensionsUsed: 2,
                        ProvisionalExtensionsRemaining: 0,
                        MaxProvisionalExtensions: 2,
                    },
                ],
                Groups: [
                    {
                        GroupID: 'canon-provisional-group-0',
                        ClusterIndex: 0,
                        Label: 'Ratify Provisional Item (2 requests)',
                        Color: 'var(--mj-brand-primary)',
                        ProposalTypeSummary: 'Ratify Provisional Item',
                        HighestImpactLevel: null,
                        BatchEligible: false,
                        Items: [
                            { RequestID: reqExt1, ConceptTypeName: 'Term' },
                            { RequestID: reqExt2, ConceptTypeName: 'Term' },
                        ],
                    },
                ],
            });
            await comp.ngOnInit();

            expect(comp.VisibleItems[0].ProvisionalExtensionsUsed).toBe(1);
            expect(comp.VisibleItems[0].ProvisionalExtensionsRemaining).toBe(1);
            expect(comp.VisibleItems[0].MaxProvisionalExtensions).toBe(2);
            expect(comp.CanBatchApproveGroup(comp.BatchGroups[0])).toBe(false);
            expect(comp.CanBatchExtendGroup(comp.BatchGroups[0])).toBe(true);

            // A58: group extend MUST use its own group input, never borrowing selected item ExtensionReasonInput
            const batchSpy = vi.fn();
            comp.BatchSettleHandler = batchSpy;
            comp.ExtensionReasonInput = 'Single-item textarea must NOT be borrowed';
            await comp.BatchExtendProvisionalGroup(comp.BatchGroups[0]);
            expect(comp.LoadError).toContain('written Extension Reason for this group');
            expect(batchSpy).not.toHaveBeenCalled();

            // Finding 1167: when every item is refused or the mutation throws, preserve the typed group reason
            comp.GroupExtensionReasonByGroupID['canon-provisional-group-0'] = 'Keep this reason on full refusal';
            comp.BatchSettleHandler = async () => ({
                Success: false,
                TotalRequested: 2,
                SucceededCount: 0,
                FailedCount: 2,
                MaxBatchSize: 50,
                BatchSizeLimitReached: false,
                Results: [
                    { RequestID: reqExt1, Succeeded: false, ErrorMessage: 'Refused 1', RecordedStatus: null },
                    { RequestID: reqExt2, Succeeded: false, ErrorMessage: 'Refused 2', RecordedStatus: null },
                ],
            });
            await comp.BatchExtendProvisionalGroup(comp.BatchGroups[0]);
            expect(comp.GroupExtensionReasonByGroupID['canon-provisional-group-0']).toBe('Keep this reason on full refusal');

            comp.BatchSettleHandler = async () => {
                throw new Error('Network error during group extend');
            };
            await comp.BatchExtendProvisionalGroup(comp.BatchGroups[0]);
            expect(comp.GroupExtensionReasonByGroupID['canon-provisional-group-0']).toBe('Keep this reason on full refusal');
            expect(comp.LoadError).toContain('Network error during group extend');

            let capturedExtPayload: { RequestIDs: readonly string[]; Decision: string; ExtensionReason?: string | null; ResponseText?: string | null } | undefined;
            comp.BatchSettleHandler = async (input) => {
                capturedExtPayload = input;
                return {
                    Success: false,
                    TotalRequested: 2,
                    SucceededCount: 1,
                    FailedCount: 1,
                    MaxBatchSize: 50,
                    BatchSizeLimitReached: false,
                    Results: [
                        { RequestID: reqExt1, Succeeded: true, ErrorMessage: null, RecordedStatus: 'Responded' },
                        { RequestID: reqExt2, Succeeded: false, ErrorMessage: 'reaching the maximum of 2 extensions (canon.provisional.maxExtensions)', RecordedStatus: null },
                    ],
                };
            };
            comp.GroupExtensionReasonByGroupID['canon-provisional-group-0'] = 'Pending quarterly committee sign-off';
            await comp.BatchExtendProvisionalGroup(comp.BatchGroups[0]);
            expect(capturedExtPayload).toEqual({
                RequestIDs: [reqExt1, reqExt2],
                Decision: 'Provisional',
                ExtensionReason: 'Pending quarterly committee sign-off',
                ResponseText: null,
            });
            expect(comp.GroupExtensionReasonByGroupID['canon-provisional-group-0']).toBeUndefined();
            expect(comp.LoadError).toContain('reaching the maximum of 2 extensions');
        });

        it('Findings 782, 785 & 980: invokes reset action and routes single-item Ratify Provisional extension through server mutation', async () => {
            const ratReqId = makeUuid('10000002', 1);
            const ratPropId = makeUuid('20000002', 1);
            const actionId = makeUuid('30000002', 1);
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), (params) => {
                if (params.EntityName === 'MJ: Actions') return makeOkResult([{ ID: actionId }]);
                return makeOkResult([]);
            });

            const comp = new CanonReviewQueueComponent();
            comp.Provider = provider.AsMetadataProvider();
            comp.ReviewQueueGroupsHandler = async () => ({
                Success: true,
                IsSuggestionOnly: true,
                GroupingBasis: 'wording',
                EffectiveEpsilon: 0.16,
                EffectiveMinPoints: 2,
                Items: [
                    {
                        RequestID: ratReqId,
                        ProposalID: ratPropId,
                        GraphID: GRAPH_A,
                        GraphName: 'Core Canon',
                        Title: 'Ratify Provisional Term',
                        ProposalType: 'Ratify Provisional Item',
                        ImpactLevel: 'Medium',
                        ConfidenceScore: 0.7,
                        PromotionRoute: 'Provisional',
                        IsProvisional: true,
                        ReviewByDate: '2026-11-30T00:00:00Z',
                        RequestedAt: '2026-12-01T00:00:00Z',
                        AIReviewState: 'Failed',
                        AIReviewAttemptCount: 3,
                        CanApprove: true,
                    },
                ],
                Groups: [],
            });

            let capturedExtension: string | null | undefined;
            comp.BatchSettleHandler = async (input) => {
                capturedExtension = input.ExtensionReason;
                return {
                    Success: true,
                    TotalRequested: 1,
                    SucceededCount: 1,
                    FailedCount: 0,
                    MaxBatchSize: 50,
                    BatchSizeLimitReached: false,
                    Results: [{ RequestID: ratReqId, Succeeded: true, ErrorMessage: null, RecordedStatus: 'Responded' }],
                };
            };

            const runActionSpy = vi
                .spyOn(GraphQLActionClient.prototype, 'RunAction')
                .mockResolvedValue({ Success: true, Message: 'Reset OK', ResultCode: 'SUCCESS', Params: [], RunParams: { Action: undefined as never, ContextUser: undefined as never, Filters: [], Params: [] } });

            await comp.ngOnInit();
            const item = comp.VisibleItems[0];
            await comp.ResetFailedAIReview(item);
            expect(runActionSpy).toHaveBeenCalledTimes(1);

            comp.ExtensionReasonInput = 'Waiting for legal sign-off in Q1';
            await comp.SettleSingleItem(item, 'Provisional');
            expect(capturedExtension).toBe('Waiting for legal sign-off in Q1');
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
            await fleet.OnModeChanged(fleet.AllRows[0], 'Auto With Audit');
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].Mode).toBe('Auto With Audit');

            await fleet.OnModeChanged({ ...fleet.AllRows[0], CanApprove: false }, 'Auto');
            expect(fleet.LoadError).toContain('requires Approve permission');
        });
    });

    describe('D43 Pre-Delete Warnings (CanonDeleteWarningComponent, ClassifySourcesTabComponent, TagsResourceComponent) & SemanticGraphExplorerComponent', () => {
        class TestCanonDeleteWarningComponent extends CanonDeleteWarningComponent {
            public SetCheckSoleSourceHandler(handler: CanonDeleteWarningComponent['CheckSoleSourceHandler']): void {
                this.CheckSoleSourceHandler = handler;
            }
        }
        class TestClassifySourcesTabComponent extends ClassifySourcesTabComponent {
            public SetCheckCanonSoleSourceHandler(handler: ClassifySourcesTabComponent['CheckCanonSoleSourceHandler']): void {
                this.CheckCanonSoleSourceHandler = handler;
            }
        }
        class TestTagsResourceComponent extends TagsResourceComponent {
            public SetCheckCanonSoleSourceHandler(handler: TagsResourceComponent['CheckCanonSoleSourceHandler']): void {
                this.CheckCanonSoleSourceHandler = handler;
            }
        }

        it('Findings 599, 984, 1011, 1012: wires non-blocking D43 warnings + failed-check disclosure into ClassifySourcesTabComponent AND TagsResourceComponent', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const warningComp = new TestCanonDeleteWarningComponent();
            warningComp.SetCheckSoleSourceHandler(async () => ({
                Success: true,
                HasWarnings: true,
                UnreadableAffectedConceptCount: 1,
                SummaryMessage: '2 approved concepts',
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
            }));
            warningComp.DocumentEntityName = 'MJ: Content Items';
            warningComp.DocumentRecordID = DOC_SOLE;
            warningComp.Visible = true;
            await warningComp.ngOnInit();
            expect(warningComp.HasWarnings).toBe(true);
            expect(warningComp.TotalAffectedConceptCount).toBe(2);

            // ClassifySourcesTabComponent discloses failed D43 check visibly (Finding 1012) while still allowing delete
            const provider = new MockDashboardProvider(makeUser(USER_STEWARD), () => makeOkResult([]));
            const sourcesTab = new TestClassifySourcesTabComponent();
            sourcesTab.Provider = provider.AsMetadataProvider();
            sourcesTab.SetCheckCanonSoleSourceHandler(async () => {
                throw new Error('Server timeout during D43 check');
            });
            const card = { ID: makeUuid('88000001', 1), Name: 'Bylaws Source' } as SourceCard;
            await sourcesTab.DeleteSource(card);
            expect(sourcesTab.ShowCanonDeleteWarning).toBe(true);
            expect(sourcesTab.PendingDeleteCheckError).toContain('Server timeout during D43 check');
            await sourcesTab.ConfirmCanonWarningDelete();
            expect(provider.SavedRecords).toHaveLength(1);
            expect(provider.SavedRecords[0].Deleted).toBe(true);

            // Finding 1011: TagsResourceComponent also opens D43 warning dialog before deleting a Content Source
            const tagsComp = new TestTagsResourceComponent();
            tagsComp.Provider = provider.AsMetadataProvider();
            tagsComp.SetCheckCanonSoleSourceHandler(async () => ({
                Success: true,
                HasWarnings: true,
                UnreadableAffectedConceptCount: 0,
                SummaryMessage: '1 concept',
                AffectedConcepts: [
                    { ConceptID: CONCEPT_SOLE, ConceptName: 'Renewal Grace Period', GraphID: GRAPH_A, GraphName: 'Core Canon', ApprovalMode: 'Person', WarningMessage: 'Sole source' },
                ],
            }));
            await tagsComp.DeleteSource(card);
            expect(tagsComp.ShowCanonDeleteWarning).toBe(true);
            expect(tagsComp.PendingDeleteAffectedConcepts).toHaveLength(1);
            tagsComp.CancelCanonWarningDelete();
            expect(tagsComp.ShowCanonDeleteWarning).toBe(false);
            errSpy.mockRestore();
        });

        it('Findings 617 & 1051: memoizes GraphNameByIDMap with complete SemanticGraphOption fixture and switches tabs cleanly', () => {
            const explorer = new SemanticGraphExplorerComponent();
            explorer.GraphOptions = [
                {
                    ID: GRAPH_A,
                    Name: 'Core Canon',
                    Description: '',
                    GraphTypeID: makeUuid('77000001', 1),
                    GraphTypeName: 'Canon',
                    GraphTypeRank: 1,
                    IsCanon: true,
                    IconClass: 'fa-solid fa-star',
                    ConceptCount: 1,
                    ConflictCount: 0,
                    SourceNames: ['Bylaws Source'],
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
