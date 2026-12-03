import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import * as CoreModule from '@memberjunction/core';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    AggregatePerGraphDecisionClassAgreement,
    CANON_FLEET_HISTORY_CAP_SETTING_KEY,
    CategorizeOverruleReason,
    DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH,
    ExtractConceptTypeFromPayload,
    LoadCanonSettledAgreementHistory,
    LoadHumanSettledRequestIds,
    ReadCanonFleetHistoryCapPerGraph,
    ResolveProposalConceptTypeName,
    type CanonicalAgreementProposalRow,
} from '../../graph/CanonAgreementStats';
import {
    BuildCaseInsensitiveUUIDInValues,
    ReadKnowledgeHubSettingsWithSystemAuthority,
} from '../../graph/CanonKnowledgeHubSettings';

const SYSTEM_USER = new UserInfo(undefined, {
    ID: '00000000-0000-4000-8000-000000000001',
    Name: 'System',
    Email: 'system@example.com',
    Type: 'Owner',
    UserRoles: [],
});
const VIEWER_USER = new UserInfo(undefined, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Viewer',
    Email: 'viewer@example.com',
    Type: 'User',
    UserRoles: [],
});
const GRAPH_ID = '22222222-2222-4222-8222-222222222222';
const CONCEPT_TERM_ID = '33333333-3333-4333-8333-333333333333';
const REQ_HUMAN_1 = '44444444-4444-4444-8444-444444444441';
const REQ_HUMAN_2 = '44444444-4444-4444-8444-444444444442';
const REQ_SYSTEM = '44444444-4444-4444-8444-444444444443';

function makeProvider(entities: string[] = [
    'MJ: Applications',
    'MJ: Application Settings',
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Decision Classes',
    'MJ: AI Agent Requests',
    'MJ: AI Agent Learning Cycle Proposals',
]): IMetadataProvider {
    const map = new Map(entities.map((name, idx) => [name, { ID: `eeeeeeee-eeee-4eee-8eee-00000000000${idx + 1}`, Name: name }]));
    return {
        EntityByName: (name: string) => map.get(name),
    } as unknown as IMetadataProvider;
}

describe('CanonAgreementStats & CanonKnowledgeHubSettings (Findings 979, 980, 981, 987, 1054, 1058, 1060)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    it('BuildCaseInsensitiveUUIDInValues expands valid UUIDs to lower+UPPER pairs and deduplicates', () => {
        const result = BuildCaseInsensitiveUUIDInValues([
            'AaBbCcDd-1111-4222-8333-444455556666',
            'aabbccdd-1111-4222-8333-444455556666',
            'non-uuid-key',
            '  ',
        ]);
        expect(result).toEqual([
            'aabbccdd-1111-4222-8333-444455556666',
            'AABBCCDD-1111-4222-8333-444455556666',
            'non-uuid-key',
        ]);
    });

    it('ExtractConceptTypeFromPayload and ResolveProposalConceptTypeName fall back to ProposedPayload for rejected proposals', () => {
        expect(ExtractConceptTypeFromPayload(JSON.stringify({ conceptType: 'Term' }))).toBe('Term');
        expect(ExtractConceptTypeFromPayload(JSON.stringify({ ConceptTypeName: 'Policy' }))).toBe('Policy');
        expect(ExtractConceptTypeFromPayload('not-json')).toBeNull();

        const byId = new UUIDMap<string>();
        byId.Set(CONCEPT_TERM_ID, 'Metric');
        expect(
            ResolveProposalConceptTypeName(
                { AppliedGraphConceptID: CONCEPT_TERM_ID, ProposedPayload: JSON.stringify({ conceptType: 'Term' }) },
                byId,
            ),
        ).toBe('Metric');
        expect(
            ResolveProposalConceptTypeName(
                { AppliedGraphConceptID: null, ProposedPayload: JSON.stringify({ conceptType: 'Term' }) },
                byId,
            ),
        ).toBe('Term');
    });

    it('ReadKnowledgeHubSettingsWithSystemAuthority queries as system user and logs fallbacks', async () => {
        const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        const runViewFn = vi.fn().mockImplementation(async (params: { EntityName: string }, user: UserInfo) => {
            expect(user.ID).toBe(SYSTEM_USER.ID);
            if (params.EntityName === 'MJ: Applications') {
                return { Success: true, Results: [{ ID: 'app-kh' }] };
            }
            return {
                Success: true,
                Results: [{ Name: CANON_FLEET_HISTORY_CAP_SETTING_KEY, Value: '8000' }],
            };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewFn } as unknown as RunView);

        // Finding 1058: admin-configured values above 5000 are honored without silent truncation
        const cap = await ReadCanonFleetHistoryCapPerGraph(VIEWER_USER, makeProvider());
        expect(cap).toBe(8000);
        expect(logSpy).not.toHaveBeenCalled();

        // Missing metadata logs an error and returns default
        const fallbackCap = await ReadCanonFleetHistoryCapPerGraph(VIEWER_USER, makeProvider([]));
        expect(fallbackCap).toBe(DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH);
        expect(logSpy).toHaveBeenCalled();
    });

    it('ReadKnowledgeHubSettingsWithSystemAuthority logs when system user resolution rejects', async () => {
        const logSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockRejectedValue(new Error('sys-user-down'));
        const runViewFn = vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'denied', Results: [] });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewFn } as unknown as RunView);

        const settings = await ReadKnowledgeHubSettingsWithSystemAuthority(['canon.test'], VIEWER_USER, makeProvider(), 'TestCaller');
        expect(settings.size).toBe(0);
        expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('sys-user-down'));
    });

    it('LoadHumanSettledRequestIds excludes system user and fails closed on missing metadata or errors', async () => {
        await expect(LoadHumanSettledRequestIds([REQ_HUMAN_1], VIEWER_USER, makeProvider([]))).rejects.toThrow(/metadata is unavailable/i);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: REQ_HUMAN_1, ResponseByUserID: VIEWER_USER.ID },
                    { ID: REQ_SYSTEM, ResponseByUserID: SYSTEM_USER.ID },
                ],
            }),
        } as unknown as RunView);
        const humanIds = await LoadHumanSettledRequestIds([REQ_HUMAN_1, REQ_SYSTEM], VIEWER_USER, makeProvider());
        expect(humanIds.Has(REQ_HUMAN_1)).toBe(true);
        expect(humanIds.Has(REQ_SYSTEM)).toBe(false);
    });

    it('LoadCanonSettledAgreementHistory & AggregatePerGraphDecisionClassAgreement count rejected Payload-typed proposals and exclude auto-promoted rows', async () => {
        const proposals: CanonicalAgreementProposalRow[] = [
            {
                ID: '55555555-5555-4555-8555-555555555551',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposalType: 'Create Canon Concept',
                AppliedGraphConceptID: CONCEPT_TERM_ID,
                ProposedPayload: null,
                ApprovalRequestID: REQ_HUMAN_1,
                PromotionRoute: 'Human',
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                HumanOverruleReason: null,
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            },
            {
                ID: '55555555-5555-4555-8555-555555555552',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposalType: 'Create Canon Concept',
                AppliedGraphConceptID: null,
                ProposedPayload: JSON.stringify({ conceptType: 'Term' }),
                ApprovalRequestID: REQ_HUMAN_2,
                PromotionRoute: 'Human',
                Status: 'Rejected',
                AIReviewerDecision: 'Approve',
                HumanOverruleReason: 'Insufficient evidence from draft source',
                ReviewBrief: JSON.stringify({ IsRecommendationHidden: true }),
            },
            {
                ID: '55555555-5555-4555-8555-555555555553',
                PrimaryScopeRecordID: GRAPH_ID,
                ProposalType: 'Create Canon Concept',
                AppliedGraphConceptID: CONCEPT_TERM_ID,
                ProposedPayload: null,
                ApprovalRequestID: null,
                PromotionRoute: 'Approved by Policy',
                Status: 'Applied',
                AIReviewerDecision: 'Approve',
                HumanOverruleReason: null,
                ReviewBrief: null,
            },
        ];

        const runViewFn = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Applications') return { Success: true, Results: [{ ID: 'app-kh' }] };
            if (params.EntityName === 'MJ: Application Settings') return { Success: true, Results: [] };
            if (params.EntityName === 'MJ: AI Agent Requests') {
                return {
                    Success: true,
                    Results: [
                        { ID: REQ_HUMAN_1, ResponseByUserID: VIEWER_USER.ID },
                        { ID: REQ_HUMAN_2, ResponseByUserID: VIEWER_USER.ID },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                return { Success: true, Results: [{ ID: CONCEPT_TERM_ID, ConceptType: 'Term' }] };
            }
            return { Success: true, Results: [] };
        });
        const runViewsFn = vi.fn().mockResolvedValue([
            { Success: true, Results: [{ ID: 'dc-1', GraphID: GRAPH_ID, DecisionClass: 'Create Canon Concept:Term', Mode: 'Review', LastChangedByUserID: null, LastChangedByUser: null, LastChangedAt: null }] },
            { Success: true, Results: proposals },
        ]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
            RunViews: runViewsFn,
        } as unknown as RunView);

        const provider = makeProvider();
        const history = await LoadCanonSettledAgreementHistory({
            GraphIDs: [GRAPH_ID],
            ContextUser: VIEWER_USER,
            Provider: provider,
        });
        expect(history.Thresholds).toEqual({ MinDecisionCount: 50, MinAgreementRate: 0.95 });
        expect(history.TruncatedGraphIds.Size).toBe(0);

        const summaries = await AggregatePerGraphDecisionClassAgreement({
            GraphID: GRAPH_ID,
            ConfiguredClasses: history.ClassesByGraph.Get(GRAPH_ID) ?? [],
            SettledProposals: history.ProposalsByGraph.Get(GRAPH_ID) ?? [],
            HumanSettledRequestIds: history.HumanSettledRequestIds,
            ConceptTypeById: history.ConceptTypeById,
            Thresholds: history.Thresholds,
            ContextUser: VIEWER_USER,
            Provider: provider,
        });
        expect(summaries).toHaveLength(1);
        expect(summaries[0].DecisionClass).toBe('Create Canon Concept:Term');
        expect(summaries[0].DecisionCount).toBe(2);
        expect(summaries[0].BlindDecisionCount).toBe(2);
        expect(summaries[0].BlindAgreedCount).toBe(1);
        expect(summaries[0].BlindOverruledCount).toBe(1);
        expect(summaries[0].OverruleReasonCounts).toEqual([{ Category: 'Insufficient Evidence', Count: 1 }]);
        expect(CategorizeOverruleReason('Policy bylaw conflict')).toBe('Authority / Policy Conflict');
        expect(typeof LogError).toBe('function');
    });
});
