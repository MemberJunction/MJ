import { LocalCacheManager } from './localCacheManager';

type Row = Record<string, unknown>;
type Rows = Row[];

/** @internal Shared allowance for a shape check on a previously encoded result. */
export interface NativeViewBudget {
    HasEncodedView(rows: readonly object[]): boolean;
    TryReserveCheckedProjection?(bytes: number, owner: object): boolean;
    NoteRepeatedProjection?(rows: readonly object[]): void;
    TryReserveNativeShape(bytes: number, dependent?: readonly object[]): boolean;
}

/**
 * Node 24 heap probes showed a jump to dictionary storage above 1,020 named
 * properties. Integer names can allocate a sparse backing array even on tiny
 * records. Neither fits our compact-row estimate. Still return the result,
 * but do not keep an extra long-lived copy under that estimate.
 */
export function FitsCompactRowEstimate(keys: readonly PropertyKey[]): boolean {
    const largestMeasuredCompactShape = 1020;
    return keys.length <= largestMeasuredCompactShape &&
        keys.every(key => typeof key === 'string' && !/^(?:0|[1-9]\d*)$/.test(key));
}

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
    private static snapshots = new WeakMap<Rows, NormalizedSnapshot | 'not-native' | 'seen' | 'bypass'>();
    private static reserve?: (bytes: number, normalized: readonly object[], source: readonly object[]) => boolean;

    private static native?: NativeViewBudget;

    /** The encoder resets this map when its shared memory allowance rotates. */
    public static Configure(
        reserve?: (bytes: number, normalized: readonly object[], source: readonly object[]) => boolean,
        native?: NativeViewBudget
    ): void {
        this.native = native;
        this.reserve = reserve;
        this.snapshots = new WeakMap();
    }

    public static Find(source: Rows, dateKeys: string[][], numberKeys: string[][]): Rows | undefined {
        const cached = this.snapshots.get(source);
        if (!cached && this.native?.HasEncodedView(source)) {
            return this.checkNativeRows(source, dateKeys, numberKeys, this.native);
        }
        if (typeof cached === 'object' && cached.Shape === JSON.stringify([dateKeys, numberKeys]) &&
            cached.Dates.every((date, i) => Object.is(date.getTime(), cached.Timestamps[i]))) {
            return cached.Rows;
        }
        return undefined;
    }

    /** On a repeat read, prove every requested alias is already native. The
     * result is the source itself. Date.setTime cannot make a Date need parsing,
     * and the wire encoder still checks timestamps before reusing its bytes. */
    private static checkNativeRows(source: Rows, dateKeys: string[][], numberKeys: string[][], budget: NativeViewBudget): Rows | undefined {
        const shape = JSON.stringify([dateKeys, numberKeys]);
        // Entry, two empty arrays and the UTF-16 shape. Never evict an encoding for this.
        const bytes = 256 + 2 * shape.length;
        if (!this.allNative(source, dateKeys.flat(), numberKeys.flat())) {
            // A cache check can encode raw Redis strings before a direct read
            // needs dates or numbers. A failed native proof says nothing about
            // whether repeated conversions can pass their own admission checks.
            this.snapshots.set(source, 'not-native');
            return;
        }
        if (!budget.TryReserveNativeShape(bytes)) {
            this.snapshots.set(source, 'bypass');
            return;
        }
        this.snapshots.set(source, { Rows: source, Shape: shape, Dates: [], Timestamps: [] });
        return source;
    }

    private static allNative(source: Rows, dates: string[], numbers: string[]): boolean {
        const keys = dates.concat(numbers);
        for (let i = 0; i < source.length; i++) {
            const slot = Object.getOwnPropertyDescriptor(source, i);
            if (!slot || !('value' in slot)) return false;
            const row = source[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return false;
            for (let j = 0; j < keys.length; j++) {
                const cell = Object.getOwnPropertyDescriptor(row, keys[j]);
                if (!cell || !('value' in cell)) return false;
                const value = cell.value;
                if (value != null && (j < dates.length ? !(value instanceof Date) : typeof value !== 'number')) return false;
            }
        }
        return true;
    }

    public static Remember(source: Rows, rows: Rows, dateKeys: string[][], numberKeys: string[][]): void {
        if (!this.reserve) return;
        const state = this.snapshots.get(source);
        if (state === 'bypass') return;
        if (!state || state === 'not-native') {
            // One-time reads never pay for descriptor checks or a second freeze.
            this.snapshots.set(source, 'seen');
            return;
        }

        const shape = JSON.stringify([dateKeys, numberKeys]);
        const measured = this.measureConversion(source, rows);
        if (!measured || !this.reserve(measured.bytes + 2 * shape.length, rows, source)) {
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
            const keys = Reflect.ownKeys(row);
            if (!FitsCompactRowEstimate(keys)) return undefined;
            for (const key of keys) {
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
