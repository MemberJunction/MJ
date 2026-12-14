import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalCacheManager, type DatasetItemResultType } from '@memberjunction/core';
import { ColumnarMemo } from '../generic/columnarMemo.js';
import { ConfigureColumnarMemo } from '../generic/columnarWireFormat.js';
import { DatasetResolverBase } from '../resolvers/DatasetResolver.js';

class TestResolver extends DatasetResolverBase {
    public encode(items: DatasetItemResultType[]): string {
        return this.SerializeDatasetItems(items);
    }
}

function fixture() {
    const at = new Date('2026-10-17T00:00:00.453Z');
    const rows = [{ ID: 'one', Name: 'a"b\\c', Updated: at }];
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    const item: DatasetItemResultType = {
        EntityID: 'id', EntityName: 'Name', Code: 'A', Results: rows, LatestUpdateDate: new Date(0), Success: true,
    };
    return { at, rows, item };
}

describe('protected dataset body reuse', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        ConfigureColumnarMemo(0);
    });

    it('reuses the protected rows on a normal success and binds current envelope data each time', () => {
        const resolver = new TestResolver();
        ConfigureColumnarMemo(1);
        const { item, at } = fixture();
        const admitted = vi.spyOn(ColumnarMemo.prototype, 'Reserve');
        for (let i = 0; i < 3; i++) {
            expect(resolver.encode([item])).toBe(JSON.stringify([item]));
        }
        expect(admitted).toHaveBeenCalledTimes(1);
        const changed = { ...item, EntityID: 'new', EntityName: 'Other', Code: '"𝄞', LatestUpdateDate: new Date(30) };
        const lifted = [changed, item, { ...item, Success: false, Status: 'changed' }, { ...item, Results: [{ ID: 'one' }] }];
        expect(resolver.encode(lifted)).toBe(JSON.stringify(lifted));
        at.setTime(7);
        expect(resolver.encode([item])).toBe(JSON.stringify([item]));
    });

    it('evicts dataset entries on a shared budget rotation and rejects an oversized body', () => {
        const { rows } = fixture();
        const body = JSON.stringify(rows);
        const bytes = 256 + 2 * body.length + 32; // array entry, UTF-16 data and one mutable Date
        const memo = new ColumnarMemo(bytes);
        const tiny = new ColumnarMemo(bytes - 1);
        const reserve = vi.spyOn(memo, 'Reserve');
        const tooSmall = vi.spyOn(tiny, 'Reserve');
        for (let n = 0; n < 3; n++) {
            expect(tiny.GetOrEncodeDataset(rows)).toBe(body);
            expect(memo.GetOrEncodeDataset(rows)).toBe(body);
        }
        expect(reserve).toHaveBeenCalledTimes(1);
        expect(memo.Reserve(1)).toBe(true);
        for (let n = 0; n < 3; n++) expect(memo.GetOrEncodeDataset(rows)).toBe(body);
        expect(reserve).toHaveBeenCalledTimes(3);
        expect(tooSmall).not.toHaveBeenCalled();
    });

    it('does not let serialization of custom arrays or fields bypass the JSON protocol', () => {
        ConfigureColumnarMemo(1);
        const { item, rows } = fixture();
        const custom = Object.assign([{ ID: 'two' }], { toJSON: (key: string) => [{ Label: key }] });
        LocalCacheManager.FreezeSharedCachePayload({ results: custom });
        const getter = vi.fn(() => rows);
        const withGetter = Object.defineProperty({ ...item }, 'Results', { get: getter, enumerable: true });
        const variants = [withGetter, { ...item, Results: custom }, { ...item, LatestUpdateDate: new Date(NaN) }];
        const resolver = new TestResolver();
        for (let i = 0; i < 3; i++) expect(resolver.encode(variants)).toBe(JSON.stringify(variants));
        expect(getter).toHaveBeenCalledTimes(6);
    });

    it('does not admit shallow, nested, projected, custom or disabled data', () => {
        const resolver = new TestResolver();
        const { item, rows } = fixture();
        const shallow = [{ ID: 1 }];
        Object.freeze(shallow);
        const nested = [{ ID: 2, payload: { changed: true } }];
        LocalCacheManager.FreezeSharedCachePayload({ results: nested });
        const admitted = vi.spyOn(ColumnarMemo.prototype, 'Reserve');
        resolver.encode([item]);
        resolver.encode([item]);
        ConfigureColumnarMemo(1);
        const extra = { ...item, toJSON: () => ({ Label: 'custom' }) };
        const projected = { ...item, Results: rows.map(row => ({ ID: row.ID })) };
        const order = { Code: item.Code, EntityID: item.EntityID, EntityName: item.EntityName, Results: rows,
            LatestUpdateDate: item.LatestUpdateDate, Success: true };
        const items = [extra, order, projected, { ...item, Results: nested }, { ...item, Results: shallow }];
        for (let i = 0; i < 4; i++) {
            shallow[0].ID++;
            expect(resolver.encode(items)).toBe(JSON.stringify(items));
        }
        expect(admitted).not.toHaveBeenCalled();
    });
});
