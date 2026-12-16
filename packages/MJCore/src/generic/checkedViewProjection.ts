import { FitsCompactRowEstimate, type NativeViewBudget } from './frozenViewNormalization';
import { LocalCacheManager } from './localCacheManager';

type Row = Record<string, unknown>;
type Rows = Row[];

interface Selection {
    Candidate: WeakRef<Rows>;
    Retained?: Rows;
    Declined?: boolean;
}

interface CarriedRows {
    Key: string;
    Rows: WeakMap<object, Row>;
}

/**
 * A checked view may have many different Fields lists for the same immutable
 * source. Retain the list key on first use and the actual copy on a repeat.
 * Both share the encoder's allowance. Never promote a copy to a cache source.
 */
export class CheckedViewProjection {
    private static budget?: NativeViewBudget;
    private static selections = new WeakMap<object, Map<string, Selection>>();
    // A weak, opportunistic index for consecutive copy-on-write updates.
    // L1 may own the source rows for hours. It must not own this index.
    private static recent?: WeakRef<CarriedRows>;

    public static Configure(budget?: NativeViewBudget): void {
        this.budget = budget;
        this.selections = new WeakMap();
        this.recent = undefined;
    }

    public static Find<T>(source: T[], key: string): T[] | undefined {
        const entry = this.selections.get(source)?.get(key);
        const rows = entry?.Retained ?? entry?.Candidate.deref();
        if (!rows) return;
        if (!entry.Retained && !entry.Declined) this.promote(entry, rows);
        // The encoder checks the exact output again after hooks, including
        // timestamps. Never charge tuples to a short-lived rejected copy.
        if (!entry.Declined && LocalCacheManager.IsFullyFrozenResultArray(source as Rows)) {
            this.budget?.NoteRepeatedProjection?.(rows);
        }
        return rows as T[];
    }

    public static Project<T>(source: T[], key: string, selected: Set<string>, frozen: boolean): T[] {
        const output: Rows = new Array(source.length);
        const prior = this.recent?.deref();
        const carried = prior?.Key === key ? prior : { Key: key, Rows: new WeakMap<object, Row>() };
        if (carried !== prior) this.recent = new WeakRef(carried);
        const decisions = new Map<string, boolean>();
        for (let index = 0; index < output.length; index++) {
            if (!(index in source)) continue;
            const row = source[index] as Row;
            const immutable = row && typeof row === 'object' && Object.isFrozen(row);
            const existing = immutable && carried.Rows.get(row);
            if (existing) {
                output[index] = existing;
            } else {
                const filtered = this.filter(row, selected, decisions);
                output[index] = immutable ? Object.freeze(filtered) : filtered;
                // Store the immutable row itself. A caller can replace or
                // reorder slots in an unfrozen output container.
                if (immutable) carried.Rows.set(row, output[index]);
            }
        }
        if (frozen) {
            Object.freeze(output);
            this.record(source, key, new WeakRef(output), output);
        }
        return output as T[];
    }

    private static record<T>(source: T[], key: string, candidate: WeakRef<Rows>, rows: Rows): void {
        let selections = this.selections.get(source);
        const prior = selections?.get(key);
        if (prior) {
            // The previous candidate was collected between requests. Use this
            // new copy, but wait for a repeat of this exact array to encode.
            prior.Candidate = candidate;
            if (!prior.Declined) this.promote(prior, rows);
            return;
        }

        const entry = { Candidate: candidate };
        if (this.budget?.TryReserveCheckedProjection) {
            // Key string, index, weak reference, record and cleanup registrations.
            if (!this.budget.TryReserveCheckedProjection(512 + 2 * key.length, entry)) return;
        } else {
            // Without an encoder, remember only one weak selection per array.
            selections = undefined;
        }
        if (!selections) this.selections.set(source, selections = new Map());
        selections.set(key, entry);
    }

    private static promote(entry: Selection, rows: Rows): void {
        if (!this.budget?.TryReserveCheckedProjection) return;
        entry.Declined = true;
        const bytes = this.estimate(rows);
        if (!bytes || !this.budget.TryReserveCheckedProjection(bytes, entry)) return;
        entry.Declined = false;
        entry.Retained = rows;
    }

    /** Object.fromEntries on a repeated shape avoids dictionary storage. The
     * Node 24 probe in the performance evidence also observed boxed numbers,
     * so include the extra allowance on any column that can need a box. */
    private static estimate(rows: Rows): number | undefined {
        if (!rows[0]) return;
        const shape = Object.keys(rows[0]);
        if (!FitsCompactRowEstimate(shape)) return;
        const boxed = new Set<string>();
        for (const row of rows) {
            if (!row || !Object.isFrozen(row) || Object.getPrototypeOf(row) !== Object.prototype) return;
            const keys = Object.keys(row);
            if (keys.length !== shape.length) return;
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                if (key !== shape[i]) return;
                const cell = Object.getOwnPropertyDescriptor(row, key);
                if (!cell || !('value' in cell)) return;
                // Earlier values with this same shape may have been
                // doubles. Even small integers can then occupy heap boxes.
                if (typeof cell.value === 'number') boxed.add(key);
            }
        }
        // Charge for the array header, each row and slot, and any numeric
        // columns in which V8 may allocate additional heap number objects.
        const header = 128;
        const perRow = 128;
        const perSlot = 16;
        const perBox = 16;
        return header + rows.length * (perRow + perSlot * shape.length + perBox * boxed.size);
    }

    private static filter(row: Row, fields: Set<string>, decisions: Map<string, boolean>): Row {
        const pairs: [string, unknown][] = [];
        for (const key of Object.keys(row)) {
            let keep = decisions.get(key);
            if (keep === undefined) {
                keep = fields.has(key.toLowerCase());
                decisions.set(key, keep);
            }
            if (keep) pairs.push([key, row[key]]);
        }
        // Incremental property addition can leave wide records in dictionary
        // storage, exceeding the allowance even for ordinary SQL columns.
        return Object.fromEntries(pairs);
    }
}
