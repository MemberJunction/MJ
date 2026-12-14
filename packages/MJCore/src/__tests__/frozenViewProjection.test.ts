import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrozenViewProjection } from '../generic/frozenViewProjection';
import { LocalCacheManager } from '../generic/localCacheManager';

function reusable(rows: Record<string, unknown>[], fields: string[]): boolean {
    return FrozenViewProjection.Find(rows, fields) === rows;
}

afterEach(() => FrozenViewProjection.Configure());

function eligible(rows: Record<string, unknown>[], fields = ['ID', 'Name']): boolean {
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    return reusable(rows, fields);
}

describe('Exhaustive wire projection on cache hits', () => {
    it('requires the exact cache-owned array and rechecks the field set every time', () => {
        const rows = [{ ID: 'one', Name: 'A' }, { Name: 'B', ID: 'two' }];
        expect(reusable(rows, ['ID', 'Name'])).toBe(false);
        expect(eligible(rows, [' name ', 'id'])).toBe(true);
        expect(reusable(rows, ['Name', 'Other'])).toBe(false);
        expect(reusable(rows, ['Name', 'name'])).toBe(false);
        expect(reusable(rows, ['Name', 'ID'])).toBe(true);
        const copy = [...rows];
        Object.freeze(copy);
        expect(reusable(copy, ['ID', 'Name'])).toBe(false);
    });

    it('shares only a budgeted metadata-free array for SQL recordsets and releases it on rotation', () => {
        const rows = [{ ID: 'one', Name: 'A' }];
        Object.defineProperties(rows, { columns: { value: {} }, toTable: { value: () => [] } });
        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        const fields = ['ID', 'Name'];
        const reserve = vi.fn(() => false);
        const budget = { HasEncodedView: () => true, TryReserveNativeShape: reserve };
        FrozenViewProjection.Configure(budget);
        expect(FrozenViewProjection.Find(rows, fields)).toBeUndefined();
        reserve.mockReturnValue(true);
        FrozenViewProjection.Configure(budget);
        const projected = FrozenViewProjection.Find(rows, fields)!;
        expect(reserve).toHaveBeenLastCalledWith(200, projected);
        expect(projected).not.toBe(rows);
        expect(projected[0]).toBe(rows[0]);
        expect(projected).not.toHaveProperty('columns');
        expect(projected).not.toHaveProperty('toTable');
        expect(LocalCacheManager.IsFullyFrozenResultArray(projected)).toBe(true);
        expect(FrozenViewProjection.Find(rows, fields)).toBe(projected);
        expect(FrozenViewProjection.Find(rows, ['ID'])).toBeUndefined();
        expect(reserve).toHaveBeenCalledTimes(2);
        FrozenViewProjection.Configure();
        expect(FrozenViewProjection.Find(rows, fields)).toBeUndefined();
    });

    it('rejects extra or changed keys on later rows, regardless of width', () => {
        const first = { ID: 'one', Name: 'first' };
        expect(eligible([first, { ID: 'two', Other: 'second' }])).toBe(false);
        expect(eligible([first, { ID: 'two', Name: 'second', Extra: 1 }])).toBe(false);
        expect(eligible([first, { ID: 'two' }])).toBe(false);
        expect(eligible([first, { ...first, [Symbol('tag')]: 2 }])).toBe(false);
        expect(eligible([Object.defineProperty({ ...first }, 'Other', { value: true })])).toBe(false);
    });

    it('keeps accessor-backed results, sparse arrays and custom rows on the copy path', () => {
        const first = { ID: 'one', Name: 'first' };
        const getter = { ID: 'two', get Name() { return 'second'; } };
        expect(eligible([first, getter])).toBe(false);
        const rows = [first, first];
        Object.defineProperty(rows, 1, { get: () => first });
        expect(eligible(rows)).toBe(false);
        const sparse = [first];
        sparse.length = 2;
        expect(eligible(sparse)).toBe(false);
        const inherited = { ...first };
        Object.setPrototypeOf(inherited, { Extra: true });
        expect(eligible([inherited])).toBe(false);
        expect(eligible([])).toBe(false);
    });
});
