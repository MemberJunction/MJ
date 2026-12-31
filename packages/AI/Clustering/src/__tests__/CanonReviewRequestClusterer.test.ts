import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as CoreModule from '@memberjunction/core';
import {
    ProviderBase,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
    type CompositeKey,
    type EntityInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    AggregatePerGraphDecisionClassAgreement,
    CategorizeOverruleReason,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LoadCanonSettledAgreementHistory,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentRequestEntity,
    type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
    BATCH_SETTLE_CLIENT_BOUNDARY_REQUIRED_MESSAGE,
    BatchSettleReviewRequests,
    GetImpactLevelSortRank,
    GroupSimilarReviewRequests,
    LoadAndGroupCanonReviewQueue,
    OrderReviewQueueByImpact,
    type CanonReviewQueueItem,
} from '../canon/CanonReviewRequestClusterer';
import { BuildReviewRequestInputVectors } from '../canon/CanonReviewRequestClustererHelpers';
import {
    BuildCanonFleetView,
    CheckDocumentSoleSourceApprovedConcepts,
} from '../canon/CanonStewardGovernance';

const GRAPH_READABLE_A = 'A1000000-0000-4000-8000-000000000001';
const GRAPH_READABLE_B = 'A1000000-0000-4000-8000-000000000002';
const GRAPH_SECRET = 'A1000000-0000-4000-8000-000000000003';
const ENTITY_GRAPHS_ID = 'E1000000-0000-4000-8000-000000000001';
const ENTITY_CONCEPTS_ID = 'E1000000-0000-4000-8000-000000000002';
const ENTITY_DOC_ID = 'E1000000-0000-4000-8000-000000000003';
const ENTITY_CHUNK_ID = 'E1000000-0000-4000-8000-000000000004';
const ENTITY_SOURCE_ID = 'E1000000-0000-4000-8000-000000000005';
const ENTITY_APPS_ID = 'E1000000-0000-4000-8000-000000000006';
const ENTITY_APP_SETTINGS_ID = 'E1000000-0000-4000-8000-000000000007';
const ENTITY_PROPOSALS_ID = 'E1000000-0000-4000-8000-000000000008';
const ENTITY_REQUESTS_ID = 'E1000000-0000-4000-8000-000000000009';
const STEWARD_USER_ID = 'U1000000-0000-4000-8000-000000000001';
const SYSTEM_USER_ID = 'U1000000-0000-4000-8000-000000000099';
const SOURCE_SOLE_ID = 'S1000000-0000-4000-8000-000000000001';
const DOC_SOLE_ID = 'D1000000-0000-4000-8000-000000000001';
const DOC_OTHER_ID = 'D1000000-0000-4000-8000-000000000002';
const CHUNK_SOLE_ID = 'C2000000-0000-4000-8000-000000000001';
const CONCEPT_SOLE_ID = 'C1000000-0000-4000-8000-000000000001';
const CONCEPT_MULTI_ID = 'C1000000-0000-4000-8000-000000000002';
const CONCEPT_UNREADABLE_ID = 'C1000000-0000-4000-8000-000000000003';
const CONCEPT_PROPOSED_EDGE_ONLY_ID = 'C1000000-0000-4000-8000-000000000004';
const CONCEPT_TERM_ID = 'C1000000-0000-4000-8000-000000000010';
const CONCEPT_POLICY_ID = 'C1000000-0000-4000-8000-000000000011';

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
    FailSaveMessage?: string;
}

interface SavedRequestCapture {
    ID: string;
    Status: MJAIAgentRequestEntity['Status'];
    ResponseByUserID: string | null;
    Response: string | null;
    ResponseData: string | null;
}

class MockCanonMetadataProvider extends ProviderBase {
    public readonly GetEntityObjectSpy = vi.fn<(entityName: string) => Promise<MJAIAgentRequestEntity>>();
    private readonly entitiesByName = new Map<string, EntityInfo>();

    constructor(
        private readonly runViewHandler: (params: RunViewParams, contextUser?: UserInfo) => RunViewResult,
        private readonly requestStore?: Map<string, MockRequestRow>,
        private readonly savedCaptures?: SavedRequestCapture[],
    ) {
        super();
        this.entitiesByName.set('MJ: Graphs', { ID: ENTITY_GRAPHS_ID, Name: 'MJ: Graphs' } as EntityInfo);
        this.entitiesByName.set('MJ: Graph Concepts', { ID: ENTITY_CONCEPTS_ID, Name: 'MJ: Graph Concepts' } as EntityInfo);
        this.entitiesByName.set('MJ: Content Items', { ID: ENTITY_DOC_ID, Name: 'MJ: Content Items' } as EntityInfo);
        this.entitiesByName.set('MJ: Content Item Chunks', { ID: ENTITY_CHUNK_ID, Name: 'MJ: Content Item Chunks' } as EntityInfo);
        this.entitiesByName.set('MJ: Content Sources', { ID: ENTITY_SOURCE_ID, Name: 'MJ: Content Sources' } as EntityInfo);
        this.entitiesByName.set('MJ: Applications', { ID: ENTITY_APPS_ID, Name: 'MJ: Applications' } as EntityInfo);
        this.entitiesByName.set('MJ: Application Settings', { ID: ENTITY_APP_SETTINGS_ID, Name: 'MJ: Application Settings' } as EntityInfo);
        this.entitiesByName.set(PROPOSAL_LEDGER_ENTITY, { ID: ENTITY_PROPOSALS_ID, Name: PROPOSAL_LEDGER_ENTITY } as EntityInfo);
        this.entitiesByName.set(AGENT_REQUESTS_ENTITY, { ID: ENTITY_REQUESTS_ID, Name: AGENT_REQUESTS_ENTITY } as EntityInfo);
    }

    public override EntityByName(entityName: string): EntityInfo {
        return this.entitiesByName.get(entityName)!;
    }

    public override async RunView<T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return this.runViewHandler(params, contextUser) as RunViewResult<T>;
    }

    public override async RunViews<T>(paramsList: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        return paramsList.map((p) => this.runViewHandler(p, contextUser) as RunViewResult<T>);
    }

    public override async GetEntityObject<T>(entityName: string): Promise<T> {
        if (!this.requestStore || !this.savedCaptures) {
            await this.GetEntityObjectSpy(entityName);
            throw new Error(`Unexpected GetEntityObject('${entityName}')`);
        }
        const store = this.requestStore;
        const captures = this.savedCaptures;
        let activeRow: MockRequestRow | undefined;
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
                activeRow = store.get(id);
                if (!activeRow) return false;
                stub.ID = activeRow.ID;
                stub.Status = activeRow.Status;
                return true;
            },
            Save: async (): Promise<boolean> => {
                if (activeRow?.FailSaveMessage) {
                    stub.LatestResult = { CompleteMessage: activeRow.FailSaveMessage };
                    return false;
                }
                store.set(stub.ID.toLowerCase(), { ID: stub.ID, Status: stub.Status });
                captures.push({
                    ID: stub.ID,
                    Status: stub.Status,
                    ResponseByUserID: stub.ResponseByUserID,
                    Response: stub.Response,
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

describe('CanonReviewRequestClusterer & CanonStewardGovernance (Wave 5 Slice 5.4: A53, A54, D67, D41, D43)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser(SYSTEM_USER_ID));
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

    describe('Decision A53 & Finding 1013: wording clustering without leaking blind AI decision', () => {
        it('excludes AIReviewerDecision from feature vectors and marks groups containing blind items non-batch-eligible', async () => {
            const baseItem: CanonReviewQueueItem = {
                RequestID: makeUuid('31000000', 1),
                ProposalID: makeUuid('41000000', 1),
                GraphID: GRAPH_READABLE_A,
                Title: 'Subscription billing invoice synonym 1',
                Claim: 'Maps recurring invoice charge abbreviation to subscription billing ledger',
                Rationale: 'Billing finance glossary standardization',
                ProposalType: 'Add Synonym',
                ConceptTypeName: 'Term',
                ImpactLevel: 'Low',
                ConfidenceScore: 0.9,
                RequestedAt: '2026-12-01T00:01:00Z',
                AIReviewerDecision: 'Approve',
            };
            const rejectVariant: CanonReviewQueueItem = { ...baseItem, RequestID: makeUuid('31000000', 2), AIReviewerDecision: 'Reject', IsBlindSample: true };

            const vecs = BuildReviewRequestInputVectors([baseItem, rejectVariant]);
            // Finding 1013: identical wording/metadata MUST produce identical vectors regardless of AIReviewerDecision!
            expect(vecs[0].Vector).toEqual(vecs[1].Vector);

            const grouping = await GroupSimilarReviewRequests([baseItem, rejectVariant]);
            expect(grouping.GroupingBasis).toBe('wording');
            expect(grouping.EffectiveEpsilon).toBeGreaterThan(0);
            expect(grouping.EffectiveMinPoints).toBe(2);
            expect(grouping.Groups).toHaveLength(1);
            // Decision A54 / A51: a group containing a blind-sampled item is NEVER batch-eligible
            expect(grouping.Groups[0].BatchEligible).toBe(false);
        });

        it('separates unrelated topics sharing the same ProposalType/ConceptType and returns EffectiveEpsilon/EffectiveMinPoints', async () => {
            const billingItems: CanonReviewQueueItem[] = [1, 2, 3].map((idx) => ({
                RequestID: makeUuid('31000000', idx),
                ProposalID: makeUuid('41000000', idx),
                GraphID: GRAPH_READABLE_A,
                Title: `Subscription billing invoice synonym ${idx}`,
                Claim: 'Maps recurring invoice charge abbreviation to subscription billing ledger',
                Rationale: 'Billing finance glossary standardization',
                ProposalType: 'Add Synonym',
                ConceptTypeName: 'Term',
                ImpactLevel: 'Low',
                ConfidenceScore: 0.9,
                RequestedAt: `2026-12-01T00:0${idx}:00Z`,
                AIReviewerDecision: 'Approve',
            }));
            const unrelatedSecurityItem: CanonReviewQueueItem = {
                RequestID: makeUuid('31000000', 9),
                ProposalID: makeUuid('41000000', 9),
                GraphID: GRAPH_READABLE_A,
                Title: 'Zero trust cryptographic hardware attestation key rotation',
                Claim: 'Hardware security module asymmetric certificate revocation list verification',
                Rationale: 'Security enclave compliance',
                ProposalType: 'Add Synonym',
                ConceptTypeName: 'Term',
                ImpactLevel: 'Low',
                ConfidenceScore: 0.9,
                RequestedAt: '2026-12-01T00:09:00Z',
                AIReviewerDecision: 'Approve',
            };

            const result = await GroupSimilarReviewRequests([...billingItems, unrelatedSecurityItem]);
            expect(result.IsSuggestionOnly).toBe(true);
            expect(result.GroupingBasis).toBe('wording');
            expect(result.Groups).toHaveLength(1);
            expect(result.Groups[0].Items).toHaveLength(3);
            expect(result.Groups[0].BatchEligible).toBe(true);
            expect(result.UngroupedItems.map((i) => i.RequestID)).toEqual([unrelatedSecurityItem.RequestID]);
        });
    });

    describe('Decision A54, Finding 1014 & Finding 1041: server batch rules, per-item overrules, partial failure', () => {
        it('refuses outside client boundary, validates UUIDs, refuses non-Low / D32 / blind items, enforces per-item overrule reasons, and records batch cap', async () => {
            const reqAgree = makeUuid('30000000', 1);
            const reqOverrule = makeUuid('30000000', 2);
            const reqHighImpact = makeUuid('30000000', 3);
            const reqD32Policy = makeUuid('30000000', 4);
            const reqBlind = makeUuid('30000000', 5);
            const reqSaveFail = makeUuid('30000000', 6);
            const reqOverflow = makeUuid('30000000', 7);

            const mockStore = new Map<string, MockRequestRow>([
                [reqAgree.toLowerCase(), { ID: reqAgree, Status: 'Requested' }],
                [reqOverrule.toLowerCase(), { ID: reqOverrule, Status: 'Requested' }],
                [reqHighImpact.toLowerCase(), { ID: reqHighImpact, Status: 'Requested' }],
                [reqD32Policy.toLowerCase(), { ID: reqD32Policy, Status: 'Requested' }],
                [reqBlind.toLowerCase(), { ID: reqBlind, Status: 'Requested' }],
                [reqSaveFail.toLowerCase(), { ID: reqSaveFail, Status: 'Requested', FailSaveMessage: 'Permission denied on graph' }],
                [reqOverflow.toLowerCase(), { ID: reqOverflow, Status: 'Requested' }],
            ]);
            const savedCaptures: SavedRequestCapture[] = [];

            const proposals = [
                { ID: makeUuid('40000000', 1), ApprovalRequestID: reqAgree, ProposalType: 'Add Synonym', AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: null, ImpactLevel: 'Low', AIReviewerDecision: 'Approve', ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }) },
                { ID: makeUuid('40000000', 2), ApprovalRequestID: reqOverrule, ProposalType: 'Add Synonym', AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: null, ImpactLevel: 'Low', AIReviewerDecision: 'Reject', ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }) },
                { ID: makeUuid('40000000', 3), ApprovalRequestID: reqHighImpact, ProposalType: 'Add Synonym', AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: null, ImpactLevel: 'High', AIReviewerDecision: 'Approve', ReviewBrief: null },
                { ID: makeUuid('40000000', 4), ApprovalRequestID: reqD32Policy, ProposalType: 'Create Canon Concept', AppliedGraphConceptID: CONCEPT_POLICY_ID, ProposedPayload: null, ImpactLevel: 'Low', AIReviewerDecision: 'Approve', ReviewBrief: null },
                { ID: makeUuid('40000000', 5), ApprovalRequestID: reqBlind, ProposalType: 'Add Synonym', AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: null, ImpactLevel: 'Low', AIReviewerDecision: 'Approve', ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }) },
                { ID: makeUuid('40000000', 6), ApprovalRequestID: reqSaveFail, ProposalType: 'Add Synonym', AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: null, ImpactLevel: 'Low', AIReviewerDecision: 'Approve', ReviewBrief: null },
            ];

            const provider = new MockCanonMetadataProvider(
                (params) => {
                    if (params.EntityName === 'MJ: Applications') return makeOkResult([{ ID: 'APP-KH-1' }]);
                    if (params.EntityName === 'MJ: Application Settings') {
                        return makeOkResult([{ Name: 'canon.reviewQueue.maxBatchSettleSize', Value: '6' }]);
                    }
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) return makeOkResult(proposals);
                    if (params.EntityName === 'MJ: Graph Concepts') {
                        return makeOkResult([
                            { ID: CONCEPT_TERM_ID, ConceptType: 'Term' },
                            { ID: CONCEPT_POLICY_ID, ConceptType: 'Policy' },
                        ]);
                    }
                    return makeOkResult([]);
                },
                mockStore,
                savedCaptures,
            );

            // Outside direct client boundary -> refused before touching anything
            await expect(
                BatchSettleReviewRequests([reqAgree], 'Approved', makeUser(STEWARD_USER_ID), provider as IMetadataProvider),
            ).rejects.toThrow(BATCH_SETTLE_CLIENT_BOUNDARY_REQUIRED_MESSAGE);

            const batchRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests(
                    ['not-a-uuid', reqAgree, reqOverrule, reqHighImpact, reqD32Policy, reqBlind, reqSaveFail, reqOverflow],
                    'Approved',
                    makeUser(STEWARD_USER_ID),
                    provider as IMetadataProvider,
                    { ItemOverruleReasons: { [reqOverrule]: 'Verified against Q4 glossary' } },
                ),
            );

            expect(batchRes.MaxBatchSize).toBe(6);
            expect(batchRes.BatchSizeLimitReached).toBe(true);
            expect(batchRes.SucceededCount).toBe(2);
            expect(batchRes.FailedCount).toBe(6);

            const byId = new Map(batchRes.Results.map((r) => [r.RequestID.toLowerCase(), r]));
            expect(byId.get('not-a-uuid')?.ErrorMessage).toContain('valid UUID');
            expect(byId.get(reqHighImpact.toLowerCase())?.ErrorMessage).toContain('only Low-impact');
            expect(byId.get(reqD32Policy.toLowerCase())?.ErrorMessage).toContain('D32 hard-floor');
            expect(byId.get(reqBlind.toLowerCase())?.ErrorMessage).toContain('blind calibration sample');
            expect(byId.get(reqSaveFail.toLowerCase())?.ErrorMessage).toContain('Permission denied on graph');
            expect(byId.get(reqOverflow.toLowerCase())?.ErrorMessage).toContain('Batch size limit (6) reached');

            // Finding 1014: agreeing item MUST NOT get humanOverruleReason or fabricated Response text!
            const agreeSaved = savedCaptures.find((c) => UUIDsEqual(c.ID, reqAgree));
            expect(agreeSaved).toBeDefined();
            expect(agreeSaved!.Response).toBeNull();
            expect(JSON.parse(agreeSaved!.ResponseData ?? '{}')).toEqual({ decision: 'approved' });

            // Overruling item gets ONLY its per-item humanOverruleReason!
            const overruleSaved = savedCaptures.find((c) => UUIDsEqual(c.ID, reqOverrule));
            expect(overruleSaved).toBeDefined();
            expect(JSON.parse(overruleSaved!.ResponseData ?? '{}')).toEqual({
                decision: 'approved',
                humanOverruleReason: 'Verified against Q4 glossary',
            });
        });

        it('Findings 1062, 1081, 1082, 1087 & 1117: refuses blank overrule reason (including Needs Revision + Provisional), logs batch cap hit, excludes overruling groups, and sets CanApprove=false for proposer', async () => {
            const warnSpy = vi.spyOn(CoreModule, 'LogWarning').mockImplementation(() => undefined);
            const steward = makeUser(STEWARD_USER_ID);
            const reqNeedsRev = makeUuid('88000001', 1);
            const reqAgree1 = makeUuid('88000001', 2);
            const reqAgree2 = makeUuid('88000001', 3);

            const requestStore = new Map<string, MockRequestRow>([
                [reqNeedsRev, { ID: reqNeedsRev, Status: 'Requested' }],
                [reqAgree1, { ID: reqAgree1, Status: 'Requested' }],
                [reqAgree2, { ID: reqAgree2, Status: 'Requested' }],
            ]);
            const savedCaptures: SavedRequestCapture[] = [];
            const provider = new MockCanonMetadataProvider(
                (params) => {
                    if (params.EntityName === 'MJ: Applications') return makeOkResult([{ ID: 'APP-KH-1' }]);
                    if (params.EntityName === 'MJ: Application Settings') {
                        return makeOkResult([{ Name: 'canon.reviewQueue.maxBatchSettleSize', Value: '1' }]);
                    }
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        return makeOkResult([
                            {
                                ID: makeUuid('89000001', 1),
                                UserID: STEWARD_USER_ID, // steward IS proposer -> CanApprove must be false (Finding 1087!)
                                ApprovalRequestID: reqNeedsRev,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Invoice alias',
                                Claim: 'Alias claim',
                                Rationale: 'Alias rationale',
                                ProposalType: 'Add Synonym',
                                AppliedGraphConceptID: CONCEPT_TERM_ID,
                                ProposedPayload: null,
                                ImpactLevel: 'Low',
                                ConfidenceScore: 0.9,
                                PromotionRoute: 'Human',
                                ReviewByDate: null,
                                AIReviewerDecision: 'Needs Revision',
                                ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
                            },
                            {
                                ID: makeUuid('89000001', 2),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqAgree1,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Invoice alias',
                                Claim: 'Alias claim',
                                Rationale: 'Alias rationale',
                                ProposalType: 'Add Synonym',
                                AppliedGraphConceptID: CONCEPT_TERM_ID,
                                ProposedPayload: null,
                                ImpactLevel: 'Low',
                                ConfidenceScore: 0.9,
                                PromotionRoute: 'Human',
                                ReviewByDate: null,
                                AIReviewerDecision: 'Approve',
                                ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
                            },
                            {
                                ID: makeUuid('89000001', 3),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqAgree2,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Invoice alias',
                                Claim: 'Alias claim',
                                Rationale: 'Alias rationale',
                                ProposalType: 'Add Synonym',
                                AppliedGraphConceptID: CONCEPT_TERM_ID,
                                ProposedPayload: null,
                                ImpactLevel: 'Low',
                                ConfidenceScore: 0.9,
                                PromotionRoute: 'Human',
                                ReviewByDate: null,
                                AIReviewerDecision: 'Approve',
                                ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
                            },
                        ]);
                    }
                    if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                        return makeOkResult([
                            { ID: reqNeedsRev, RequestedAt: new Date('2026-12-01T00:00:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                            { ID: reqAgree1, RequestedAt: new Date('2026-12-01T00:01:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                            { ID: reqAgree2, RequestedAt: new Date('2026-12-01T00:02:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                        ]);
                    }
                    if (params.EntityName === 'MJ: Graph Concepts') return makeOkResult([{ ID: CONCEPT_TERM_ID, ConceptType: 'Term' }]);
                    if (params.EntityName === 'MJ: Graphs') return makeOkResult([{ ID: GRAPH_READABLE_A, Name: 'Core Canon' }]);
                    return makeOkResult([]);
                },
                requestStore,
                savedCaptures,
            );

            // Finding 1087 & 1081 & 1082: proposer with Approve gets CanApprove=false; Needs Revision item reports
            // OverruleRequiredForDecisions=['Approved','Provisional'] and marks its cluster BatchEligible=false!
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
            const queueRes = await LoadAndGroupCanonReviewQueue(steward, provider as IMetadataProvider);
            const proposerItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqNeedsRev))!;
            expect(proposerItem.CanApprove).toBe(false);
            expect(proposerItem.OverruleRequiredForDecisions).toEqual(['Approved', 'Provisional']);
            const otherItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqAgree1))!;
            expect(otherItem.CanApprove).toBe(true);
            expect(otherItem.OverruleRequiredForDecisions).toEqual(['Rejected']);
            expect(queueRes.Groups).toHaveLength(1);
            expect(queueRes.Groups[0].BatchEligible).toBe(false);

            // Finding 1081 & 1117: Needs Revision + Provisional refused when no overrule reason supplied
            const refusedRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests([reqNeedsRev], 'Provisional', steward, provider as IMetadataProvider),
            );
            expect(refusedRes.SucceededCount).toBe(0);
            expect(refusedRes.FailedCount).toBe(1);
            expect(refusedRes.Results[0].ErrorMessage).toContain('requires a per-item Human Overrule Reason');

            // Finding 1081: Needs Revision + Provisional WITH reason persists humanOverruleReason!
            const acceptedRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests([reqNeedsRev], 'Provisional', steward, provider as IMetadataProvider, {
                    ItemOverruleReasons: { [reqNeedsRev]: 'Provisional pending vendor docs' },
                }),
            );
            expect(acceptedRes.SucceededCount).toBe(1);
            expect(JSON.parse(savedCaptures[0].ResponseData ?? '{}')).toEqual({
                decision: 'provisional',
                humanOverruleReason: 'Provisional pending vendor docs',
            });

            // Finding 1062: hitting maxBatchSettleSize=1 logs a warning via LogWarning
            const capRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests([reqAgree1, reqAgree2], 'Approved', steward, provider as IMetadataProvider),
            );
            expect(capRes.BatchSizeLimitReached).toBe(true);
            expect(capRes.MaxBatchSize).toBe(1);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('batch size cap (1) reached'));
            warnSpy.mockRestore();
        });

        it('Finding 773: strips CaseFor and CaseAgainst from unsettled blind queue items while retaining them on visible items', async () => {
            const steward = makeUser(STEWARD_USER_ID);
            const reqBlind = makeUuid('91000001', 1);
            const reqVisible = makeUuid('91000001', 2);
            const provider = new MockCanonMetadataProvider((params) => {
                if (params.EntityName === 'MJ: Applications') return makeOkResult([{ ID: 'APP-KH-1' }]);
                if (params.EntityName === 'MJ: Application Settings') return makeOkResult([]);
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return makeOkResult([
                        {
                            ID: makeUuid('94000001', 1),
                            UserID: makeUuid('11111111', 99),
                            ApprovalRequestID: reqBlind,
                            PrimaryScopeRecordID: GRAPH_READABLE_A,
                            Title: 'Blind proposal',
                            Claim: 'Blind claim',
                            Rationale: 'Blind rationale',
                            ProposalType: 'Create Canon Concept',
                            AppliedGraphConceptID: CONCEPT_TERM_ID,
                            AppliedGraphEdgeID: null,
                            ProposedPayload: null,
                            ImpactLevel: 'Low',
                            ConfidenceScore: 0.9,
                            PromotionRoute: 'Human',
                            ReviewByDate: null,
                            AIReviewerDecision: 'Approve',
                            ReviewBrief: JSON.stringify({
                                IsRecommendationHidden: true,
                                CaseFor: ['Withheld pro argument'],
                                CaseAgainst: ['Withheld con argument'],
                                Recommendation: { Decision: 'Approve' },
                            }),
                        },
                        {
                            ID: makeUuid('94000001', 2),
                            UserID: makeUuid('11111111', 99),
                            ApprovalRequestID: reqVisible,
                            PrimaryScopeRecordID: GRAPH_READABLE_A,
                            Title: 'Visible proposal',
                            Claim: 'Visible claim',
                            Rationale: 'Visible rationale',
                            ProposalType: 'Create Canon Concept',
                            AppliedGraphConceptID: CONCEPT_TERM_ID,
                            AppliedGraphEdgeID: null,
                            ProposedPayload: null,
                            ImpactLevel: 'Low',
                            ConfidenceScore: 0.9,
                            PromotionRoute: 'Human',
                            ReviewByDate: null,
                            AIReviewerDecision: 'Approve',
                            ReviewBrief: JSON.stringify({
                                IsRecommendationHidden: false,
                                CaseFor: ['Visible pro argument'],
                                CaseAgainst: ['Visible con argument'],
                            }),
                        },
                    ]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult([
                        { ID: reqBlind, RequestedAt: new Date('2026-12-01T00:00:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                        { ID: reqVisible, RequestedAt: new Date('2026-12-01T00:01:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Concepts') return makeOkResult([{ ID: CONCEPT_TERM_ID, ConceptType: 'Term' }]);
                if (params.EntityName === 'MJ: Graphs') return makeOkResult([{ ID: GRAPH_READABLE_A, Name: 'Core Canon' }]);
                return makeOkResult([]);
            });

            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
            const queueRes = await LoadAndGroupCanonReviewQueue(steward, provider as IMetadataProvider);
            const blindItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqBlind))!;
            const blindBrief = JSON.parse(blindItem.ReviewBrief ?? '{}') as Record<string, unknown>;
            expect('CaseFor' in blindBrief).toBe(false);
            expect('CaseAgainst' in blindBrief).toBe(false);
            expect(blindItem.ReviewBrief ?? '').not.toContain('Withheld pro argument');
            expect(blindItem.ReviewBrief ?? '').not.toContain('Withheld con argument');
            const visibleItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqVisible))!;
            const visibleBrief = JSON.parse(visibleItem.ReviewBrief ?? '{}') as Record<string, unknown>;
            expect(visibleBrief['CaseFor']).toEqual(['Visible pro argument']);
            expect(visibleBrief['CaseAgainst']).toEqual(['Visible con argument']);
        });

        it('Findings 841, 1124, 1126, 1152 & 1157: exposes queue extension counts, batches stored-row counts, allows group Provisional extension up to cap (including same-target batch & ignoring client-spoofed count), and preserves non-overruling reason as ResponseText', async () => {
            const steward = makeUser(STEWARD_USER_ID);
            const reqExtSameTarget1 = makeUuid('91000001', 3);
            const reqExtSameTarget2 = makeUuid('91000001', 4);
            const reqExtAtCap = makeUuid('91000001', 5);
            const reqAgreeWithNote = makeUuid('91000001', 6);
            const conceptOnePrior = makeUuid('92000001', 1);
            const conceptAtCap = makeUuid('92000001', 2);

            const requestStore = new Map<string, MockRequestRow>([
                [reqExtSameTarget1, { ID: reqExtSameTarget1, Status: 'Requested' }],
                [reqExtSameTarget2, { ID: reqExtSameTarget2, Status: 'Requested' }],
                [reqExtAtCap, { ID: reqExtAtCap, Status: 'Requested' }],
                [reqAgreeWithNote, { ID: reqAgreeWithNote, Status: 'Requested' }],
            ]);
            const savedCaptures: SavedRequestCapture[] = [];
            let extensionCountQueries = 0;
            const provider = new MockCanonMetadataProvider(
                (params) => {
                    if (params.EntityName === 'MJ: Applications') return makeOkResult([{ ID: 'APP-KH-1' }]);
                    if (params.EntityName === 'MJ: Application Settings') {
                        return makeOkResult([{ Name: 'canon.provisional.maxExtensions', Value: '2' }]);
                    }
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        const filter = params.ExtraFilter ?? '';
                        if (filter.includes("ProposalType] = 'Ratify Provisional Item'") && filter.includes("Status] = 'Applied'")) {
                            extensionCountQueries++;
                            const rows: Array<{ ID: string; AppliedGraphConceptID: string; AppliedGraphEdgeID: null }> = [];
                            if (filter.includes(conceptAtCap)) {
                                rows.push(
                                    { ID: makeUuid('93000001', 1), AppliedGraphConceptID: conceptAtCap, AppliedGraphEdgeID: null },
                                    { ID: makeUuid('93000001', 2), AppliedGraphConceptID: conceptAtCap, AppliedGraphEdgeID: null },
                                );
                            }
                            if (filter.includes(conceptOnePrior)) {
                                rows.push({ ID: makeUuid('93000001', 3), AppliedGraphConceptID: conceptOnePrior, AppliedGraphEdgeID: null });
                            }
                            return makeOkResult(rows);
                        }
                        return makeOkResult([
                            {
                                ID: makeUuid('94000001', 3),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqExtSameTarget1,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Ratify same-target 1',
                                Claim: 'Ratify claim',
                                Rationale: 'Ratify rationale',
                                ProposalType: 'Ratify Provisional Item',
                                AppliedGraphConceptID: conceptOnePrior,
                                AppliedGraphEdgeID: null,
                                ProposedPayload: null,
                                ImpactLevel: null,
                                ConfidenceScore: 0.85,
                                PromotionRoute: 'Provisional',
                                ReviewByDate: null,
                                AIReviewerDecision: null,
                                ReviewBrief: null,
                            },
                            {
                                ID: makeUuid('94000001', 4),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqExtSameTarget2,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Ratify same-target 2',
                                Claim: 'Ratify claim',
                                Rationale: 'Ratify rationale',
                                ProposalType: 'Ratify Provisional Item',
                                AppliedGraphConceptID: conceptOnePrior,
                                AppliedGraphEdgeID: null,
                                ProposedPayload: null,
                                ImpactLevel: null,
                                ConfidenceScore: 0.85,
                                PromotionRoute: 'Provisional',
                                ReviewByDate: null,
                                AIReviewerDecision: null,
                                ReviewBrief: null,
                            },
                            {
                                ID: makeUuid('94000001', 5),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqExtAtCap,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Ratify at-cap item',
                                Claim: 'Ratify claim',
                                Rationale: 'Ratify rationale',
                                ProposalType: 'Ratify Provisional Item',
                                AppliedGraphConceptID: conceptAtCap,
                                AppliedGraphEdgeID: null,
                                ProposedPayload: null,
                                ImpactLevel: null,
                                ConfidenceScore: 0.85,
                                PromotionRoute: 'Provisional',
                                ReviewByDate: null,
                                AIReviewerDecision: null,
                                ReviewBrief: null,
                            },
                            {
                                ID: makeUuid('94000001', 6),
                                UserID: makeUuid('11111111', 99),
                                ApprovalRequestID: reqAgreeWithNote,
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                Title: 'Agreeing item with note',
                                Claim: 'Claim',
                                Rationale: 'Rationale',
                                ProposalType: 'Add Synonym',
                                AppliedGraphConceptID: CONCEPT_TERM_ID,
                                AppliedGraphEdgeID: null,
                                ProposedPayload: null,
                                ImpactLevel: 'Low',
                                ConfidenceScore: 0.9,
                                PromotionRoute: 'Human',
                                ReviewByDate: null,
                                AIReviewerDecision: 'Approve',
                                ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
                            },
                        ]);
                    }
                    if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                        return makeOkResult([
                            { ID: reqExtSameTarget1, RequestedAt: new Date('2026-12-01T00:00:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                            { ID: reqExtAtCap, RequestedAt: new Date('2026-12-01T00:01:00Z'), RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, Status: 'Requested' },
                        ]);
                    }
                    if (params.EntityName === 'MJ: Graph Concepts') return makeOkResult([{ ID: CONCEPT_TERM_ID, ConceptType: 'Term' }]);
                    if (params.EntityName === 'MJ: Graphs') return makeOkResult([{ ID: GRAPH_READABLE_A, Name: 'Core Canon' }]);
                    return makeOkResult([]);
                },
                requestStore,
                savedCaptures,
            );

            // Finding 1157: queue items carry stored extension counts (used/remaining/max)
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
            const queueRes = await LoadAndGroupCanonReviewQueue(steward, provider as IMetadataProvider);
            const underItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqExtSameTarget1))!;
            const atCapItem = queueRes.Items.find((i) => UUIDsEqual(i.RequestID, reqExtAtCap))!;
            expect(underItem.ProvisionalExtensionsUsed).toBe(1);
            expect(underItem.ProvisionalExtensionsRemaining).toBe(1);
            expect(underItem.MaxProvisionalExtensions).toBe(2);
            expect(atCapItem.ProvisionalExtensionsUsed).toBe(2);
            expect(atCapItem.ProvisionalExtensionsRemaining).toBe(0);

            // Findings 841 & 1124: 1 batched count query for all 3 items; same-target 1st extends (1->2),
            // same-target 2nd refused (2/2), and at-cap item refused even when client spoofs extensionCount=0!
            extensionCountQueries = 0;
            const extBatch = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests([reqExtSameTarget1, reqExtSameTarget2, reqExtAtCap], 'Provisional', steward, provider as IMetadataProvider, {
                    ExtensionReason: 'Awaiting Q4 compliance review',
                    AdditionalResponseData: { extensionCount: 0, priorExtensions: 0 },
                }),
            );
            expect(extensionCountQueries).toBe(1);
            expect(extBatch.SucceededCount).toBe(1);
            expect(extBatch.FailedCount).toBe(2);
            expect(extBatch.Results.find((r) => UUIDsEqual(r.RequestID, reqExtSameTarget1))?.Succeeded).toBe(true);
            expect(extBatch.Results.find((r) => UUIDsEqual(r.RequestID, reqExtSameTarget2))?.ErrorMessage).toContain('reaching the maximum of 2 extensions');
            expect(extBatch.Results.find((r) => UUIDsEqual(r.RequestID, reqExtAtCap))?.ErrorMessage).toContain('canon.provisional.maxExtensions');

            // Finding 1126: item reason supplied for a non-overruling item is preserved as ResponseText (not stamped as overrule)
            const noteRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests([reqAgreeWithNote], 'Approved', steward, provider as IMetadataProvider, {
                    ItemOverruleReasons: { [reqAgreeWithNote]: 'Looks good per glossary' },
                }),
            );
            expect(noteRes.SucceededCount).toBe(1);
            const noteCapture = savedCaptures.find((c) => UUIDsEqual(c.ID, reqAgreeWithNote));
            expect(noteCapture?.Response).toBe('Looks good per glossary');
            expect(JSON.parse(noteCapture?.ResponseData ?? '{}')).toEqual({ decision: 'approved' });
        });
    });

    describe('D41 BuildCanonFleetView (Findings 600, 979, 980, 981, 1047, 1054, 1056, 1116)', () => {
        function createFleetViewComparisonFixture(): {
            viewer: UserInfo;
            provider: MockCanonMetadataProvider;
            wasSettingsQueriedAsSystemUser: () => boolean;
        } {
            const viewer = makeUser(STEWARD_USER_ID);
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, graphId) =>
                UUIDsEqual(graphId, GRAPH_READABLE_A) || UUIDsEqual(graphId, GRAPH_READABLE_B),
            );
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            // 12 blind-sampled proposals + 2 visible-recommendation + 1 rejected with ProposedPayload only + 1 auto-promoted + 1 system-settled
            const humanReqIds = Array.from({ length: 15 }, (_, idx) => makeUuid('70000001', idx + 1));
            const sysReqId = makeUuid('70000099', 1);
            const proposalsForA = [
                ...Array.from({ length: 11 }, (_, idx) => ({
                    ID: makeUuid('50000000', idx + 1),
                    PrimaryScopeRecordID: GRAPH_READABLE_A,
                    ProposalType: 'Create Canon Concept' as const,
                    AppliedGraphConceptID: CONCEPT_TERM_ID,
                    ProposedPayload: null,
                    ApprovalRequestID: humanReqIds[idx],
                    PromotionRoute: 'Human' as const,
                    Status: 'Applied' as const,
                    AIReviewerDecision: 'Approve' as const,
                    HumanOverruleReason: null,
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                })),
                {
                    ID: makeUuid('50000000', 12),
                    PrimaryScopeRecordID: GRAPH_READABLE_A,
                    ProposalType: 'Create Canon Concept' as const,
                    AppliedGraphConceptID: null,
                    ProposedPayload: JSON.stringify({ conceptType: 'Term', name: 'Rejected Term' }),
                    ApprovalRequestID: humanReqIds[11],
                    PromotionRoute: 'Human' as const,
                    Status: 'Rejected' as const,
                    AIReviewerDecision: 'Approve' as const,
                    HumanOverruleReason: 'Insufficient evidence from source chunk',
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                },
                ...Array.from({ length: 2 }, (_, idx) => ({
                    ID: makeUuid('50000050', idx + 1),
                    PrimaryScopeRecordID: GRAPH_READABLE_A,
                    ProposalType: 'Create Canon Concept' as const,
                    AppliedGraphConceptID: CONCEPT_TERM_ID,
                    ProposedPayload: null,
                    ApprovalRequestID: humanReqIds[12 + idx],
                    PromotionRoute: 'Human' as const,
                    Status: 'Applied' as const,
                    AIReviewerDecision: 'Approve' as const,
                    HumanOverruleReason: null,
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: false }),
                })),
                {
                    ID: makeUuid('50000090', 1),
                    PrimaryScopeRecordID: GRAPH_READABLE_A,
                    ProposalType: 'Create Canon Concept' as const,
                    AppliedGraphConceptID: CONCEPT_TERM_ID,
                    ProposedPayload: null,
                    ApprovalRequestID: null,
                    PromotionRoute: 'Approved by Policy' as const,
                    Status: 'Applied' as const,
                    AIReviewerDecision: 'Approve' as const,
                    HumanOverruleReason: null,
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                },
                {
                    ID: makeUuid('50000091', 1),
                    PrimaryScopeRecordID: GRAPH_READABLE_A,
                    ProposalType: 'Create Canon Concept' as const,
                    AppliedGraphConceptID: CONCEPT_TERM_ID,
                    ProposedPayload: null,
                    ApprovalRequestID: sysReqId,
                    PromotionRoute: 'Human' as const,
                    Status: 'Applied' as const,
                    AIReviewerDecision: 'Approve' as const,
                    HumanOverruleReason: null,
                    ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                },
            ];

            // Configure per-graph history cap = 16 (with 17 rows returned on Graph B to test HistoryTruncated = true!)
            const proposalsForB = Array.from({ length: 17 }, (_, idx) => ({
                ID: makeUuid('51000000', idx + 1),
                PrimaryScopeRecordID: GRAPH_READABLE_B,
                ProposalType: 'Create Canon Concept' as const,
                AppliedGraphConceptID: CONCEPT_POLICY_ID,
                ProposedPayload: null,
                ApprovalRequestID: humanReqIds[0],
                PromotionRoute: 'Human' as const,
                Status: 'Applied' as const,
                AIReviewerDecision: 'Approve' as const,
                HumanOverruleReason: null,
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            }));

            let settingsQueriedAsSystemUser = false;
            const provider = new MockCanonMetadataProvider((params, ctxUser) => {
                if (params.EntityName === 'MJ: Applications') {
                    if (ctxUser && UUIDsEqual(ctxUser.ID, SYSTEM_USER_ID)) settingsQueriedAsSystemUser = true;
                    return makeOkResult([{ ID: 'APP-KH-1' }]);
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return makeOkResult([
                        { Name: 'canon.aiReview.maxAutonomyHistoryRows', Value: '16' },
                        { Name: 'canon.autonomySuggestion.minDecisionCount', Value: 'invalid-threshold' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graphs') {
                    return makeOkResult([
                        { ID: GRAPH_READABLE_A, Name: 'Core Canon', GraphType: 'Canon', Status: 'Active' },
                        { ID: GRAPH_READABLE_B, Name: 'Ops Graph', GraphType: 'Domain', Status: 'Active' },
                        { ID: GRAPH_SECRET, Name: 'Board M&A Secret', GraphType: 'Canon', Status: 'Active' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Decision Classes') {
                    return makeOkResult([
                        { ID: makeUuid('60000000', 1), GraphID: GRAPH_READABLE_A, DecisionClass: 'create canon concept:term', Mode: 'Review', LastChangedByUserID: STEWARD_USER_ID, LastChangedByUser: 'Steward', LastChangedAt: new Date('2026-11-30T12:00:00Z') },
                    ]);
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    expect(params.Fields).not.toContain('Title');
                    expect(params.Fields).not.toContain('Claim');
                    expect(params.Fields).not.toContain('Rationale');
                    const filter = (params.ExtraFilter ?? '').toLowerCase();
                    if (filter.includes(GRAPH_READABLE_A.toLowerCase())) return makeOkResult(proposalsForA);
                    if (filter.includes(GRAPH_READABLE_B.toLowerCase())) return makeOkResult(proposalsForB);
                    return makeOkResult([]);
                }
                if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                    return makeOkResult([
                        ...humanReqIds.map((id) => ({ ID: id, ResponseByUserID: STEWARD_USER_ID })),
                        { ID: sysReqId, ResponseByUserID: SYSTEM_USER_ID },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return makeOkResult([
                        { ID: CONCEPT_TERM_ID, ConceptType: 'Term' },
                        { ID: CONCEPT_POLICY_ID, ConceptType: 'Policy' },
                    ]);
                }
                return makeOkResult([]);
            });

            return {
                viewer,
                provider,
                wasSettingsQueriedAsSystemUser: () => settingsQueriedAsSystemUser,
            };
        }

        it('returns thresholds, handles rejected ProposedPayload, respects history cap/truncation, and asserts LogError on invalid settings', async () => {
            const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
            const { viewer, provider, wasSettingsQueriedAsSystemUser } = createFleetViewComparisonFixture();

            const fleet = await BuildCanonFleetView(viewer, provider as IMetadataProvider);

            expect(wasSettingsQueriedAsSystemUser()).toBe(true);
            expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('minDecisionCount'));
            expect(fleet.AutonomySuggestionThresholds).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
            expect(fleet.HistoryLimitPerGraph).toBe(16);
            expect(fleet.HistoryTruncated).toBe(true);
            expect(fleet.TruncatedGraphNames).toEqual(['Ops Graph']);
            expect(fleet.Graphs.map((g) => g.GraphID)).toEqual([GRAPH_READABLE_A, GRAPH_READABLE_B]);
            expect(JSON.stringify(fleet)).not.toContain('Board M&A Secret');

            // Graph A: 14 human decisions (11 blind agreed + 1 rejected blind overruled via payload + 2 visible agreed); auto & system excluded!
            const rowA = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, GRAPH_READABLE_A));
            expect(rowA?.DecisionCount).toBe(14);
            expect(rowA?.BlindDecisionCount).toBe(12);
            expect(rowA?.AgreedWithAICount).toBe(11);
            expect(rowA?.OverruledAICount).toBe(1);
            expect(rowA?.OverallAgreedWithAICount).toBe(13);
            expect(rowA?.OverruleReasonCounts).toEqual([{ Category: 'Insufficient Evidence', Count: 1 }]);

            // Graph B: Policy class D32-blocked -> AutonomySuggestion false even with 100% agreement
            const rowB = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, GRAPH_READABLE_B));
            expect(rowB?.DecisionClass).toBe('Create Canon Concept:Policy');
            expect(rowB?.AutonomySuggestion).toBe(false);
            expect(CategorizeOverruleReason('Withdrawn by proposer')).toBe('Withdrawn');
            logSpy.mockRestore();
        });

        it('Finding 1054: matches canonical batch-runner agreement numbers and suggestions on identical data', async () => {
            const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
            const { viewer, provider } = createFleetViewComparisonFixture();

            const fleet = await BuildCanonFleetView(viewer, provider as IMetadataProvider);
            const rowA = fleet.Rows.find((r) => UUIDsEqual(r.GraphID, GRAPH_READABLE_A));
            const sharedHistory = await LoadCanonSettledAgreementHistory({
                GraphIDs: [GRAPH_READABLE_A, GRAPH_READABLE_B],
                ContextUser: viewer,
                Provider: provider as IMetadataProvider,
            });
            const runnerSummariesA = await AggregatePerGraphDecisionClassAgreement({
                GraphID: GRAPH_READABLE_A,
                ConfiguredClasses: sharedHistory.ClassesByGraph.Get(GRAPH_READABLE_A) ?? [],
                SettledProposals: sharedHistory.ProposalsByGraph.Get(GRAPH_READABLE_A) ?? [],
                HumanSettledRequestIds: sharedHistory.HumanSettledRequestIds,
                ConceptTypeById: sharedHistory.ConceptTypeById,
                Thresholds: sharedHistory.Thresholds,
                ContextUser: viewer,
                Provider: provider as IMetadataProvider,
            });
            expect(runnerSummariesA[0].DecisionCount).toBe(rowA?.DecisionCount);
            expect(runnerSummariesA[0].BlindDecisionCount).toBe(rowA?.BlindDecisionCount);
            expect(runnerSummariesA[0].BlindAgreedCount).toBe(rowA?.AgreedWithAICount);
            expect(runnerSummariesA[0].BlindOverruledCount).toBe(rowA?.OverruledAICount);
            expect(runnerSummariesA[0].Suggestion.ShouldSuggest).toBe(rowA?.AutonomySuggestion);
            logSpy.mockRestore();
        });

        it('Finding 1047: fails closed on failed MJ: AI Agent Requests read and when system user is unresolved', async () => {
            const viewer = makeUser(STEWARD_USER_ID);
            const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
            vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);

            const makeFleetProvider = (failRequests: boolean) =>
                new MockCanonMetadataProvider((params) => {
                    if (params.EntityName === 'MJ: Graphs') {
                        return makeOkResult([{ ID: GRAPH_READABLE_A, Name: 'Core Canon', GraphType: 'Canon', Status: 'Active' }]);
                    }
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        return makeOkResult([
                            {
                                ID: makeUuid('50000000', 1),
                                PrimaryScopeRecordID: GRAPH_READABLE_A,
                                ProposalType: 'Create Canon Concept',
                                AppliedGraphConceptID: CONCEPT_TERM_ID,
                                ProposedPayload: null,
                                ApprovalRequestID: makeUuid('70000001', 1),
                                PromotionRoute: 'Human',
                                Status: 'Applied',
                                AIReviewerDecision: 'Approve',
                                HumanOverruleReason: null,
                                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
                            },
                        ]);
                    }
                    if (params.EntityName === AGENT_REQUESTS_ENTITY && failRequests) {
                        return { ...makeOkResult([]), Success: false, ErrorMessage: 'DB timeout on requests' };
                    }
                    return makeOkResult([]);
                });

            await expect(BuildCanonFleetView(viewer, makeFleetProvider(true) as IMetadataProvider)).rejects.toThrow(
                /DB timeout on requests/i,
            );

            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
            await expect(BuildCanonFleetView(viewer, makeFleetProvider(false) as IMetadataProvider)).rejects.toThrow(
                /failed resolving MJ system user/i,
            );
            expect(logSpy).toHaveBeenCalled();
            logSpy.mockRestore();
        });
    });

    describe('D43 CheckDocumentSoleSourceApprovedConcepts (Findings 599 & 984)', () => {
        it('flags sole-source Approved concepts, ignores Proposed-only alternate edges, and tallies UnreadableAffectedConceptCount without leaking names', async () => {
            vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, gid) =>
                UUIDsEqual(gid, GRAPH_READABLE_A),
            );

            const provider = new MockCanonMetadataProvider((params, ctxUser) => {
                if (params.EntityName === 'MJ: Content Items') return makeOkResult([{ ID: DOC_SOLE_ID }]);
                if (params.EntityName === 'MJ: Content Item Chunks') return makeOkResult([{ ID: CHUNK_SOLE_ID }]);
                if (params.EntityName === 'MJ: Graph Edges') {
                    const filter = params.ExtraFilter ?? '';
                    const baseEdges = [
                        { ID: makeUuid('70000000', 1), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_SOLE_ID, TargetEntityID: ENTITY_CHUNK_ID, TargetEntity: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_SOLE_ID, Status: 'Approved' },
                        { ID: makeUuid('70000000', 2), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_MULTI_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_SOLE_ID, Status: 'Approved' },
                        { ID: makeUuid('70000000', 3), GraphID: GRAPH_SECRET, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_UNREADABLE_ID, TargetEntityID: ENTITY_CHUNK_ID, TargetEntity: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_SOLE_ID, Status: 'Approved' },
                        { ID: makeUuid('70000000', 4), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_PROPOSED_EDGE_ONLY_ID, TargetEntityID: ENTITY_CHUNK_ID, TargetEntity: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_SOLE_ID, Status: 'Approved' },
                    ];
                    if (filter.includes('TargetRecordID')) return makeOkResult(baseEdges);
                    return makeOkResult([
                        ...baseEdges,
                        // CONCEPT_MULTI_ID has another Approved edge -> skipped
                        { ID: makeUuid('70000000', 5), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_MULTI_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_OTHER_ID, Status: 'Approved' },
                        // CONCEPT_PROPOSED_EDGE_ONLY_ID only has a Proposed alternate edge -> NOT a live approved source (Finding 984)!
                        { ID: makeUuid('70000000', 6), GraphID: GRAPH_READABLE_A, EdgeType: 'SourcedFrom', SourceEntityID: ENTITY_CONCEPTS_ID, SourceEntity: 'MJ: Graph Concepts', SourceRecordID: CONCEPT_PROPOSED_EDGE_ONLY_ID, TargetEntityID: ENTITY_DOC_ID, TargetEntity: 'MJ: Content Items', TargetRecordID: DOC_OTHER_ID, Status: 'Proposed' },
                    ]);
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const isSys = Boolean(ctxUser && UUIDsEqual(ctxUser.ID, SYSTEM_USER_ID));
                    if (isSys) {
                        return makeOkResult([
                            { ID: CONCEPT_SOLE_ID, GraphID: GRAPH_READABLE_A, Status: 'Approved' },
                            { ID: CONCEPT_MULTI_ID, GraphID: GRAPH_READABLE_A, Status: 'Approved' },
                            { ID: CONCEPT_UNREADABLE_ID, GraphID: GRAPH_SECRET, Status: 'Approved' },
                            { ID: CONCEPT_PROPOSED_EDGE_ONLY_ID, GraphID: GRAPH_READABLE_A, Status: 'Approved' },
                        ]);
                    }
                    // Non-system read returns only readable graph concepts
                    return makeOkResult([
                        { ID: CONCEPT_SOLE_ID, Name: 'Renewal Grace Period', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Approved', ApprovalMode: 'Policy' },
                        { ID: CONCEPT_MULTI_ID, Name: 'Active Member Definition', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Approved', ApprovalMode: 'Person' },
                        { ID: CONCEPT_PROPOSED_EDGE_ONLY_ID, Name: 'Proposed Backup Only Term', GraphID: GRAPH_READABLE_A, Graph: 'Association Canon', Status: 'Approved', ApprovalMode: 'Person' },
                    ]);
                }
                return makeOkResult([]);
            });

            const warning = await CheckDocumentSoleSourceApprovedConcepts(
                SOURCE_SOLE_ID,
                'MJ: Content Sources',
                makeUser(STEWARD_USER_ID),
                provider as IMetadataProvider,
            );

            expect(warning.HasWarnings).toBe(true);
            expect(warning.AffectedConcepts.map((c) => c.ConceptID).sort()).toEqual(
                [CONCEPT_PROPOSED_EDGE_ONLY_ID, CONCEPT_SOLE_ID].sort(),
            );
            expect(warning.UnreadableAffectedConceptCount).toBe(1);
            expect(JSON.stringify(warning)).not.toContain(CONCEPT_UNREADABLE_ID);
            expect(warning.SummaryMessage).toContain('1 additional concept is in graphs you do not have access to view');
        });

        it('Finding 1057: logs and throws when MJ system user is unavailable instead of silently reporting 0 unreadable concepts', async () => {
            const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
            vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
            const provider = new MockCanonMetadataProvider(() => makeOkResult([]));

            await expect(
                CheckDocumentSoleSourceApprovedConcepts(
                    SOURCE_SOLE_ID,
                    'MJ: Content Sources',
                    makeUser(STEWARD_USER_ID),
                    provider as IMetadataProvider,
                ),
            ).rejects.toThrow(/Could not check Canon sole-source provenance fully/i);
            expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('MJ system user is unavailable'));
            logSpy.mockRestore();
        });
    });
});
