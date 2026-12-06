import { describe, it, expect, vi } from 'vitest';
import * as CoreModule from '@memberjunction/core';
import {
    CheckCanonDocumentSoleSourceWithLogging,
    GraphQLCanonStewardClient,
} from '../graphQLCanonStewardClient';
import type { GraphQLDataProvider } from '../graphQLDataProvider';

describe('GraphQLCanonStewardClient (Finding 1046)', () => {
    it('marshals GetReviewQueueGroups, BatchSettleReviewRequests, GetCanonFleetView, and CheckDocumentSoleSourceApprovedConcepts cleanly', async () => {
        const executeGQL = vi
            .fn()
            .mockResolvedValueOnce({
                CanonReviewQueueGroups: {
                    Success: true,
                    IsSuggestionOnly: true,
                    GroupingBasis: 'wording',
                    EffectiveEpsilon: 0.16,
                    EffectiveMinPoints: 2,
                    ItemsJSON: JSON.stringify([{ RequestID: 'r-1', ProposalID: 'p-1', GraphID: 'g-1', Title: 'Term 1', ProposalType: 'Add Synonym', ImpactLevel: 'Low', ConfidenceScore: 0.9, RequestedAt: '2026-12-01T00:00:00Z', CanApprove: true }]),
                    GroupsJSON: JSON.stringify([{ GroupID: 'grp-0', ClusterIndex: 0, Label: 'Add Synonym (2)', Color: 'var(--mj-brand-primary)', BatchEligible: true, ProposalTypeSummary: 'Add Synonym', HighestImpactLevel: 'Low', Items: [{ RequestID: 'r-1' }] }]),
                },
            })
            .mockResolvedValueOnce({
                CanonBatchSettleReviewRequests: {
                    Success: true,
                    TotalRequested: 1,
                    SucceededCount: 1,
                    FailedCount: 0,
                    MaxBatchSize: 50,
                    BatchSizeLimitReached: false,
                    ResultsJSON: JSON.stringify([{ RequestID: 'r-1', Succeeded: true, ErrorMessage: null, RecordedStatus: 'Approved' }]),
                },
            })
            .mockResolvedValueOnce({
                CanonFleetView: {
                    Success: true,
                    FleetViewJSON: JSON.stringify({ ViewerUserID: 'u-1', GeneratedAt: '2026-12-03T00:00:00Z', HistoryLimitPerGraph: 500, HistoryTruncated: false, TruncatedGraphNames: [], Graphs: [], Rows: [] }),
                },
            })
            .mockResolvedValueOnce({
                CanonCheckDocumentSoleSourceApprovedConcepts: {
                    Success: true,
                    HasWarnings: true,
                    UnreadableAffectedConceptCount: 1,
                    SummaryMessage: '1 unreadable concept',
                    AffectedConceptsJSON: JSON.stringify([]),
                },
            });

        const client = new GraphQLCanonStewardClient({ ExecuteGQL: executeGQL } as unknown as GraphQLDataProvider);

        const queueRes = await client.GetReviewQueueGroups({ GraphID: 'g-1', ImpactFilter: 'Low' });
        expect(queueRes.Success).toBe(true);
        expect(queueRes.GroupingBasis).toBe('wording');
        expect(queueRes.EffectiveEpsilon).toBe(0.16);
        expect(queueRes.Items).toHaveLength(1);
        expect(queueRes.Groups).toHaveLength(1);
        // Finding 1117: assert exact outbound GraphQL variables sent by the client
        expect(executeGQL).toHaveBeenNthCalledWith(1, expect.stringContaining('CanonReviewQueueGroups'), {
            input: { GraphID: 'g-1', ImpactFilter: 'Low' },
        });

        const settleRes = await client.BatchSettleReviewRequests({
            RequestIDs: ['r-1'],
            Decision: 'Approved',
            ItemOverruleReasons: { 'r-1': 'Confirmed' },
            ExtensionReason: 'More evidence needed',
        });
        expect(settleRes.Success).toBe(true);
        expect(settleRes.MaxBatchSize).toBe(50);
        expect(settleRes.Results[0].RecordedStatus).toBe('Approved');
        expect(executeGQL).toHaveBeenNthCalledWith(2, expect.stringContaining('CanonBatchSettleReviewRequests'), {
            input: {
                RequestIDs: ['r-1'],
                Decision: 'Approved',
                HumanOverruleReason: undefined,
                ItemOverruleReasonsJSON: JSON.stringify({ 'r-1': 'Confirmed' }),
                ExtensionReason: 'More evidence needed',
                ResponseText: undefined,
            },
        });

        const fleetRes = await client.GetCanonFleetView();
        expect(fleetRes.Success).toBe(true);
        expect(fleetRes.FleetView?.HistoryLimitPerGraph).toBe(500);

        const d43Res = await client.CheckDocumentSoleSourceApprovedConcepts('MJ: Content Items', 'item-1');
        expect(d43Res.Success).toBe(true);
        expect(d43Res.HasWarnings).toBe(true);
        expect(d43Res.UnreadableAffectedConceptCount).toBe(1);
        expect(executeGQL).toHaveBeenNthCalledWith(
            4,
            expect.stringContaining('CanonCheckDocumentSoleSourceApprovedConcepts'),
            { documentEntityName: 'MJ: Content Items', documentRecordId: 'item-1' },
        );
    });

    it('returns structured failure payloads on transport exceptions without throwing', async () => {
        const executeGQL = vi.fn().mockRejectedValue(new Error('Network offline'));
        const client = new GraphQLCanonStewardClient({ ExecuteGQL: executeGQL } as unknown as GraphQLDataProvider);

        const queueErr = await client.GetReviewQueueGroups();
        expect(queueErr.Success).toBe(false);
        expect(queueErr.ErrorMessage).toContain('Network offline');

        const d43Err = await client.CheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', 'src-1');
        expect(d43Err.Success).toBe(false);
        expect(d43Err.ErrorMessage).toContain('Network offline');
    });

    it('Finding 1177: CheckCanonDocumentSoleSourceWithLogging logs an error and returns structured failure when Provider is not a GraphQLDataProvider', async () => {
        const logErrorSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
        try {
            const nullProviderRes = await CheckCanonDocumentSoleSourceWithLogging({
                EntityName: 'MJ: Content Items',
                RecordID: 'item-null-prov',
                Provider: null,
            });
            expect(nullProviderRes.Success).toBe(false);
            expect(nullProviderRes.HasWarnings).toBe(false);
            expect(nullProviderRes.AffectedConcepts).toEqual([]);
            expect(nullProviderRes.ErrorMessage).toContain('GraphQL provider is unavailable');

            const nonGraphQlProvider = { Entities: [] } as unknown as CoreModule.IMetadataProvider;
            const nonGqlRes = await CheckCanonDocumentSoleSourceWithLogging({
                EntityName: 'MJ: Content Sources',
                RecordID: 'src-non-gql',
                Provider: nonGraphQlProvider,
            });
            expect(nonGqlRes.Success).toBe(false);
            expect(nonGqlRes.HasWarnings).toBe(false);
            expect(nonGqlRes.ErrorMessage).toContain('GraphQL provider is unavailable');
            expect(logErrorSpy).toHaveBeenCalledTimes(2);
            expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('item-null-prov'));
            expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('src-non-gql'));
        } finally {
            logErrorSpy.mockRestore();
        }
    });
});
