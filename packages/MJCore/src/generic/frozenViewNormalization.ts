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
 * every read creates a different array each time, defeating tuple reuse. Keep
 * the conversion while its exact input remains live and the server has room.
 * A weak value dies on the first scavenge even while L1 still owns the source.
 * This weak key releases the entire snapshot on eviction. No other cache owns it.
 */
export class FrozenViewNormalization {
    private static snapshots = new WeakMap<Rows, NormalizedSnapshot | 'seen' | 'bypass'>();
    private static reserve?: (bytes: number, normalized: readonly object[]) => boolean;

    /** The encoder resets this map when its shared memory allowance rotates. */
    public static Configure(reserve?: (bytes: number, normalized: readonly object[]) => boolean): void {
        this.reserve = reserve;
        this.snapshots = new WeakMap();
    }

    public static Find(source: Rows, dateKeys: string[][], numberKeys: string[][]): Rows | undefined {
        const cached = this.snapshots.get(source);
        if (typeof cached === 'object' && cached.Shape === JSON.stringify([dateKeys, numberKeys]) &&
            cached.Dates.every((date, i) => Object.is(date.getTime(), cached.Timestamps[i]))) {
            return cached.Rows;
        }
        return undefined;
    }

    public static Remember(source: Rows, rows: Rows, dateKeys: string[][], numberKeys: string[][]): void {
        if (!this.reserve) return;
        const state = this.snapshots.get(source);
        if (state === 'bypass') return;
        if (!state) {
            // One-time reads never pay for descriptor checks or a second freeze.
            this.snapshots.set(source, 'seen');
            return;
        }

        const shape = JSON.stringify([dateKeys, numberKeys]);
        const measured = this.measureConversion(source, rows);
        if (!measured || !this.reserve(measured.bytes + 2 * shape.length, rows)) {
            this.snapshots.set(source, 'bypass');
            return;
        }

        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        const { dates } = measured;
        this.snapshots.set(source, {
            Rows: rows, Shape: shape,
            Dates: dates, Timestamps: dates.map(value => value.getTime()),
        });
    }

    /** Accept only dense frozen data records of JSON scalars. No getters, mutable
     * input objects, custom prototypes, nested data or timezone-dependent dates. */
    private static measureConversion(source: Rows, normalized: Rows): { dates: Date[]; bytes: number } | undefined {
        // Estimate the extra objects only. Names and scalar strings already
        // belong to the source. Allow space for dictionary properties, the row
        // array, two date tracking arrays and each newly allocated Date.
        const bytesPerRow = 128;
        const bytesPerCell = 32;
        const bytesPerDate = 192;
        let bytes = 256 + bytesPerRow * source.length;
        const dates: Date[] = [];
        for (let i = 0; i < source.length; i++) {
            const slot = Object.getOwnPropertyDescriptor(source, i);
            if (!slot || !('value' in slot)) return undefined;
            const row = source[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return undefined;
            for (const key of Reflect.ownKeys(row)) {
                bytes += bytesPerCell;
                const cell = Object.getOwnPropertyDescriptor(row, key);
                if (typeof key !== 'string' || !cell?.enumerable || !('value' in cell)) return undefined;
                const original = cell.value;
                if (original != null && !['number', 'string', 'boolean'].includes(typeof original)) return undefined;
                const converted = normalized[i][key];
                if (converted instanceof Date) {
                    if (converted.toISOString() !== original) return undefined;
                    dates.push(converted);
                    bytes += bytesPerDate;
                }
            }
        }
        return { dates, bytes };
    }
}
