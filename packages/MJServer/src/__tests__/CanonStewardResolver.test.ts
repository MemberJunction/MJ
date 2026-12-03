import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import * as ClusteringModule from '@memberjunction/clustering-engine';
import { CanonStewardResolver } from '../resolvers/CanonStewardResolver.js';
import type { AppContext } from '../types.js';

const MOCK_USER = new UserInfo(undefined, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Steward',
    Email: 'steward@example.com',
    Type: 'User',
    UserRoles: [],
});

function makeContext(): AppContext {
    return {
        userPayload: { userRecord: MOCK_USER } as AppContext['userPayload'],
        providers: [
            {
                provider: {} as never,
                type: 'Read-Write',
            },
        ],
    } as AppContext;
}

describe('CanonStewardResolver (Wave 5 Slice 5.4)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('runs CanonBatchSettleReviewRequests inside RunInClientCrudBoundary and returns all per-item results', async () => {
        let insideClientBoundary = false;
        vi.spyOn(ClusteringModule, 'BatchSettleReviewRequests').mockImplementation(async (ids) => {
            insideClientBoundary = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
            return {
                TotalRequested: ids.length,
                SucceededCount: 1,
                FailedCount: 2,
                Results: [
                    { RequestID: ids[0], Succeeded: true, ErrorMessage: null, RecordedStatus: 'Approved' },
                    { RequestID: ids[1], Succeeded: false, ErrorMessage: 'Error A', RecordedStatus: null },
                    { RequestID: ids[2], Succeeded: false, ErrorMessage: 'Error B', RecordedStatus: null },
                ],
            };
        });

        const resolver = new CanonStewardResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(MOCK_USER);

        const res = await resolver.CanonBatchSettleReviewRequests(
            { RequestIDs: ['r1', 'r2', 'r3'], Decision: 'Approved' },
            makeContext(),
        );

        expect(insideClientBoundary).toBe(true);
        expect(res.Success).toBe(false);
        expect(res.TotalRequested).toBe(3);
        expect(res.SucceededCount).toBe(1);
        expect(res.FailedCount).toBe(2);
        expect(res.ErrorMessage).toContain('Error A');
        expect(res.ErrorMessage).toContain('Error B');
    });

    it('delegates CanonReviewQueueGroups, CanonFleetView, and CanonCheckDocumentSoleSourceApprovedConcepts to @memberjunction/clustering-engine', async () => {
        vi.spyOn(ClusteringModule, 'LoadAndGroupCanonReviewQueue').mockResolvedValue({
            Groups: [],
            UngroupedItems: [],
            ClusterResult: { Clusters: [], Points: [], Metrics: { ClusterCount: 0, RecordCount: 0, OutlierCount: 0, SilhouetteScore: 0, ComputationTimeMs: 1 } },
            IsSuggestionOnly: true,
        });
        vi.spyOn(ClusteringModule, 'BuildCanonFleetView').mockResolvedValue({
            ViewerUserID: MOCK_USER.ID,
            GeneratedAt: new Date('2026-12-03T00:00:00Z'),
            HistoryLimitPerGraph: 500,
            HistoryTruncated: false,
            TruncatedGraphNames: [],
            Graphs: [],
            Rows: [],
        });
        vi.spyOn(ClusteringModule, 'CheckDocumentSoleSourceApprovedConcepts').mockResolvedValue({
            DocumentEntityName: 'MJ: Content Sources',
            DocumentRecordID: 'src-1',
            HasWarnings: true,
            AffectedConcepts: [
                {
                    ConceptID: 'c-1',
                    ConceptName: 'Grace Period',
                    GraphID: 'g-1',
                    GraphName: 'Core Canon',
                    ApprovalMode: 'Person',
                    WarningMessage: 'Sole source warning',
                },
            ],
            SummaryMessage: '1 approved concept',
        });

        const resolver = new CanonStewardResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(MOCK_USER);

        const groupsRes = await resolver.CanonReviewQueueGroups({ ImpactFilter: 'Low' }, makeContext());
        expect(groupsRes.Success).toBe(true);
        expect(groupsRes.IsSuggestionOnly).toBe(true);

        const fleetRes = await resolver.CanonFleetView(makeContext());
        expect(fleetRes.Success).toBe(true);
        expect(JSON.parse(fleetRes.FleetViewJSON).HistoryLimitPerGraph).toBe(500);

        const d43Res = await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', 'src-1', makeContext());
        expect(d43Res.Success).toBe(true);
        expect(d43Res.HasWarnings).toBe(true);
        expect(JSON.parse(d43Res.AffectedConceptsJSON)).toHaveLength(1);
    });
});
