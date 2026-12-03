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

function makeContext(apiKeyHash?: string): AppContext {
    return {
        userPayload: { userRecord: MOCK_USER, ...(apiKeyHash ? { apiKeyHash } : {}) } as AppContext['userPayload'],
        providers: [
            {
                provider: {} as never,
                type: 'Read-Write',
            },
        ],
    } as AppContext;
}

describe('CanonStewardResolver (Wave 5 Slice 5.4, Findings 977, 984, 985)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 977: refuses API-key callers on CanonBatchSettleReviewRequests (Frozen Test 12) and runs CheckAPIKeyScopeAuthorization on all read operations', async () => {
        const resolver = new CanonStewardResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(MOCK_USER);
        const scopeSpy = vi
            .spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: (s: string, r: string, u: unknown) => Promise<void> }, 'CheckAPIKeyScopeAuthorization')
            .mockResolvedValue(undefined);
        const batchSpy = vi.spyOn(ClusteringModule, 'BatchSettleReviewRequests');

        // API key caller MUST be refused before entering RunInClientCrudBoundary or calling BatchSettleReviewRequests
        const apiKeyRes = await resolver.CanonBatchSettleReviewRequests(
            { RequestIDs: ['11111111-1111-4111-8111-111111111112'], Decision: 'Approved' },
            makeContext('sha256-api-key-hash'),
        );
        expect(apiKeyRes.Success).toBe(false);
        expect(apiKeyRes.ErrorMessage).toContain('API key callers are refused');
        expect(batchSpy).not.toHaveBeenCalled();

        // Read operations invoke CheckAPIKeyScopeAuthorization('view:run', ...)
        vi.spyOn(ClusteringModule, 'LoadAndGroupCanonReviewQueue').mockResolvedValue({
            Items: [],
            Groups: [],
            UngroupedItems: [],
            ClusterResult: { Clusters: [], Points: [], Metrics: { ClusterCount: 0, RecordCount: 0, OutlierCount: 0, SilhouetteScore: 0, ComputationTimeMs: 1 } },
            EffectiveEpsilon: 0.16,
            EffectiveMinPoints: 2,
            GroupingBasis: 'wording',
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
            UnreadableAffectedConceptCount: 2,
            AffectedConcepts: [],
            SummaryMessage: '2 unreadable concepts',
        });

        await resolver.CanonReviewQueueGroups({ ImpactFilter: 'Low' }, makeContext('sha256-read-key'));
        await resolver.CanonFleetView(makeContext('sha256-read-key'));
        await resolver.CanonCheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', 'src-1', makeContext('sha256-read-key'));

        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: AI Agent Requests', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: AI Agent Learning Cycle Proposals', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: Graphs', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: Graph Decision Classes', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: Graph Concepts', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: Graph Edges', expect.anything());
        expect(scopeSpy).toHaveBeenCalledWith('view:run', 'MJ: Content Sources', expect.anything());
    });

    it('Finding 985: rejects invalid ImpactFilter explicitly and returns compact A53/A54/984 payloads inside RunInClientCrudBoundary', async () => {
        const resolver = new CanonStewardResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(MOCK_USER);

        const badImpact = await resolver.CanonReviewQueueGroups({ ImpactFilter: 'BogusLevel' }, makeContext());
        expect(badImpact.Success).toBe(false);
        expect(badImpact.ErrorMessage).toContain("Unsupported ImpactFilter 'BogusLevel'");

        let insideClientBoundary = false;
        let capturedItemReasons: Readonly<Record<string, string>> | undefined;
        vi.spyOn(ClusteringModule, 'BatchSettleReviewRequests').mockImplementation(async (ids, _decision, _user, _prov, opts) => {
            insideClientBoundary = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
            capturedItemReasons = opts?.ItemOverruleReasons;
            return {
                TotalRequested: ids.length,
                SucceededCount: 1,
                FailedCount: 2,
                MaxBatchSize: 50,
                BatchSizeLimitReached: false,
                Results: [
                    { RequestID: ids[0], Succeeded: true, ErrorMessage: null, RecordedStatus: 'Approved' },
                    { RequestID: ids[1], Succeeded: false, ErrorMessage: 'Error A', RecordedStatus: null },
                    { RequestID: ids[2], Succeeded: false, ErrorMessage: 'Error B', RecordedStatus: null },
                ],
            };
        });

        const res = await resolver.CanonBatchSettleReviewRequests(
            {
                RequestIDs: ['r1', 'r2', 'r3'],
                Decision: 'Approved',
                ItemOverruleReasonsJSON: JSON.stringify({ r1: 'Steward verified' }),
            },
            makeContext(),
        );

        expect(insideClientBoundary).toBe(true);
        expect(capturedItemReasons).toEqual({ r1: 'Steward verified' });
        expect(res.Success).toBe(false);
        expect(res.MaxBatchSize).toBe(50);
        expect(res.BatchSizeLimitReached).toBe(false);
        expect(res.ErrorMessage).toContain('Error A');
        expect(res.ErrorMessage).toContain('Error B');
    });
});
