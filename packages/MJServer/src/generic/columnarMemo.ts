import { LocalCacheManager } from '@memberjunction/core';

export interface EncodedRows {
    readonly Columns: string[];
    readonly RowsJSON: string;
}

interface Entry extends EncodedRows {
    readonly Dates: Date[];
    readonly Timestamps: number[];
}

type ResultArray = readonly object[];
type State = 'seen' | 'bypass' | Entry;

/**
 * Reuse the tuple body only for the exact result array that survived field protection.
 * Never look up by query, entity or user. A projection or a cache update creates a new
 * key. Neither the rows nor the caller's metadata are held by a strong key.
 */
export class ColumnarMemo {
    private entries = new WeakMap<ResultArray, State>();
    // A dynamic view maps GraphQL aliases. A cache-check response keeps storage names.
    // The same rows can reach both formats. Keep distinct entries under one byte budget.
    private mappedEntries = new WeakMap<ResultArray, State>();
    private estimatedBytes = 0;

    constructor(private readonly budgetBytes: number, private readonly onRotate?: () => void) {}

    /** One process allowance covers normalized snapshots, storage and mapped tuples.
     * Charge collected entries until rotation so no list of strong keys is needed. */
    public Reserve(bytes: number): boolean {
        if (bytes > this.budgetBytes) return false;
        if (this.estimatedBytes + bytes > this.budgetBytes) {
            this.entries = new WeakMap();
            this.mappedEntries = new WeakMap();
            this.estimatedBytes = 0;
            this.onRotate?.();
        }
        this.estimatedBytes += bytes;
        return true;
    }

    public GetOrEncode(rows: ResultArray, encode: () => EncodedRows, mapped = false): EncodedRows {
        if (this.budgetBytes <= 0 || !LocalCacheManager.IsFullyFrozenResultArray(rows)) {
            return encode();
        }

        const entries = mapped ? this.mappedEntries : this.entries;
        const state = entries.get(rows);
        if (typeof state === 'object') {
            // Object.freeze does not prevent setTime(). Stop reusing a mutated result.
            if (state.Dates.every((date, i) => Object.is(date.getTime(), state.Timestamps[i]))) {
                return { Columns: state.Columns.slice(), RowsJSON: state.RowsJSON };
            }
            entries.set(rows, 'bypass');
            return encode();
        }

        const body = encode();
        if (state === undefined) {
            // Avoid a second cell walk on one-off reads (including stale client snapshots).
            entries.set(rows, 'seen');
        } else if (state === 'seen') {
            this.admit(rows, body, mapped);
        }
        return body;
    }

    private admit(rows: ResultArray, body: EncodedRows, mapped: boolean): void {
        // Estimate UTF-16 storage, column references and fixed entry/array overhead.
        // Each Date also needs a reference and a timestamp, with room for array growth.
        const bytes = 256 + 2 * body.RowsJSON.length + body.Columns.reduce((sum, key) => sum + 8 + 2 * key.length, 0);
        const bytesPerDate = 32;
        const dates = bytes <= this.budgetBytes
            ? this.collectDates(rows, body.Columns, (this.budgetBytes - bytes) / bytesPerDate, mapped)
            : null;
        if (!dates) {
            (mapped ? this.mappedEntries : this.entries).set(rows, 'bypass');
            return;
        }

        const size = bytes + dates.length * bytesPerDate;
        if (!this.Reserve(size)) return;
        (mapped ? this.mappedEntries : this.entries).set(rows, {
            Columns: body.Columns.slice(), RowsJSON: body.RowsJSON,
            Dates: dates, Timestamps: dates.map(date => date.getTime())
        });
    }

    /** Accept only dense frozen records of scalars and plain dates. Never invoke a getter here. */
    private collectDates(rows: ResultArray, columns: string[], dateBudget: number, mapped: boolean): Date[] | null {
        const dates: Date[] = [];
        for (let i = 0; i < rows.length; i++) {
            const slot = Object.getOwnPropertyDescriptor(rows, i);
            if (!slot || !('value' in slot)) return null;
            const row = rows[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return null;

            // A mapped name may have moved or overwritten an existing alias. Check the
            // actual source descriptors of every enumerable input, including renamed dates.
            const keys = mapped ? Object.keys(row) : columns;
            if (keys.length !== columns.length) return null;
            for (const column of keys) {
                const cell = Object.getOwnPropertyDescriptor(row, column);
                if (!cell || !('value' in cell)) return null;
                const value = cell.value;
                if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') continue;
                // SQL drivers can attach precision metadata (e.g. nanosecondsDelta).
                // Reject overrides of Date behavior, including toJSON and Symbol.toPrimitive.
                if (!(value instanceof Date) || Object.getPrototypeOf(value) !== Date.prototype ||
                    !Object.isFrozen(value) || Reflect.ownKeys(value).some(key => key in Date.prototype) ||
                    dates.length + 1 > dateBudget) {
                    return null;
                }
                dates.push(value);
            }
        }
        return dates;
    }
}
