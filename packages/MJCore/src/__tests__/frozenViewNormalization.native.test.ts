import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrozenViewNormalization } from '../generic/frozenViewNormalization';
import { LocalCacheManager } from '../generic/localCacheManager';

const dates = [['Posted']];
const numbers = [['Balance']];
function budget(admitted = true, room = true) {
    const charged = vi.fn(() => room);
    const view = { HasEncodedView: vi.fn(() => admitted), TryReserveNativeShape: charged };
    FrozenViewNormalization.Configure(() => true, view);
    return view;
}
function frozen<T extends object>(rows: T[]): T[] {
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    return rows;
}

describe('native columnar values', () => {
    afterEach(() => FrozenViewNormalization.Configure());

    it('returns the same native rows only for the checked field names, aliases and types', () => {
        const view = budget();
        const date = new Date(0);
        const rows = frozen([{ Posted: date, Balance: 12 }, { Posted: null, Balance: null }]);
        const find = () => FrozenViewNormalization.Find(rows, dates, numbers);
        expect(find()).toBe(rows);
        expect(find()).toBe(rows);
        expect(view.TryReserveNativeShape).toHaveBeenCalledTimes(1);
        date.setTime(1234);
        expect(find()?.[0].Posted).toBe(date);
        expect(FrozenViewNormalization.Find(rows, numbers, dates)).toBeUndefined();
        expect(FrozenViewNormalization.Find(rows, [['Posted', 'Date']], numbers)).toBeUndefined();
        expect(find()).toBe(rows);
        FrozenViewNormalization.Configure();
        expect(find()).toBeUndefined();
    });

    it('requires prior encoding and space, and does not rotate the allowance', () => {
        const rows = frozen([{ Posted: new Date(0), Balance: 0 }]);
        const view = budget(false);
        expect(FrozenViewNormalization.Find(rows, dates, numbers)).toBeUndefined();
        expect(view.TryReserveNativeShape).not.toHaveBeenCalled();
        const full = budget(true, false);
        expect(FrozenViewNormalization.Find(rows, dates, numbers)).toBeUndefined();
        expect(FrozenViewNormalization.Find(rows, dates, numbers)).toBeUndefined();
        expect(full.TryReserveNativeShape).toHaveBeenCalledTimes(1);
    });

    it('declines incomplete, accessor, inherited and convertible fields', () => {
        const view = budget();
        const get = vi.fn(() => new Date(0));
        const accessor = Object.defineProperty({ Balance: 4 }, 'Posted', { enumerable: true, get });
        const inherited = { Balance: 4 };
        Object.setPrototypeOf(inherited, { Posted: new Date(0) });
        const cases: Record<string, Date | number | string>[] = [
            { Posted: new Date(0) }, { Posted: 0, Balance: 12 }, { Posted: new Date(0), Balance: '12' },
            { Posted: new Date(0).toISOString(), Balance: 12 }, accessor, inherited,
        ];
        for (const row of cases) {
            const rows = frozen([row]);
            get.mockClear();
            expect(FrozenViewNormalization.Find(rows, dates, numbers)).toBeUndefined();
            expect(get).not.toHaveBeenCalled();
        }
        expect(view.TryReserveNativeShape).not.toHaveBeenCalled();
    });
});
