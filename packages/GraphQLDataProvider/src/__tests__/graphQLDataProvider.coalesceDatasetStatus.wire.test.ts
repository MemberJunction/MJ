import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { GraphQLWire } from './support/graphQLWire';
import {
    CreateWireTestProvider,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

function statusRow(name: string) {
    return { DatasetID: `id-${name}`, DatasetName: name, Success: true, Status: 'OK', LatestUpdateDate: null, EntityUpdateDates: null };
}

describe('GraphQLDataProvider dataset-status coalescing', () => {
    let provider: WireTestGraphQLProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    it('batches concurrent checks into one query and routes each result by dataset name', async () => {
        GraphQLWire.EnqueueResponse({ GetMultipleDatasetStatusByName: [statusRow('Beta'), statusRow('Alpha')] });

        const [alpha, beta, missing] = await Promise.all([
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Beta'),
            provider.GetDatasetStatusByName('Gamma'),
        ]);

        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastRequest.document).toContain('GetMultipleDatasetStatusByName');
        expect(alpha.DatasetID).toBe('id-Alpha');
        expect(beta.DatasetID).toBe('id-Beta');
        expect(missing).toMatchObject({ DatasetName: 'Gamma', Success: false, Status: 'Not found in batch response' });
    });

    it('falls back to one call per dataset when the batch fails, so each caller gets its own outcome', async () => {
        GraphQLWire.EnqueueError(new Error('batch failed'));
        const single = (_document: string, variables: Record<string, unknown> | null | undefined): unknown => {
            const name = variables?.['DatasetName'] as string;
            if (name === 'Broken') {
                throw new Error('broken dataset');
            }
            return { GetDatasetStatusByName: statusRow(name) };
        };
        GraphQLWire.EnqueueResponder(single);
        GraphQLWire.EnqueueResponder(single);

        const [ok, broken] = await Promise.allSettled([
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Broken'),
        ]);

        expect(GraphQLWire.Requests).toHaveLength(3);
        expect(ok.status).toBe('fulfilled');
        expect((ok as PromiseFulfilledResult<{ DatasetID: string }>).value.DatasetID).toBe('id-Alpha');
        expect(broken.status).toBe('rejected');
    });
});
