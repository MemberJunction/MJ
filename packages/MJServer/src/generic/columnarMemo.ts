import { LocalCacheManager } from '@memberjunction/core';
import type { ViewSignature } from './viewResponseSignature.js';

interface SerializedReply {
    Signature: string;
    Text: string;
    Identity: object;
}

interface ViewReplies {
    Single?: SerializedReply;
    Batch?: SerializedReply;
}

export interface EncodedRows {
    readonly Columns: string[];
    readonly RowsJSON: string;
}

interface DateSnapshot {
    readonly Dates: Date[];
    readonly Timestamps: number[];
}

type ResultArray = readonly object[];
type State<T> = 'seen' | 'projected' | 'bypass' | (T & DateSnapshot);
type Row = Record<string, unknown>;
type RowData = { Data: string[] };

/**
 * Reuse encoded data only for the exact result array that survived field protection.
 * Never look up by query, entity or user. A projection or a cache update creates a new
 * key. Neither the rows nor the caller's metadata are held by a strong key.
 */
export class ColumnarMemo {
    private entries = new WeakMap<ResultArray, State<EncodedRows>>();
    // A dynamic view maps GraphQL aliases. A cache-check response keeps storage names.
    // The same rows can reach both formats. Keep distinct entries under one byte budget.
    private mappedEntries = new WeakMap<ResultArray, State<EncodedRows>>();
    // Legacy rows retain only JSON strings, never caller-owned wrappers or primary keys.
    private rowEntries?: WeakMap<ResultArray, State<RowData>>;
    // Dataset results use storage names and must never reuse mapped row or tuple JSON.
    private datasetEntries?: WeakMap<ResultArray, State<{ Json: string }>>;
    private readonly dependentRows = new WeakSet<ResultArray>();
    private estimatedBytes = 0;
    private datasetBytes = 0;
    // A single weak hint points to an existing raw or mapped entry. An
    // interleaved request can cause a miss, never authorize a different body.
    private recentView?: { Entry: WeakRef<EncodedRows>; Mapped: boolean };
    private replies?: WeakMap<EncodedRows, ViewReplies>;
    private replyBytes = 0;

    constructor(private readonly budgetBytes: number, private readonly onRotate?: () => void) {}

    /** A successful view admission justifies checking its native field types once. */
    public HasEncodedView(rows: ResultArray): boolean {
        return typeof this.mappedEntries.get(rows) === 'object' ||
            typeof this.entries.get(rows) === 'object' || typeof this.rowEntries?.get(rows) === 'object';
    }

    public TryReserveNativeShape(bytes: number, dependent?: ResultArray): boolean {
        // A projected view takes priority over disposable dataset entries.
        // A native-type hint only borrows spare bytes. Neither may rotate views.
        const reclaimable = this.replyBytes + (dependent ? this.datasetBytes : 0);
        if (this.estimatedBytes - reclaimable + bytes > this.budgetBytes) return false;
        return this.Reserve(bytes, dependent);
    }

    /** One process allowance covers normalized snapshots, tuples and legacy row strings.
     * Charge collected entries until rotation so no list of strong keys is needed. */
    public Reserve(bytes: number, normalized?: ResultArray, source?: ResultArray): boolean {
        if (bytes > this.budgetBytes) return false;
        // A raw cache check may already have an encoded reply. Retain its
        // converted counterpart only in spare space. Otherwise alternating
        // readers can drop each other's entries on every admission.
        if (normalized && source && this.estimatedBytes + bytes > this.budgetBytes && this.HasEncodedView(source)) {
            return false;
        }
        // A rotation would drop the only reference to the projected or normalized
        // input. Decline its dependent copy instead of repeatedly clearing all views.
        if (source && this.estimatedBytes - this.datasetBytes - this.replyBytes + bytes > this.budgetBytes && this.dependentRows.has(source)) return false;
        // Rebuilding the envelope is cheaper than displacing a hot view.
        if (this.replyBytes && this.estimatedBytes + bytes > this.budgetBytes) {
            this.replies = undefined;
            this.estimatedBytes -= this.replyBytes;
            this.replyBytes = 0;
        }
        // A catalog download may cover many tables once. Yield all dataset
        // entries before displacing a hot view or its normalized source.
        if (this.datasetBytes && this.estimatedBytes + bytes > this.budgetBytes) {
            this.datasetEntries = undefined;
            this.estimatedBytes -= this.datasetBytes;
            this.datasetBytes = 0;
        }
        if (this.estimatedBytes + bytes > this.budgetBytes) {
            this.entries = new WeakMap();
            this.mappedEntries = new WeakMap();
            this.recentView = undefined;
            this.rowEntries = undefined;
            this.datasetEntries = undefined;
            this.estimatedBytes = 0;
            this.onRotate?.();
        }
        if (normalized) this.dependentRows.add(normalized);
        this.estimatedBytes += bytes;
        return true;
    }

    /** Only the raw cache-check map accepts a repeat hint. Its next use
     * must still pass reserveSnapshot's complete row and cell validation.
     * Never re-arm a bypass or mark this array as generally frozen. */
    public NoteRepeatedProjection(rows: ResultArray): void {
        if (this.budgetBytes > 0 && !this.entries.has(rows) && Object.isFrozen(rows)) this.entries.set(rows, 'projected');
    }

    /** A single read pays no descriptor walk. A second read can admit the result.
     * Revalidate Date slots on every hit because Object.freeze permits setTime(). */
    private lookup<T>(entries: WeakMap<ResultArray, State<T>>, rows: ResultArray): State<T> | undefined {
        if (this.budgetBytes <= 0) return 'bypass';
        const state = entries.get(rows);
        if (state === undefined) {
            if (!LocalCacheManager.IsFullyFrozenResultArray(rows)) return 'bypass';
            entries.set(rows, 'seen');
        } else if (typeof state === 'object' &&
            !state.Dates.every((date, i) => Object.is(date.getTime(), state.Timestamps[i]))) {
            entries.set(rows, 'bypass');
            return 'bypass';
        }
        return state;
    }

    public GetOrEncode(rows: ResultArray, encode: () => EncodedRows, mapped = false): EncodedRows {
        const state = this.lookup(mapped ? this.mappedEntries : this.entries, rows);
        if (typeof state === 'object') {
            if (this.recentView?.Entry.deref() !== state) {
                this.recentView = { Entry: new WeakRef(state), Mapped: mapped };
            }
            return { Columns: state.Columns.slice(), RowsJSON: state.RowsJSON };
        }
        const body = encode();
        if (state === 'seen' || state === 'projected') {
            this.admit(rows, body, mapped ? 'mapped' : state === 'projected' ? 'projected' : 'raw');
        }
        return body;
    }

    /** Only a validated, identical envelope around identical row bytes can
     * reuse text. Borrow spare bytes without rotating or retaining source rows. */
    public TryStringifyView(signatureFor: (rowsJSON: string, columns: readonly string[], mapped: boolean) => ViewSignature | undefined, serialize: () => string): string | undefined {
        const hint = this.recentView;
        const state = hint?.Entry.deref();
        if (!hint || !state) return;
        const replies = this.replies?.get(state);
        if (!replies && this.estimatedBytes + 2 * state.RowsJSON.length > this.budgetBytes) return;
        const shape = signatureFor(state.RowsJSON, state.Columns, hint.Mapped);
        if (!shape) return;
        // Direct GraphQL callers and Explorer's one-item batches can share
        // the exact same source. One must not permanently crowd out the other.
        const signature = shape.Text;
        const kind = shape.IsBatch ? 'Batch' : 'Single';
        const existing = replies?.[kind];
        if (existing) return existing.Signature === signature ? existing.Text : undefined;

        const text = serialize();
        // Two UTF-16 strings and headroom for the map entry and record.
        // Include the identity object and the transport's two validator strings.
        const bytes = 768 + 2 * (signature.length + text.length);
        if (this.estimatedBytes + bytes <= this.budgetBytes) {
            this.replies ??= new WeakMap();
            const index: ViewReplies = replies ?? {};
            index[kind] = { Signature: signature, Text: text, Identity: {} };
            if (!replies) this.replies.set(state, index);
            this.replyBytes += bytes;
            this.estimatedBytes += bytes;
        }
        return text;
    }

    /** Issue an opaque identity only for the identical final text. The HTTP
     * layer cannot see or modify any retained rows, metadata or response. */
    public ReplyIdentity(text: string): object | undefined {
        const state = this.recentView?.Entry.deref();
        const replies = state && this.replies?.get(state);
        if (replies?.Batch?.Text === text) return replies.Batch.Identity;
        if (replies?.Single?.Text === text) return replies.Single.Identity;
    }

    /** Only Data is reusable. Recreate each wrapper from current metadata on every hit. */
    public GetOrEncodeRows<T extends { Data: string }>(
        rows: readonly Row[], encode: () => T[], bind: (row: Row, data: string) => T
    ): T[] {
        const entries = this.rowEntries ??= new WeakMap<ResultArray, State<RowData>>();
        const state = this.lookup(entries, rows);
        if (typeof state === 'object') return rows.map((row, i) => bind(row, state.Data[i]));

        const body = encode();
        if (state === 'seen') this.admitRows(rows, body);
        return body;
    }

    /** A dataset item has request-specific metadata. Store just the final protected
     * rows, in their own wire format, under the same admission and Date checks. */
    public GetOrEncodeDataset(rows: ResultArray): string {
        const entries = this.datasetEntries ??= new WeakMap<ResultArray, State<{ Json: string }>>();
        const state = this.lookup(entries, rows);
        if (typeof state === 'object') return state.Json;

        // fls-guard: projectDatasetRowsForCaller and ProtectEncryptedFields have
        // already applied the receiving caller's policy. Only that exact array is eligible.
        const json = JSON.stringify(rows);
        if (state === 'seen') {
            const snapshot = this.reserveSnapshot(rows, 256 + 2 * json.length, 'dataset');
            entries.set(rows, snapshot ? { ...snapshot, Json: json } : 'bypass');
        }
        return json;
    }

    private admitRows(rows: ResultArray, body: readonly { Data: string }[]): void {
        // Allow 48 bytes per reference + string header, and UTF-16 space for each character.
        const bytes = body.reduce((sum, row) => sum + 48 + 2 * (row.Data?.length ?? 0), 256);
        const snapshot = this.reserveSnapshot(rows, bytes, 'mapped');
        // Reserve may have rotated the entire allowance, including the row map.
        const entries = this.rowEntries ??= new WeakMap<ResultArray, State<RowData>>();
        entries.set(rows, snapshot ? { ...snapshot, Data: body.map(row => row.Data) } : 'bypass');
    }

    private admit(rows: ResultArray, body: EncodedRows, format: 'raw' | 'mapped' | 'projected'): void {
        // Estimate UTF-16 storage, column references and fixed entry/array overhead.
        // Each Date also needs a reference and a timestamp, with room for array growth.
        const bytes = 256 + 2 * body.RowsJSON.length + body.Columns.reduce((sum, key) => sum + 8 + 2 * key.length, 0);
        const snapshot = this.reserveSnapshot(rows, bytes, format, body.Columns);
        (format === 'mapped' ? this.mappedEntries : this.entries).set(rows, snapshot
            ? { ...snapshot, Columns: body.Columns.slice(), RowsJSON: body.RowsJSON }
            : 'bypass');
    }

    private reserveSnapshot(rows: ResultArray, bytes: number, format: 'raw' | 'mapped' | 'projected' | 'dataset', columns?: string[]): DateSnapshot | undefined {
        // A reference, timestamp and room for array growth per Date.
        const bytesPerDate = 32;
        // Checked subsets and dataset bodies only borrow spare space. Refuse before a descriptor
        // walk when the JSON alone would overflow the remaining allowance.
        const available = format === 'dataset' || format === 'projected' ? this.budgetBytes - this.estimatedBytes : this.budgetBytes;
        if (bytes > available) return;
        const dates = this.collectDates(rows, columns, (available - bytes) / bytesPerDate, format === 'mapped');
        if (!dates) return;
        const charge = bytes + dates.length * bytesPerDate;
        if (!this.Reserve(charge, undefined, rows)) return;
        if (format === 'dataset') this.datasetBytes += charge;
        return { Dates: dates, Timestamps: dates.map(date => date.getTime()) };
    }

    /** Accept only dense frozen records of scalars and plain dates. Never invoke a getter here. */
    private collectDates(rows: ResultArray, columns: string[] | undefined, dateBudget: number, mapped: boolean): Date[] | null {
        const dates: Date[] = [];
        for (let i = 0; i < rows.length; i++) {
            const slot = Object.getOwnPropertyDescriptor(rows, i);
            if (!slot || !('value' in slot)) return null;
            const row = rows[i];
            if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row)) return null;

            // A mapped name may have moved or overwritten an existing alias. Check the
            // actual source descriptors of every enumerable input, including renamed dates.
            const keys = !columns ? Object.getOwnPropertyNames(row) : mapped ? Object.keys(row) : columns;
            // A legacy hit reads key values from the source. A hidden property would
            // have been dropped by the spread copy on the ordinary path.
            if (columns && keys.length !== columns.length) return null;
            for (const column of keys) {
                const cell = Object.getOwnPropertyDescriptor(row, column);
                if (!cell || !('value' in cell) || (!columns && !cell.enumerable)) return null;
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
