import { describe, it, expect, vi } from 'vitest';
import { GraphQLDataProvider } from '../graphQLDataProvider';

describe('GraphQLDataProvider — OrderBy forwarding & rolling-deploy safety (MJ#8310)', () => {
    function makeProvider() {
        const provider = new GraphQLDataProvider();
        const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
        vi.spyOn(provider, 'ExecuteGQL').mockImplementation(async (query: string, variables?: Record<string, unknown>) => {
            calls.push({ query, variables: variables ?? {} });
            return {
                GetQueryData: { QueryID: 'q-1', QueryName: 'Q1', Success: true, Results: '[]', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' },
                GetQueryDataByName: { QueryID: 'q-1', QueryName: 'Q1', Success: true, Results: '[]', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' },
                ExecuteAdhocQuery: { QueryID: '', QueryName: 'Ad-Hoc Query', Success: true, Results: '[]', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' },
                RunQueries: [{ QueryID: 'q-1', QueryName: 'Q1', Success: true, Results: '[]', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' }],
            };
        });
        return { provider, calls };
    }

    it('omits $OrderBy from GraphQL queries when OrderBy is absent/empty (rolling-deploy safe)', async () => {
        const { provider, calls } = makeProvider();
        await provider.RunQueryByID('q-1', undefined, undefined, undefined, undefined, 25, 0);
        await provider.RunQueryByName('Q1', undefined, undefined, undefined, undefined, 25, 0, undefined, undefined, []);

        expect(calls).toHaveLength(2);
        expect(calls[0].query).not.toContain('RunQueryOrderByInput');
        expect(calls[0].variables).not.toHaveProperty('OrderBy');
        expect(calls[1].query).not.toContain('RunQueryOrderByInput');
        expect(calls[1].variables).not.toHaveProperty('OrderBy');
    });

    it('emits $OrderBy: [RunQueryOrderByInput!] and forwards OrderBy on RunQueryByID, RunQueryByName, batch, and ad-hoc', async () => {
        const { provider, calls } = makeProvider();
        const orderBy = [{ Field: 'Name', Direction: 'DESC' as const }];

        await provider.RunQueryByID('q-1', undefined, undefined, undefined, undefined, 25, 0, undefined, undefined, orderBy);
        await provider.RunQueryByName('Q1', undefined, undefined, undefined, undefined, 25, 0, undefined, undefined, orderBy);
        await provider.RunQueries([{ QueryID: 'q-1', MaxRows: 10, StartRow: 0, OrderBy: orderBy }]);
        await provider.RunQuery({ SQL: 'SELECT ID, Name FROM vwA', OrderBy: orderBy });

        expect(calls).toHaveLength(4);
        expect(calls[0].query).toContain('$OrderBy: [RunQueryOrderByInput!]');
        expect(calls[0].variables.OrderBy).toEqual(orderBy);
        expect(calls[1].query).toContain('$OrderBy: [RunQueryOrderByInput!]');
        expect(calls[1].variables.OrderBy).toEqual(orderBy);
        expect((calls[2].variables.input as Array<Record<string, unknown>>)[0].OrderBy).toEqual(orderBy);
        expect((calls[3].variables.input as Record<string, unknown>).OrderBy).toEqual(orderBy);
    });
});
