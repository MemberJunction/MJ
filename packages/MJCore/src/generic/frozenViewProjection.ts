import { FitsCompactRowEstimate, type NativeViewBudget } from './frozenViewNormalization';
import { LocalCacheManager } from './localCacheManager';

type Rows = Record<string, unknown>[];

interface Subset {
    Fields: Set<string>;
    Rows: Rows;
}

/**
 * Share the protected array for exhaustive field lists. For narrower requests
 * retain at most one subset per immutable source, never one per field list.
 */
export class FrozenViewProjection {
    private static arrays = new WeakMap<Rows, Rows | false>();
    private static subsets = new WeakMap<Rows, Subset | 'seen' | 'bypass'>();
    private static compactRows = new WeakSet<Rows>();
    private static budget?: NativeViewBudget;

    /** Rotate with the encoder so any array copies stop consuming its allowance. */
    public static Configure(budget?: NativeViewBudget): void {
        this.arrays = new WeakMap();
        this.subsets = new WeakMap();
        this.compactRows = new WeakSet();
        this.budget = budget;
    }

    /** The checked-view path already retains this copy. Signal repeat
     * demand without certifying the array or retaining a second projection.
     * The encoder must still see these exact rows after protection and hooks. */
    public static NoteRepeatedProjection(source: object, projected: object): void {
        if (this.budget?.NoteRepeatedProjection && Array.isArray(source) && Array.isArray(projected) &&
            LocalCacheManager.IsFullyFrozenResultArray(source)) {
            this.budget.NoteRepeatedProjection(projected);
        }
    }

    /** Only rows built from the same fixed list of keys pass this check. */
    public static IsUniformSubset(rows: Rows): boolean {
        return this.compactRows.has(rows);
    }

    /** Call after both caller-specific projections. Always recheck field coverage. */
    public static Find(rows: Rows, fields: string[]): Rows | undefined {
        if (!rows.length || !LocalCacheManager.IsFullyFrozenResultArray(rows)) return;
        const verified = this.arrays.get(rows);
        if (verified === false || (!verified && !isDataProperty(rows, 0))) return;
        const first = rows[0];
        if (!first || typeof first !== 'object') return;
        const keys = Object.keys(first);
        if (!keys.length || !fields.length) return;
        const requested = new Set(fields.map(field => field.trim().toLowerCase()));
        if (keys.length > requested.size) return this.subset(rows, keys, requested);
        if (!keys.every(key => requested.has(key.toLowerCase()))) return;
        if (verified) return verified;

        const result = this.verify(rows, keys);
        // Remember structural failures, never a caller-specific mismatch.
        this.arrays.set(rows, result ?? false);
        return result;
    }

    /** The first narrow read takes the existing copy path. On another narrow read,
     * admit one projection only when every requested name maps to a real column. */
    private static subset(rows: Rows, keys: string[], requested: Set<string>): Rows | undefined {
        if (!this.budget) return;
        const state = this.subsets.get(rows);
        if (!state) {
            this.subsets.set(rows, 'seen');
            return;
        }
        if (state === 'bypass') return;
        if (state !== 'seen') {
            if (requested.size !== state.Fields.size) return;
            for (const name of requested) {
                if (!state.Fields.has(name)) return;
            }
            return state.Rows;
        }

        const keep = keys.filter(key => requested.has(key.toLowerCase()));
        const included = new Set(keep.map(key => key.toLowerCase()));
        if (included.size !== requested.size) return;
        this.subsets.set(rows, 'bypass');
        if (!FitsCompactRowEstimate(keep) || keep.includes('__proto__') || !hasOrderedColumns(rows, keys, keep)) return;

        // Bound the array, references, row objects and dictionary slots. The
        // actual values stay owned by the frozen source. Charge the key set too.
        const copy: Rows = [];
        const fieldBytes = keep.reduce((total, key) => total + 64 + 2 * key.length, 0);
        const bytes = 256 + fieldBytes + rows.length * (128 + 32 * keep.length);
        if (!this.budget.TryReserveNativeShape(bytes, copy)) return;
        // Reuse the pair list for this pass. Adding keys individually puts wide
        // rows into dictionary mode in V8 and can exceed the byte estimate.
        const pairs = keep.map((key): [string, unknown] => [key, undefined]);
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            for (const pair of pairs) pair[1] = row[pair[0]];
            copy.push(Object.fromEntries(pairs));
        }
        LocalCacheManager.FreezeSharedCachePayload({ results: copy });
        this.compactRows.add(copy);
        this.subsets.set(rows, { Fields: included, Rows: copy });
        return copy;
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

/** Keep source enumeration order and reject a later row with an additional
 * alias. No value is read until every selected descriptor has been checked. */
function hasOrderedColumns(rows: Rows, keys: string[], keep: string[]): boolean {
    if (Object.getPrototypeOf(rows) !== Array.prototype) return false;
    for (let i = 0; i < rows.length; i++) {
        if (!isDataProperty(rows, i)) return false;
        const row = rows[i];
        if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return false;
        const actual = Object.keys(row);
        if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) return false;
        if (!keep.every(key => isDataProperty(row, key))) return false;
    }
    return true;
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
