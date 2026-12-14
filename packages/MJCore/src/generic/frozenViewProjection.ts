import type { NativeViewBudget } from './frozenViewNormalization';
import { LocalCacheManager } from './localCacheManager';

type Rows = Record<string, unknown>[];

/**
 * An exhaustive wire projection can share the already-protected rows. Store at most
 * one answer per immutable array, never a separate copy per requested field list.
 */
export class FrozenViewProjection {
    private static arrays = new WeakMap<Rows, Rows | false>();
    private static budget?: NativeViewBudget;

    /** Rotate with the encoder so any array copies stop consuming its allowance. */
    public static Configure(budget?: NativeViewBudget): void {
        this.arrays = new WeakMap();
        this.budget = budget;
    }

    /** Call after both caller-specific projections. Always recheck field coverage. */
    public static Find(rows: Rows, fields: string[]): Rows | undefined {
        if (!rows.length || !LocalCacheManager.IsFullyFrozenResultArray(rows)) return;
        const verified = this.arrays.get(rows);
        if (verified === false || (!verified && !isDataProperty(rows, 0))) return;
        const first = rows[0];
        if (!first || typeof first !== 'object') return;
        const keys = Object.keys(first);
        if (!keys.length || keys.length > fields.length) return;
        const requested = new Set(fields.map(field => field.trim().toLowerCase()));
        if (!keys.every(key => requested.has(key.toLowerCase()))) return;
        if (verified) return verified;

        const result = this.verify(rows, keys);
        // Remember structural failures, never a caller-specific mismatch.
        this.arrays.set(rows, result ?? false);
        return result;
    }

    private static verify(rows: Rows, keys: string[]): Rows | undefined {
        if (Object.getPrototypeOf(rows) !== Array.prototype || keys.includes('__proto__')) return;
        const extra = Reflect.ownKeys(rows).length - rows.length - 1; // exclude length and row slots
        if (extra && !isDriverRecordset(rows, extra)) return;
        for (let i = 0; i < rows.length; i++) {
            if (!isDataProperty(rows, i)) return;
            const row = rows[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype ||
                Reflect.ownKeys(row).length !== keys.length) return;
            // A later row can have a different key even with exactly the same width.
            for (const key of keys) {
                if (!isDataProperty(row, key)) return;
            }
        }

        if (!extra) return rows;
        // Do not pass driver metadata to hooks or the serializer. Charge one array
        // header and map entry plus one pointer per row, without evicting hot views.
        if (!this.budget) return;
        const clean = rows.slice();
        if (!this.budget.TryReserveNativeShape(192 + 8 * rows.length, clean)) return;
        return LocalCacheManager.FreezeSharedCachePayload({ results: clean }).results;
    }
}

/** Frozen accessors can still change their return value. Trust only fixed data slots. */
function isDataProperty(record: object, key: PropertyKey): boolean {
    const property = Object.getOwnPropertyDescriptor(record, key);
    return !!property?.enumerable && 'value' in property && !property.writable && !property.configurable;
}

/** node-mssql attaches these two non-enumerable properties to the array itself. */
function isDriverRecordset(rows: Rows, extra: number): boolean {
    if (extra !== 2) return false;
    const columns = Object.getOwnPropertyDescriptor(rows, 'columns');
    const toTable = Object.getOwnPropertyDescriptor(rows, 'toTable');
    return !!columns && !columns.enumerable && 'value' in columns &&
        !!toTable && !toTable.enumerable && typeof toTable.value === 'function';
}
