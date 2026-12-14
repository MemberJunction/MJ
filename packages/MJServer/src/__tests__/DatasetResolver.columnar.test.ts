import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { LocalCacheManager, type DatasetItemResultType } from '@memberjunction/core';
import { DatasetResolverBase } from '../resolvers/DatasetResolver.js';
import { SerializeDenseDatasetRows } from '../generic/datasetColumnar.js';

class CatalogResolver extends DatasetResolverBase {
    public encode(items: DatasetItemResultType[], compact = true): string {
        return this.SerializeDatasetItems(items, compact);
    }
}

function datasetItem(rows: object[]): DatasetItemResultType {
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    return { EntityID: 'id', EntityName: 'MJ: Entity Fields', Code: 'EntityFields', Results: rows, LatestUpdateDate: new Date(0), Success: true };
}

describe('dense, protected metadata rows', () => {
    it('accepts only an explicit opt-in and reads current values and headers on every call', () => {
        const resolver = new CatalogResolver();
        const at = Object.defineProperty(new Date(0), 'nanosecondsDelta', { value: 0.0001 });
        const dense = datasetItem([{ ID: 1, Flag: null, Updated: at }, { ID: 2, Flag: true, Updated: at }]);
        const sparse = datasetItem([{ ID: 3 }, { ID: 4, Flag: false }]);
        const legacy = [dense, sparse];
        expect(resolver.encode(legacy, false)).toBe(JSON.stringify(legacy));
        for (const t of [0, 1, 78]) {
            at.setTime(t);
            dense.Code = 'Item' + t;
            const rows = { Columns: ['ID', 'Flag', 'Updated'], Rows: [[1, null, at], [2, true, at]] };
            expect(resolver.encode(legacy)).toBe(JSON.stringify([{ ...dense, Results: rows }, sparse]));
        }
        const masked = datasetItem([{ ID: 1 }, { ID: 2 }]);
        expect(resolver.encode([masked])).not.toContain('Updated');
    });

    it('does not change key order, omit undefined fields by accident, or opt in custom items', () => {
        const resolver = new CatalogResolver();
        const a = { X: 1, Y: 2 };
        const ordinary = datasetItem([a, a]);
        const custom = Object.defineProperty(new Date(0), Symbol.toPrimitive, { value: () => NaN });
        const items = [
            datasetItem([a, { Y: 3, X: 4 }]), datasetItem([a, { X: 1, Y: undefined }]),
            datasetItem([a, { X: 3, Y: [1] }]), datasetItem([a, { X: 3, Y: Buffer.from('x') }]),
            datasetItem([{ D: custom }, { D: custom }]),
            datasetItem([{ constructor: 1 }, { constructor: 2 }]),
            datasetItem([{ toJSON: () => 'changed' }, a]),
            datasetItem([a]), datasetItem([]), { ...ordinary, Status: 'custom' },
            { ...ordinary, Success: false }, { ...ordinary, Results: [a, a] },
        ];
        expect(resolver.encode(items)).toBe(JSON.stringify(items));
    });

    it('never evaluates an accessor or treats a sparse array as dense', () => {
        const get = vi.fn(() => 1);
        const getter = Object.freeze({ get X() { return get(); } });
        const first = Object.freeze({ X: 1 });
        const rows = [first, first];
        Object.defineProperty(rows, 1, { get });
        expect(SerializeDenseDatasetRows(Object.freeze([first, getter]))).toBeUndefined();
        expect(SerializeDenseDatasetRows(Object.freeze(rows))).toBeUndefined();
        expect(SerializeDenseDatasetRows(Object.freeze(new Array<typeof first>(2)))).toBeUndefined();
        expect(get).not.toHaveBeenCalled();
    });
});
