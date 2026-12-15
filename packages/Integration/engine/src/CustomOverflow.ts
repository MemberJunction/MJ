import { DetachString } from './DetachString.js';

/**
 * Name of the per-record custom-overflow column. Written on every integration table
 * alongside the other `__mj_integration_*` columns when present. Holds a JSON object of
 * the source fields a record returned that have NO field map — the "extra" keys the
 * target table doesn't (yet) have a column for.
 *
 * This is the capture half of framework-level custom-column support (gaps.md §2). A
 * source with no schema/describe endpoint (the PropFuel class) can only learn its full
 * field set by reading data; a static catalog then silently drops any extra key at
 * {@link MapSingleRecord} (only mapped fields get persisted). Rather than lose them, the
 * unmapped keys are parked here, on the row, in the SAME write as the mapped fields — so
 * capture costs no extra round-trip. A post-sync Runtime-Schema-Updation (RSU) pass later
 * reads this column back out and promotes pervasive keys to real columns (ADD COLUMN +
 * CodeGen + a field map). It does NOT backfill historical values: once the field map exists
 * the key is no longer "unmapped", so the NEXT sync maps it natively and populates the new
 * column with the LIVE source value (a full sync repopulates every row; an incremental fills
 * rows as they next change) — and stops re-capturing it here. The loop converges go-forward.
 *
 * Shape mirrors {@link CONTENT_HASH_COLUMN}: a JSON-serialized string sidecar, identical
 * in kind to `__mj_integration_LastSyncedSnapshot`. SS `NVARCHAR(MAX)` / PG `TEXT`; the
 * post-sync coverage scan + spread cast `::jsonb` on Postgres when they query it.
 *
 * This is BACKEND PLUMBING, not user-facing metadata. It is a SYSTEM field — in the same
 * hidden/internal class as `__mj_integration_ContentHash` & the other `__mj_integration_*`
 * columns: metadata-registered only so the engine's `entity.Set(...)`/`entity.Fields` write
 * path is permitted to touch it (so it is NOT an out-of-band "phantom" column the engine
 * writes blind), but NOT surfaced or managed through the metadata-driven framework — not in
 * forms, not user-mappable, not "a field" anyone works with. It is machinery.
 *
 * The things that genuinely ENTER the metadata-driven framework are the columns this gets
 * PROMOTED into: a pervasive key here is turned into a real user-facing, mappable EntityField
 * (IntegrationSchemaSync IOF → RSU ADD COLUMN → CodeGen → md.Refresh) BEFORE the engine maps
 * to it. So: backend staging until promotion, first-class metadata-driven schema after. Only
 * the JSON *values* parked here are ever transient.
 *
 * Gated everywhere by EntityInfo field presence, so it is a no-op on tables that predate
 * the column. RECONCILE CONTRACT (U4): the overflow is reconciled on EVERY sync via
 * {@link reconcileOverflowValue} — the record's CURRENT unmapped keys as JSON, or `null` when it
 * has none. Writing `null` (rather than skipping the write) is what EVICTS a vanished key. A
 * customs-free sync stays byte-identical NOT by skipping the write but by BaseEntity dirty
 * tracking: `Set(column, null)` on an already-`null` column compares null-to-null and produces no
 * UPDATE — only a row that USED to carry overflow and no longer does becomes dirty (the eviction).
 */
export const CUSTOM_OVERFLOW_COLUMN = '__mj_integration_CustomOverflow';

/**
 * Computes the unmapped subset of a record's external fields: every key the source
 * returned that is NOT the SourceFieldName of any active field map.
 *
 * Pure + O(columns) — no per-row allocation beyond the result object, which is empty
 * (and discarded by the caller) for the common no-customs case.
 *
 * Honest limit (documented in gaps.md §2): a field consumed only indirectly — e.g. as a
 * `combine`/`custom` transform input rather than as a map's own SourceFieldName — will
 * also appear here. That is harmless (the value is still in `Fields`); the post-sync
 * promotion stage applies a coverage + novelty filter before it ever creates a column.
 *
 * @param externalFields - the full source record (`ExternalRecord.Fields`)
 * @param mappedSourceFieldNames - SourceFieldName of every active field map
 * @returns the extra keys + values, or an empty object when everything was mapped
 */
export function ComputeUnmappedFields(
    externalFields: Record<string, unknown>,
    mappedSourceFieldNames: ReadonlySet<string>
): Record<string, unknown> {
    const unmapped: Record<string, unknown> = {};
    for (const key of Object.keys(externalFields)) {
        if (!mappedSourceFieldNames.has(key)) {
            unmapped[key] = externalFields[key];
        }
    }
    return unmapped;
}

/** @deprecated Use {@link ComputeUnmappedFields}. */
export function computeUnmappedFields(
    externalFields: Record<string, unknown>,
    mappedSourceFieldNames: ReadonlySet<string>
): Record<string, unknown> {
    return ComputeUnmappedFields(externalFields, mappedSourceFieldNames);
}

/**
 * Whether a computed unmapped-field object carries anything worth persisting. Used by
 * both the per-record write gate and (later) the post-sync RSU trigger gate.
 */
export function HasUnmappedFields(unmapped: Record<string, unknown> | undefined | null): boolean {
    return unmapped != null && Object.keys(unmapped).length > 0;
}

/** @deprecated Use {@link HasUnmappedFields}. */
export function hasUnmappedFields(unmapped: Record<string, unknown> | undefined | null): boolean {
    return HasUnmappedFields(unmapped);
}

/** Mutable per-key accumulator used by {@link foldCustomKeyStats}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CustomKeyAccumulator {
    occurrences: number;
    maxLength: number;
    samples: unknown[];
}

/** Max sample values retained per custom key during sync-time aggregation (bounded memory). */
export const CUSTOM_KEY_SAMPLE_CAP = 20;

/**
 * Out-of-band custom-key aggregation: folds one batch of unmapped-field objects into
 * the per-map accumulator — BEFORE any skip decision, so candidates + sizing stats exist even
 * when the content-hash fast path skips every row (the match hash deliberately excludes
 * unmapped keys). Pure over its inputs (mutates only `agg`); null/undefined values don't count
 * as an occurrence; the per-key value sample is capped for bounded memory. `maxLength` tracks
 * the TRUE longest observed serialized value across every record — the generous-width input
 * for the eventual promoted column.
 */
export function FoldCustomKeyStats(
    unmappedBatch: Array<Record<string, unknown> | undefined | null>,
    agg: Map<string, CustomKeyAccumulator>,
): void {
    for (const unmapped of unmappedBatch) {
        if (!unmapped) continue;
        for (const [key, value] of Object.entries(unmapped)) {
            if (value === null || value === undefined) continue;
            let entry = agg.get(key);
            if (!entry) {
                entry = { occurrences: 0, maxLength: 0, samples: [] };
                agg.set(key, entry);
            }
            entry.occurrences++;
            const serialized = typeof value === 'string'
                ? value
                : typeof value === 'object' ? JSON.stringify(value) : String(value);
            if (serialized.length > entry.maxLength) entry.maxLength = serialized.length;
            if (entry.samples.length < CUSTOM_KEY_SAMPLE_CAP) entry.samples.push(detachSample(value, serialized));
        }
    }
}

/**
 * A copy of a sample that shares no memory with the response text it was parsed from. A string is
 * copied with {@link DetachString}, and a plain object or array is parsed back from its JSON, which
 * is new text. Any other value is kept as is, so column-type inference sees the same type.
 */
function detachSample(value: unknown, serialized: string): unknown {
    if (typeof value === 'string') return DetachString(value);
    if (Array.isArray(value) || isPlainObject(value)) return JSON.parse(serialized);
    return value;
}

function isPlainObject(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** @deprecated Use {@link FoldCustomKeyStats}. */
export function foldCustomKeyStats(
    unmappedBatch: Array<Record<string, unknown> | undefined | null>,
    agg: Map<string, CustomKeyAccumulator>,
): void {
    return FoldCustomKeyStats(unmappedBatch, agg);
}

/**
 * U4 — the value to write to the overflow column when a record is synced: this record's CURRENT
 * unmapped keys as JSON, or `null` when it has none. Returning `null` (instead of skipping the write)
 * is what EVICTS a stale key: when a source column vanishes, the record's unmapped set shrinks (or
 * empties), so re-writing the reconciled value drops the vanished key from the row's overflow instead
 * of leaving the prior JSON behind forever (which would also let the key be phantom-promoted, U3).
 *
 * Byte-identical-safe: a customs-free row's overflow is already `null`, so writing `null` is a no-op
 * under MJ's dirty tracking — only a row that USED to carry overflow and no longer does becomes dirty.
 */
export function ReconcileOverflowValue(
    unmapped: Record<string, unknown> | undefined | null,
): string | null {
    return HasUnmappedFields(unmapped) ? JSON.stringify(unmapped) : null;
}

/** @deprecated Use {@link ReconcileOverflowValue}. */
export function reconcileOverflowValue(
    unmapped: Record<string, unknown> | undefined | null,
): string | null {
    return ReconcileOverflowValue(unmapped);
}
