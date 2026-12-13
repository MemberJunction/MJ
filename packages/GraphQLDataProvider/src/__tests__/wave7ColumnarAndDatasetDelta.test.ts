import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { DeserializeColumnarRows, COLUMNAR_OMITTED_SENTINEL } from '../columnarWireFormat';
import { GraphQLWire } from './support/graphQLWire';
import {
    BuildCustomerEntityInfo,
    CreateWireTestProvider,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

describe('Wave 7 GraphQLDataProvider — Columnar Decoding & Dataset Item Delta', () => {
    let provider: WireTestGraphQLProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
        provider.RegisterTestEntity(BuildCustomerEntityInfo());
    });

    afterEach(() => {
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    describe('DeserializeColumnarRows', () => {
        it('reconstructs row objects faithfully, preserves null vs FLS-omitted keys, and handles empty sets', () => {
            const columns = ['ID', 'Name', 'Age', 'Active', 'DeletedAt', 'SecretField'];
            const tuples = [
                ['id-1', 'Alice', 32, true, null, 'top-secret'],
                ['id-2', 'Bob', 45, false, null, COLUMNAR_OMITTED_SENTINEL],
            ];
            const rows = DeserializeColumnarRows(columns, JSON.stringify(tuples));
            expect(rows).toHaveLength(2);
            expect(rows[0]).toEqual({
                ID: 'id-1',
                Name: 'Alice',
                Age: 32,
                Active: true,
                DeletedAt: null,
                SecretField: 'top-secret',
            });
            expect(rows[1]).toEqual({
                ID: 'id-2',
                Name: 'Bob',
                Age: 45,
                Active: false,
                DeletedAt: null,
            });
            expect(Object.prototype.hasOwnProperty.call(rows[1], 'SecretField')).toBe(false);
            expect(DeserializeColumnarRows(columns, '[]')).toEqual([]);
            expect(DeserializeColumnarRows([], '[]')).toEqual([]);
        });
    });

    describe('GetDatasetItemsByCode', () => {
        it('sends GetDatasetItemsByCode with requested itemCodes and deserializes JSON results', async () => {
            GraphQLWire.EnqueueResponse({
                GetDatasetItemsByCode: {
                    DatasetID: 'ds-1',
                    DatasetName: 'MJ_Metadata',
                    Success: true,
                    Status: 'Success',
                    LatestUpdateDate: '2026-12-09T11:00:00.000Z',
                    Results: JSON.stringify([
                        {
                            Code: 'Entities',
                            EntityName: 'MJ: Entities',
                            EntityID: 'ent-1',
                            Results: [{ ID: 'e1', Name: 'MJ: Users' }],
                            LatestUpdateDate: '2026-12-09T11:00:00.000Z',
                            Status: 'Success',
                            Success: true,
                        },
                    ]),
                },
            });

            const res = await provider.GetDatasetItemsByCode('MJ_Metadata', ['Entities']);
            expect(GraphQLWire.Requests).toHaveLength(1);
            expect(GraphQLWire.LastRequest.document).toContain('GetDatasetItemsByCode');
            expect(GraphQLWire.LastRequest.variables).toEqual({
                DatasetName: 'MJ_Metadata',
                ItemCodes: ['Entities'],
                ItemFilters: undefined,
            });
            expect(res.Success).toBe(true);
            expect(res.Results).toHaveLength(1);
            expect(res.Results[0].Code).toBe('Entities');
            expect(res.Results[0].Results).toEqual([{ ID: 'e1', Name: 'MJ: Users' }]);
        });
    });
});
