import { describe, expect, it, vi } from 'vitest';
import { GraphQLDataProvider } from '../graphQLDataProvider';
import { DecodeDatasetItems } from '../datasetColumnar';

const data = {
    DatasetID: 'id', DatasetName: 'MJ_Metadata', Success: true,
    LatestUpdateDate: '2026-01-01T00:00:00.000Z', Status: 'ok', Results: '[]',
};

describe('catalog transport', () => {
    it('restores independent ordinary records and preserves literal sentinel strings and mixed items', () => {
        const rows = [[1, null], [2, '__MJ_COLUMNAR_OMITTED__']];
        const source = [
            { Code: 'A', Results: { Columns: ['ID', 'Flag'], Rows: rows } },
            { Code: 'B', Results: [{ Flag: false }, {}] },
        ];
        const items = DecodeDatasetItems(JSON.stringify(source));
        expect(items).toEqual([
            { Code: 'A', Results: [{ ID: 1, Flag: null }, { ID: 2, Flag: '__MJ_COLUMNAR_OMITTED__' }] },
            source[1],
        ]);
        expect(Object.keys(items[0].Results[0])).toEqual(['ID', 'Flag']);
        expect(items[0].Results[0]).not.toBe(items[0].Results[1]);
    });

    it('rejects malformed headers and partial rows', () => {
        expect(() => DecodeDatasetItems(JSON.stringify([{ Results: { Columns: ['ID'], Rows: [[{}]] } }]))).toThrow();
        for (const Columns of [['__proto__'], ['X', 'X'], ['X', 'Y'], [], [null]]) {
            expect(() => DecodeDatasetItems(JSON.stringify([{ Results: { Columns, Rows: [[0]] } }]))).toThrow();
        }
    });

    it('negotiates both catalog reads and leaves other datasets alone', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL').mockResolvedValue({ GetDatasetByName: data, GetDatasetItemsByCode: data });
        await provider.GetDatasetItemsByCode('MJ_Metadata', ['EntityFields']);
        await provider.GetDatasetByName('MJ_Metadata');
        await provider.GetDatasetByName('Custom');
        expect(request.mock.calls.map(([query]) => query.includes('WireFormat: "columnar"'))).toEqual([true, true, false]);
    });

    it('retries an older schema once and preserves item codes, filters and failures', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL')
            .mockRejectedValueOnce(new Error('Unknown argument "WireFormat" on field "Query.GetDatasetItemsByCode".'))
            .mockResolvedValue({ GetDatasetItemsByCode: data, GetDatasetByName: { ...data, Success: false, Status: 'restricted' } });
        const filters = [{ ItemCode: 'EntityFields', Filter: '1=1' }];
        const codes = ['EntityFields'];
        const pending = provider.GetDatasetItemsByCode('MJ_Metadata', codes, filters);
        codes[0] = 'Entities';
        filters[0].Filter = '1=0';
        const result = await pending;
        expect(result.Results).toEqual([]);
        expect(request.mock.calls[1][1]).toEqual({
            DatasetName: 'MJ_Metadata', ItemCodes: ['EntityFields'],
            ItemFilters: [{ ItemCode: 'EntityFields', Filter: '1=1' }],
        });
        expect((await provider.GetDatasetByName('MJ_Metadata')).Status).toBe('restricted');
        expect(request.mock.calls.map(([query]) => query.includes('WireFormat'))).toEqual([true, false, false]);
    });

    it('does not carry a schema retry or a completed response across a tenant change', async () => {
        const provider = new GraphQLDataProvider(true);
        provider.SetDynamicHeader('x-organization-id', 'a');
        const request = vi.spyOn(provider, 'ExecuteGQL')
            .mockRejectedValueOnce(new Error('Unknown argument "WireFormat" on field "Query.GetDatasetByName".'))
            .mockResolvedValue({ GetDatasetByName: data });
        const old = provider.GetDatasetByName('MJ_Metadata');
        provider.SetDynamicHeader('x-organization-id', 'b');
        await expect(old).rejects.toThrow(/context changed/);
        expect(request).toHaveBeenCalledTimes(1);
        const completed = provider.GetDatasetByName('MJ_Metadata');
        provider.RemoveDynamicHeader('x-organization-id');
        await expect(completed).rejects.toThrow(/context changed/);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('cancels a failed legacy retry when the provider context changed while it was in flight', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL')
            .mockRejectedValueOnce(new Error('Unknown argument "WireFormat" on field "Query.GetDatasetItemsByCode".'))
            .mockImplementationOnce(async () => {
                provider.SetDynamicHeader('x-organization-id', 'b');
                throw new Error('offline');
            });
        await expect(provider.GetDatasetItemsByCode('MJ_Metadata', ['EntityFields'])).rejects.toThrow(/context changed/);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('a forced metadata read asks the server to bypass its caches; ordinary and other-dataset reads do not', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL').mockResolvedValue({ GetDatasetByName: data });
        await provider.GetDatasetByName('MJ_Metadata');
        await provider.GetDatasetByName('MJ_Metadata', undefined, undefined, undefined, true);
        await provider.GetDatasetByName('Custom', undefined, undefined, undefined, true);
        expect(request.mock.calls.map(([query]) => query.includes('BypassCache: true'))).toEqual([false, true, false]);
    });

    it('an older server that rejects BypassCache is asked again without it, keeping the wire format', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL')
            .mockRejectedValueOnce(new Error('Unknown argument "BypassCache" on field "Query.GetDatasetByName".'))
            .mockResolvedValue({ GetDatasetByName: data });
        const result = await provider.GetDatasetByName('MJ_Metadata', undefined, undefined, undefined, true);
        expect(result.Success).toBe(true);
        expect(request.mock.calls.map(([query]) => [query.includes('BypassCache'), query.includes('WireFormat: "columnar"')]))
            .toEqual([[true, true], [false, true]]);
        await provider.GetDatasetByName('MJ_Metadata', undefined, undefined, undefined, true);
        expect(request.mock.calls[2][0].includes('BypassCache')).toBe(false);
    });

    it('a server that knows neither argument is asked once more with neither', async () => {
        const provider = new GraphQLDataProvider(true);
        const rejection = Object.assign(new Error('GraphQL validation failed'), {
            response: { errors: [
                { message: 'Unknown argument "WireFormat" on field "Query.GetDatasetByName".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } },
                { message: 'Unknown argument "BypassCache" on field "Query.GetDatasetByName".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } },
            ] },
        });
        const request = vi.spyOn(provider, 'ExecuteGQL').mockRejectedValueOnce(rejection).mockResolvedValue({ GetDatasetByName: data });
        await provider.GetDatasetByName('MJ_Metadata', undefined, undefined, undefined, true);
        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls[1][0]).not.toMatch(/BypassCache|WireFormat/);
    });

    it('does not retry unrelated failures', async () => {
        const provider = new GraphQLDataProvider(true);
        const request = vi.spyOn(provider, 'ExecuteGQL').mockRejectedValue(new Error('dataset failed'));
        await expect(provider.GetDatasetByName('MJ_Metadata')).rejects.toThrow('dataset failed');
        expect(request).toHaveBeenCalledTimes(1);
    });
});
