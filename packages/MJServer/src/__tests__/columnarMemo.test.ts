import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EntityInfo, InMemoryLocalStorageProvider, LocalCacheManager } from '@memberjunction/core';
import { ColumnarMemo } from '../generic/columnarMemo.js';
import { COLUMNAR_OMITTED_SENTINEL, ConfigureColumnarMemo, SerializeRowsColumnar } from '../generic/columnarWireFormat.js';

const cache = LocalCacheManager.Instance;
const entity = (key: string, type = 'int') => new EntityInfo({
    Name: 'MJ: Entity Fields',
    EntityFields: [{ Name: key, Type: type, IsPrimaryKey: true }]
});

async function cacheRows<T extends object>(rows: T[]): Promise<T[]> {
    await cache.SetRunViewResult('test-result', { EntityName: 'MJ: Entity Fields' }, rows, '2026-01-01T00:00:00Z');
    expect(LocalCacheManager.IsFullyFrozenResultArray(rows)).toBe(true);
    return rows;
}

describe('SerializeRowsColumnar on a shared L1 result', () => {
    beforeAll(async () => {
        ConfigureColumnarMemo(1);
        await cache.Initialize(new InMemoryLocalStorageProvider(), { enabled: true, evictionSweepIntervalMs: 0 });
    });

    afterAll(async () => {
        ConfigureColumnarMemo(0);
        await cache.ClearAll();
    });

    it('reuses only the encoded tuples and returns fresh metadata for each caller', async () => {
        const rows = await cacheRows([{ ID: 1, Name: 'one', Empty: undefined, Visible: false, Parent: null }]);
        const first = entity('ID');
        const next = entity('name');
        const initial = SerializeRowsColumnar(rows, 'a', first);
        const repeated = SerializeRowsColumnar(rows, 'a', first);
        expect(repeated).toEqual(initial);
        expect(repeated.PrimaryKeyColumnIndices).toEqual([0]);
        repeated.Columns.length = 0;
        repeated.PrimaryKeyColumnIndices.push(2);
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            const hit = SerializeRowsColumnar(rows, 'b', next);
            expect(encode).not.toHaveBeenCalled();
            expect(hit).toEqual({ ...initial, EntityID: 'b', PrimaryKeyColumnIndices: [1] });
            hit.Columns.pop();
            expect(SerializeRowsColumnar(rows, null, null).Columns).toEqual(initial.Columns);
        } finally {
            encode.mockRestore();
        }
    });

    it('rechecks a frozen Date after its internal timestamp changes', async () => {
        const when = new Date('2026-01-01T00:00:00Z');
        // Tedious attaches the SQL sub-millisecond remainder as a non-enumerable data property.
        Object.defineProperty(when, 'nanosecondsDelta', { value: 0.0001 });
        const rows = await cacheRows([{ When: when }]);
        const read = () => SerializeRowsColumnar(rows, null, null).RowsJSON;
        expect(read()).toEqual(read());
        expect(Object.isFrozen(when)).toBe(true);
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            read();
            expect(encode).not.toHaveBeenCalled();
        } finally {
            encode.mockRestore();
        }
        when.setUTCFullYear(2027);
        expect(read()).toBe('[["2027-01-01T00:00:00.000Z"]]');
        when.setTime(NaN);
        expect(read()).toBe('[[null]]');
    });

    it('bypasses dates with custom serialization', async () => {
        let output = 'original';
        const when = new Date();
        Object.defineProperty(when, 'toJSON', { value: () => output });
        const rows = await cacheRows([{ When: when }]);
        const read = () => SerializeRowsColumnar(rows, null, null).RowsJSON;
        expect(read()).toBe(read());
        output = 'changed';
        expect(read()).toBe('[["changed"]]');
    });

    it('does not carry a field across a projection, a newly cached result or a sparse row', async () => {
        const all = await cacheRows([{ ID: 1, Notes: 'withheld' }]);
        for (let i = 0; i < 3; i++) SerializeRowsColumnar(all, 'a', null);
        const projected = all.map(({ ID }) => ({ ID }));
        expect(SerializeRowsColumnar(projected, 'a', null).RowsJSON).toBe('[[1]]');
        const replacement = await cacheRows([{ ID: 1, Notes: 'new' }, { ID: 2 }]);
        for (let i = 0; i < 3; i++) {
            expect(SerializeRowsColumnar(replacement, 'a', null).RowsJSON)
                .toBe(`[[1,"new"],[2,"${COLUMNAR_OMITTED_SENTINEL}"]]`);
        }
    });

    it('bypasses mutable rows, shallow freezes, getters and nested objects with custom serialization', async () => {
        const row = { Quantity: 1 };
        const shallow = Object.freeze([row]);
        let count = 0;
        const accessors = await cacheRows([{ get Quantity() { return ++count; } }]);
        const nested = await cacheRows([{ Quantity: { toJSON: () => row.Quantity } }]);
        count = 0;
        for (let n = 1; n <= 4; n++) {
            row.Quantity = n;
            for (const rows of [shallow, accessors, nested]) {
                expect(SerializeRowsColumnar(rows, null, null).RowsJSON).toBe(`[[${n}]]`);
            }
        }
    });

    it('observes changes to binary cells with or without binary metadata', async () => {
        const bytes = new Uint8Array([1, 2]);
        const rows = await cacheRows([{ Data: bytes }]);
        const binary = entity('Data', 'varbinary');
        for (const info of [null, binary]) {
            const read = () => SerializeRowsColumnar(rows, null, info).RowsJSON;
            const first = read();
            expect(read()).toBe(first);
            bytes[0]++;
            expect(read()).not.toBe(first);
        }
    });

    it('honors a zero budget and retires old entries when a new body fills the allowance', async () => {
        const first = await cacheRows([{ ID: 1 }]);
        const second = await cacheRows([{ ID: 2 }]);
        const disabled = new ColumnarMemo(0);
        const bounded = new ColumnarMemo(1024);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: 'x'.repeat(250) }));
        for (let i = 0; i < 3; i++) disabled.GetOrEncode(first, encode);
        expect(encode).toHaveBeenCalledTimes(3);
        encode.mockClear();
        for (const rows of [first, second]) {
            for (let i = 0; i < 3; i++) bounded.GetOrEncode(rows, encode);
        }
        expect(encode).toHaveBeenCalledTimes(4);
        bounded.GetOrEncode(first, encode);
        expect(encode).toHaveBeenCalledTimes(5);
    });

    it('skips a payload larger than the configured per-worker allowance', async () => {
        const rows = await cacheRows([{ Text: 'x'.repeat(1024 * 1024) }]);
        const read = () => SerializeRowsColumnar(rows, null, null);
        read();
        read();
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            read();
            expect(encode).toHaveBeenCalled();
        } finally {
            encode.mockRestore();
        }
    });
});
