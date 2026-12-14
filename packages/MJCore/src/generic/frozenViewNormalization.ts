import { LocalCacheManager } from './localCacheManager';

type Row = Record<string, unknown>;
type Rows = Row[];

interface NormalizedSnapshot {
    Rows: Rows;
    Shape: string;
    Dates: Date[];
    Timestamps: number[];
}

/**
 * Redis materializes timestamps as strings. Converting the same frozen rows on
 * every read creates a different array each time, defeating tuple reuse. Keep a
 * weak pointer to the converted batch only for internal read-only callers. A
 * collection, eviction, changed type mapping or mutated Date is a normal miss.
 * Neither the cache nor an idle caller keeps an extra copy of wide rows alive.
 */
export class FrozenViewNormalization {
    private static readonly snapshots = new WeakMap<Rows, WeakRef<NormalizedSnapshot> | 'seen' | 'bypass'>();

    public static Find(source: Rows, dateKeys: string[][], numberKeys: string[][]): Rows | undefined {
        const entry = this.snapshots.get(source);
        if (typeof entry !== 'object') return undefined;
        const cached = entry.deref();
        if (cached && cached.Shape === JSON.stringify([dateKeys, numberKeys]) &&
            cached.Dates.every((date, i) => Object.is(date.getTime(), cached.Timestamps[i]))) {
            return cached.Rows;
        }
        return undefined;
    }

    public static Remember(source: Rows, rows: Rows, dateKeys: string[][], numberKeys: string[][]): void {
        const state = this.snapshots.get(source);
        if (state === 'bypass') return;
        if (!state) {
            // One-time reads never pay for descriptor checks or a second freeze.
            this.snapshots.set(source, 'seen');
            return;
        }

        const dates = this.collectConvertedDates(source, rows);
        if (!dates) {
            this.snapshots.set(source, 'bypass');
            return;
        }

        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        this.snapshots.set(source, new WeakRef({
            Rows: rows, Shape: JSON.stringify([dateKeys, numberKeys]),
            Dates: dates, Timestamps: dates.map(value => value.getTime()),
        }));
    }

    /** Accept only dense frozen data records of JSON scalars. No getters, mutable
     * input objects, custom prototypes, nested data or timezone-dependent dates. */
    private static collectConvertedDates(source: Rows, normalized: Rows): Date[] | undefined {
        const dates: Date[] = [];
        for (let i = 0; i < source.length; i++) {
            const slot = Object.getOwnPropertyDescriptor(source, i);
            if (!slot || !('value' in slot)) return undefined;
            const row = source[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return undefined;
            for (const key of Reflect.ownKeys(row)) {
                const cell = Object.getOwnPropertyDescriptor(row, key);
                if (typeof key !== 'string' || !cell?.enumerable || !('value' in cell)) return undefined;
                const original = cell.value;
                if (original != null && !['number', 'string', 'boolean'].includes(typeof original)) return undefined;
                const converted = normalized[i][key];
                if (converted instanceof Date) {
                    if (converted.toISOString() !== original) return undefined;
                    dates.push(converted);
                }
            }
        }
        return dates;
    }
}
