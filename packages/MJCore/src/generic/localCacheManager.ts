import { BaseSingleton, MJGlobal, MJEventType, IsValueEncrypted, ENCRYPTED_SENTINEL } from "@memberjunction/global";
import { MetadataProviderFor } from "./infoProviderResolution";
import { AggregateResult, DatasetItemFilterType, DatasetResultType, IMetadataProvider, ILocalStorageProvider, LocalStorageWriteOptions, RunQueryResultFieldMetadata } from "./interfaces";
import { InMemoryLocalStorageProvider } from "./InMemoryLocalStorageProvider";
import { AggregateExpression, GetServerSecurityPredicates, RunViewParams, RunViewParametersKey, IsMaterializedDataSource, NormalizeAlternateBaseViewName } from "../views/runView";
import { GetEffectiveAlternateBaseViewName } from "./alternateBaseViews";
import { ViewPropertyValuesKey } from "../views/viewProperties";
import { CompositeFilter } from "./filters/compositeFilter";
import { CanonicalCompositeFilterKey } from "./filters/compositeFilterSQL";
import { LogError, LogStatusEx, LogWarning } from "./logging";
import { BaseEntity, BaseEntityEvent } from "./baseEntity";
import { Metadata } from "./metadata";
import { CompositeKey, KeyValuePair } from "./compositeKey";
import { BufferedEntityChange, EntityEventBatch, EntityEventBatchSet } from "./entityEventBatch";
import type { EntityInfo } from "./entityInfo";

/** Verbose-only status logging — hidden unless verbose logging is enabled */
function LogStatusVerbose(message: string): void {
    LogStatusEx({ message, verboseOnly: true });
}

/**
 * Recursively freezes a value that is about to enter the cache, so consumers holding the
 * same reference cannot mutate shared state.
 *
 * Only invoked when the storage provider reports
 * {@link ILocalStorageProvider.SharesReferences} — a serializing backend (IndexedDB,
 * localStorage, Redis, MMKV) already isolates stored data, and freezing there would
 * needlessly immobilize the caller's own rows.
 *
 * Freezing the ARRAY matters as much as the rows: `results.sort()` / `.push()` on a live
 * cache array silently reorders or grows the cached slot for every later reader.
 *
 * Freezes BEFORE recursing and records each object in `visited`, which terminates cycles.
 * Objects whose full reachable subgraph finishes freezing without throwing are recorded in
 * {@link deeplyFrozenCacheObjects} so subsequent cache writes (`ApplyDifferentialUpdate`,
 * multi-fingerprint saves, `SetDataset`, or derived `SetRunViewResult` slots) skip already
 * deeply-frozen subtrees in O(1) without allocating `Object.values()` arrays, while still
 * descending into objects that an external caller only froze shallowly via `Object.freeze(row)`.
 * In-place slot maintenance also skips carried rows as a whole via {@link fullyFrozenResultArrays}.
 *
 * Two value kinds are skipped, not frozen — accepted residuals:
 * - Binary payloads (`Buffer`/TypedArray/`ArrayBuffer`, e.g. `varbinary` columns): the spec
 *   makes `Object.freeze` THROW on a non-empty view, so attempting it would turn a cache
 *   write into a crash.
 * - `Date` internal slots: `Object.freeze` cannot protect them — `setHours` and friends
 *   still work.
 */
const deeplyFrozenCacheObjects = new WeakSet<object>();

function deepFreezeCacheSubtree(
    target: object,
    visited: WeakSet<object>,
    newlyFrozen: object[]
): void {
    if (
        ArrayBuffer.isView(target) ||
        target instanceof ArrayBuffer ||
        deeplyFrozenCacheObjects.has(target) ||
        visited.has(target)
    ) {
        return;
    }
    // Cycle termination and re-entry short-circuit key off `visited` and `deeplyFrozenCacheObjects`
    // rather than `Object.isFrozen`. Those are not the same test: an object frozen SHALLOWLY by
    // someone else (a caller that ran `Object.freeze(row)` before handing it over) reports frozen
    // while its nested values are still writable, so keying off `isFrozen` would skip the subtree
    // and leave shared state mutable. Only objects whose full subtree completed this walk enter
    // `deeplyFrozenCacheObjects`.
    visited.add(target);
    Object.freeze(target);
    newlyFrozen.push(target);

    if (Array.isArray(target)) {
        const items = target as ReadonlyArray<CacheRowValue>;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item !== null && typeof item === 'object') {
                deepFreezeCacheSubtree(item, visited, newlyFrozen);
            }
        }
        return;
    }

    const record = target as Record<string, CacheRowValue>;
    for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
            const nested = record[key];
            if (nested !== null && typeof nested === 'object') {
                deepFreezeCacheSubtree(nested, visited, newlyFrozen);
            }
        }
    }
}

function deepFreezeCacheValue<T>(value: T): T {
    if (
        value === null ||
        typeof value !== 'object' ||
        ArrayBuffer.isView(value) ||
        value instanceof ArrayBuffer ||
        deeplyFrozenCacheObjects.has(value)
    ) {
        return value;
    }
    const visited = new WeakSet<object>();
    const newlyFrozen: object[] = [];
    deepFreezeCacheSubtree(value, visited, newlyFrozen);
    for (let i = 0; i < newlyFrozen.length; i++) {
        deeplyFrozenCacheObjects.add(newlyFrozen[i]);
    }
    return value;
}

/**
 * Result arrays known to be deeply frozen: a complete walk of the array finished, or the array
 * was built from an array in this set and rows that were deep-frozen. The binary and Date
 * exceptions above apply.
 */
const fullyFrozenResultArrays = new WeakSet<object>();

/** Only the array reached by the walk can be trusted. A getter could return a different array on each read. */
function markResultsFullyFrozen(payload: object): void {
    const results = Object.getOwnPropertyDescriptor(payload, 'results')?.value;
    if (Array.isArray(results) && deeplyFrozenCacheObjects.has(results)) {
        fullyFrozenResultArrays.add(results);
    }
}

/**
 * Caches the `cheapRowKey -> arrayIndex` lookup map per `results` array reference so consecutive
 * row mutations on large cached views reuse the existing index in $O(\Delta)$ instead of rescanning
 * all $N$ rows.
 */
interface CachedResultPkIndex {
    PkSignature: string;
    IndexByKey: Map<string, number>;
    NullPkIndices: number[];
}
const cachedResultPkIndexes = new WeakMap<readonly unknown[], CachedResultPkIndex>();

// ============================================================================
// TYPES AND INTERFACES
// ============================================================================

/**
 * One change for {@link LocalCacheManager.ApplyRowChanges}: `Row` adds or replaces the row with
 * `Key`; `Row: null` removes it.
 */
export interface CachedRowChange {
    Key: CompositeKey;
    Row: Record<string, unknown> | null;
}

/**
 * What an in-place slot rewrite tells the store about the rows it changed, so that the store can
 * freeze only those rows. `priorResults` is the slot's array before the change; `changedRows` are
 * the rows of the new array that did not come from it.
 */
interface InPlaceFreezeHint {
    priorResults: CachedRunViewData['results'];
    changedRows: ReadonlyArray<Record<string, CacheRowValue>>;
}

/**
 * The type of cache entry: dataset, runview, or runquery
 */
export type CacheEntryType = 'dataset' | 'runview' | 'runquery';

/**
 * Information about a cached entry, used for the registry and dashboard display
 */
export interface CacheEntryInfo {
    /** Storage key */
    key: string;
    /** Type of cache entry */
    type: CacheEntryType;
    /** Dataset name, Entity name, or Query name */
    name: string;
    /** For RunView/RunQuery deduplication */
    fingerprint?: string;
    /** Original params (expandable in UI) */
    params?: Record<string, unknown>;
    /** Cache timestamp */
    cachedAt: number;
    /** Last read timestamp */
    lastAccessedAt: number;
    /** Hit count */
    accessCount: number;
    /** Approximate size in bytes */
    sizeBytes: number;
    /** Server timestamp for freshness check */
    maxUpdatedAt?: string;
    /** Row count for cache validation (used with smart cache check) */
    rowCount?: number;
    /** Optional TTL expiry timestamp */
    expiresAt?: number;
    /** Timestamp (epoch ms) when this entry was last verified against the backing database */
    lastVerifiedAt?: number;
}

/**
 * Statistics about the cache
 */
export interface CacheStats {
    /** Total number of cached entries */
    totalEntries: number;
    /** Total size of all cached data in bytes */
    totalSizeBytes: number;
    /** Breakdown by cache entry type */
    byType: Record<CacheEntryType, { count: number; sizeBytes: number }>;
    /** Timestamp of oldest cache entry */
    oldestEntry: number;
    /** Timestamp of newest cache entry */
    newestEntry: number;
    /** Number of cache hits since initialization */
    hits: number;
    /** Number of cache misses since initialization */
    misses: number;
}

/**
 * Structure of cached RunView data stored in the storage provider.
 * Note: rowCount is NOT persisted - it is always derived from results.length
 * to prevent data inconsistency.
 */
export interface CachedRunViewData {
    /**
     * The cached result rows.
     *
     * ⚠️ These rows are SHARED: under a reference-sharing storage provider (see
     * `ILocalStorageProvider.SharesReferences`) they are the same objects held by every reader
     * of this slot, and they are deep-frozen at write time. Mutating one corrupts process-wide
     * state and throws a `TypeError`. Build a new array / new rows instead.
     *
     * Deliberately typed mutable rather than `readonly`: the runtime freeze is the enforcement,
     * and a `readonly` marker here would be a compile break for existing downstream code that
     * reads cache entries — without adding protection the freeze does not already provide.
     */
    results: unknown[];
    /** The maximum __mj_UpdatedAt timestamp from the results */
    maxUpdatedAt: string;
    /** Cached aggregate results, if aggregates were requested */
    aggregateResults?: AggregateResult[];
    /** Total row count from the database — may differ from results.length for paginated queries */
    totalRowCount?: number;
    /**
     * Hash of the entity's field names (in sequence order) at the time the cache entry was written.
     * Used to detect schema changes (e.g., new columns added via migration + CodeGen) that would
     * make the cached data structurally stale even though maxUpdatedAt and rowCount haven't changed.
     * Backward-compatible: entries without this field are served normally (no regression).
     */
    schemaHash?: string;
    /**
     * The newest `__mj_UpdatedAt` (ISO string) across the entity's metadata row and its field rows,
     * written alongside {@link schemaHash}. When two processes sharing a cache disagree on the hash,
     * this says which of them holds the newer metadata, so the older one stops treating the newer
     * one's slots as stale. Absent on entries from writers that predate it or whose metadata
     * carries no timestamps.
     */
    schemaStamp?: string;
    /**
     * Set when the slot was written with {@link CacheWriteOptions.ProviderInternalScaffolding}.
     * Persisted so that in-place slot maintenance (`storeCachedResults`, driven by BaseEntity
     * save/delete events) can carry the exemption FORWARD. Without it, the first save event
     * touching a scaffolding slot would freeze it and break the owner that mutates those rows.
     */
    providerInternalScaffolding?: boolean;
    /** Timestamp (epoch ms) when this entry was initially cached */
    cachedAt?: number;
    /** Timestamp (epoch ms) when this entry was last verified against the backing database */
    lastVerifiedAt?: number;
}

/**
 * Return type for GetRunViewResult and ApplyDifferentialUpdate.
 * Includes rowCount (derived from results.length) and totalRowCount (from the database).
 */
export interface CachedRunViewResult {
    /**
     * The cached result rows — shared and deep-frozen; see {@link CachedRunViewData.results}.
     * Callers that need to transform rows (e.g. GraphQL transport field renaming) must map
     * onto copies: `results.map(r => ({ ...r }))`.
     */
    results: unknown[];
    /** The maximum __mj_UpdatedAt timestamp from the results */
    maxUpdatedAt: string;
    /** Row count - derived from results.length */
    rowCount: number;
    /** Cached aggregate results, if aggregates were requested */
    aggregateResults?: AggregateResult[];
    /** Total row count from the database — may differ from rowCount for paginated queries */
    totalRowCount?: number;
    /**
     * Schema fingerprint captured when these rows were cached, surfaced from the stored payload
     * so in-place maintenance can carry it FORWARD when rewriting the slot (B38). Without it the
     * rewrite drops the hash, and `isSchemaStaleCacheEntry` short-circuits on a missing hash —
     * permanently disabling post-migration drift detection for that slot.
     */
    schemaHash?: string;
    /** Surfaced for the same carry-forward reason as {@link schemaHash}. See {@link CachedRunViewData.schemaStamp}. */
    schemaStamp?: string;
    /**
     * Surfaced from the stored payload so in-place maintenance can carry the freeze exemption
     * forward. See {@link CachedRunViewData.providerInternalScaffolding}.
     */
    providerInternalScaffolding?: boolean;
    /** Timestamp (epoch ms) when this entry was initially cached */
    cachedAt?: number;
    /** Timestamp (epoch ms) when this entry was last verified against the backing database */
    lastVerifiedAt?: number;
}

/** A RunQuery result slot as stored. */
/** Additional result metadata stored alongside cached RunQuery rows so hits match misses. */
export interface CachedRunQueryMetadata {
    appliedParameters?: Record<string, unknown>;
    fields?: RunQueryResultFieldMetadata[];
    pageNumber?: number;
    pageSize?: number;
    renderedSQL?: string;
}

interface CachedRunQueryData {
    results: unknown[];
    maxUpdatedAt: string;
    rowCount?: number;
    queryId?: string;
    queryName?: string;
    appliedParameters?: Record<string, unknown>;
    fields?: RunQueryResultFieldMetadata[];
    pageNumber?: number;
    pageSize?: number;
    renderedSQL?: string;
    /** User who executed the authorized miss that produced this slot (B43 tie-breaker). */
    warmedForUserID?: string;
    /** {@link QueryDefinitionSignature.Hash} the rows were computed under. Absent on older slots. */
    definitionHash?: string;
    /** {@link QueryDefinitionSignature.Stamp} the rows were computed under. */
    definitionStamp?: string;
}

/** A cached RunQuery result, as {@link LocalCacheManager.GetRunQueryResult} returns it. */
export interface CachedRunQuerySlot {
    /**
     * The cached result rows — shared and deep-frozen under a reference-sharing storage
     * provider, exactly like {@link CachedRunViewData.results}. Do not mutate.
     */
    results: unknown[];
    maxUpdatedAt: string;
    rowCount: number;
    queryId?: string;
    queryName?: string;
    appliedParameters?: Record<string, unknown>;
    fields?: RunQueryResultFieldMetadata[];
    pageNumber?: number;
    pageSize?: number;
    renderedSQL?: string;
    /** User who executed the authorized miss that produced this slot (B43 tie-breaker). */
    warmedForUserID?: string;
    /** The definition hash the slot was written under; undefined for slots written without one. */
    definitionHash?: string;
}

/** An entity's schema hash and schema stamp. See {@link CachedRunViewData.schemaStamp}. */
interface SchemaSignature {
    Hash: string;
    Stamp?: string;
}

/**
 * What a saved query's cached results were computed from. A RunQuery slot stores the hash and the
 * stamp it was written under; a read that expects a different hash is a miss. Computed by the
 * database provider from the query metadata it executes (`QueryEngine`), so every process that
 * runs the query agrees on it once it holds the same definition.
 */
export interface QueryDefinitionSignature {
    /** The query the signature describes. Its RunQuery slots are indexed and held by this ID. */
    QueryID: string;
    /**
     * Hash of everything that changes the query's results: its SQL for the platform, the columns
     * that change how that SQL executes, its parameter definitions, and the hashes of the queries
     * it composes.
     */
    Hash: string;
    /**
     * The newest `__mj_UpdatedAt` (ISO string) across the rows the hash covers. When two processes
     * sharing a cache disagree on the hash, this says which of them holds the newer definition.
     */
    Stamp?: string;
}

/**
 * The subject of a signature mismatch: an entity whose RunView slots were written under another
 * schema, or a query whose RunQuery slots were written under another definition.
 */
interface SignatureSubject {
    Kind: 'runview' | 'runquery';
    /** For log messages: the entity name, or the query name (its ID when the name is unknown). */
    Name: string;
    /** The lowercased entity name, or the lowercased query ID. */
    Key: string;
}

/** A cached slot whose signature differs from this process's for the slot's subject. */
interface SignatureMismatch {
    Subject: SignatureSubject;
    /** The slot's hash; empty for a RunQuery slot written before slots carried one. */
    CachedHash: string;
    Current: SchemaSignature;
    /** The slot's stamp is known to be newer than this process's. */
    EntryIsNewer: boolean;
}

/**
 * A hold on writing one subject's shared slots after a signature mismatch. See
 * `LocalCacheManager.handleSchemaMismatch`.
 */
interface SchemaWriteHold {
    /** This process's schema hash when the hold was taken; a different hash ends the hold. */
    OwnHash: string;
    /** Earliest time (ms) of the next permitted write; infinite while this process is behind. */
    NextWriteAt: number;
    /** When a mismatch was last seen for the entity (ms). */
    LastMismatchAt: number;
}

/**
 * Why a RunView slot is being read: to serve it to a caller, or to rewrite it in place after a
 * row changed.
 */
type SlotReadPurpose = 'serve' | 'maintain';

/**
 * Per-write options for the cache write methods.
 */
export interface CacheWriteOptions {
    /**
     * Declares that this slot is **provider-internal scaffolding**: the provider doing the
     * write is its only consumer, and the rows are transient input to that provider's own
     * assembly step rather than data served to arbitrary callers.
     *
     * Such slots are exempt from the defensive deep-freeze. The freeze exists to stop
     * *consumers* from corrupting shared rows they were handed; it buys nothing for rows with
     * a single owner, and it would break owners that legitimately use those rows as scratch
     * space.
     *
     * A dataset item is never such a slot: the rows a dataset read caches are served to later
     * readers (engines; on a server, every client's metadata request). The metadata assembly,
     * which attaches child collections to rows, therefore works on copies of them.
     *
     * **Do not set this to avoid fixing a mutation.** If the rows reach anything other than
     * the writing provider, the correct fix is for the mutator to copy first. Defaults to
     * `false` — caller-facing results are always frozen.
     */
    ProviderInternalScaffolding?: boolean;
}

/**
 * Configuration for the LocalCacheManager
 */
export interface LocalCacheManagerConfig {
    /** Whether caching is enabled */
    enabled: boolean;
    /** Maximum cache size in bytes (default: 150MB) */
    maxSizeBytes: number;
    /** Default TTL in milliseconds (default: 0 = no TTL, rely on event-based invalidation) */
    defaultTTLMs: number;
    /** Eviction policy when cache is full */
    evictionPolicy: 'lru' | 'lfu' | 'fifo';
    /**
     * Maximum percentage of total cache memory (maxSizeBytes) that any single
     * entity's cached results can occupy. When exceeded, the least-recently-accessed
     * entries for that entity are evicted. Default: 50. Set to 0 to disable.
     */
    maxPercentOfCachePerEntity: number;
    /**
     * Ceiling on the size of any ONE cache entry. An entry estimated larger than the
     * ceiling is not cached at all — the write is skipped (logged, data still returned
     * to the caller uncached). Applies to RunView and RunQuery entries.
     *
     * The ceiling exists because an entry that cannot be RETAINED within the budget is
     * worse than no entry: it evicts other entries to make room and is itself evicted on
     * the next store, so the cache churns and nothing is ever served from it.
     *
     * Three modes:
     * - `'auto'` (default): the ceiling is DERIVED from the budget — everything except a
     *   reserve of {@link SINGLE_ENTRY_RESERVE_PERCENT} held back for the rest of the
     *   cache. This is deliberately not a small fixed fraction: a fixed fraction sized for
     *   a small tenant makes the one entity worth caching (the biggest one) permanently
     *   uncacheable, which is the failure this mode exists to avoid. The only entries
     *   `'auto'` declines are entries that genuinely cannot be retained — and the decline
     *   message says which `maxMemoryMB` would admit them.
     * - a positive number: an explicit percentage of `maxSizeBytes`, for an operator who
     *   wants a stricter ceiling than `'auto'`. Clamped to
     *   {@link HARD_MAX_ENTRY_PERCENT} — no configuration may admit an entry that leaves
     *   the cache less free space than one eviction cycle needs.
     * - `0`: no ceiling at all (the original, unguarded behaviour — not recommended).
     */
    maxEntryPercentOfCache: number | 'auto';
    /**
     * Interval in milliseconds for the periodic eviction sweep.
     * Catches entries that should have been evicted (TTL expired) but weren't
     * because no new stores triggered eviction. 0 = disabled.
     * Default: 300000 (5 minutes).
     */
    evictionSweepIntervalMs: number;
    /**
     * Enable verbose cache logging (hits, misses, evictions, memory stats).
     * Default: false.
     */
    verboseLogging: boolean;
}

// ============================================================================
// DEFAULT CONFIGURATION
// ============================================================================

/**
 * Minimum percentage of the cache budget that eviction frees in one pass, so a run of
 * stores near the budget does not trigger an eviction each time. Also the floor under the
 * space any single entry must leave behind it — see {@link HARD_MAX_ENTRY_PERCENT}.
 */
const EVICTION_THRASH_FLOOR_PERCENT = 10;

/**
 * Percentage of the budget held back from any one entry when the per-entry ceiling is
 * derived (`maxEntryPercentOfCache: 'auto'`). The reserve is what keeps the rest of the
 * cache alive alongside one large entry: with it, a store that arrives after the large
 * entry can be satisfied by evicting entries out of the reserve rather than the large
 * entry itself. It MUST be at least {@link EVICTION_THRASH_FLOOR_PERCENT}, or a single
 * eviction pass could not be satisfied without evicting the large entry that eviction
 * was making room around.
 */
const SINGLE_ENTRY_RESERVE_PERCENT = 25;

/**
 * Hard upper bound on the per-entry ceiling, whatever the configuration says. One entry
 * may never occupy so much of the budget that less than one eviction pass' worth of space
 * is left — that is the state in which every store wipes everything else.
 */
const HARD_MAX_ENTRY_PERCENT = 100 - EVICTION_THRASH_FLOOR_PERCENT;

const DEFAULT_CONFIG: LocalCacheManagerConfig = {
    enabled: true,
    maxSizeBytes: 150 * 1024 * 1024, // 150MB
    defaultTTLMs: 0, // No TTL — event-based invalidation is the primary mechanism
    evictionPolicy: 'lru',
    maxPercentOfCachePerEntity: 50,
    maxEntryPercentOfCache: 'auto',
    evictionSweepIntervalMs: 300000, // 5 minutes
    verboseLogging: false,
};

// ============================================================================
// CACHE CHANGE EVENTS (Cross-Server Invalidation)
// ============================================================================

/**
 * Describes a change to a cached entry, used for cross-server cache invalidation
 * via Redis pub/sub. When one server updates a cache entry, this event is published
 * so other servers can react (e.g., reload an engine's in-memory array).
 *
 * @example
 * ```typescript
 * // Register a callback for a specific cache fingerprint
 * const unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
 *     fingerprint,
 *     (event: CacheChangedEvent) => {
 *         console.log(`Cache updated by server ${event.SourceServerId}`);
 *         // Refresh local data...
 *     }
 * );
 *
 * // Later, to stop listening:
 * unsubscribe();
 * ```
 */
export type CacheRowValue = string | number | boolean | Date | object | null | undefined;
export type CachePrimaryKeyValue = string | number | boolean | null;

/**
 * Compact row-level mutation payload broadcast over pub/sub when `LocalCacheManager.ApplyRowChanges`
 * maintains an existing cached `RunView` slot in place.
 *
 * The backing storage key (e.g. Redis) still holds the full authoritative `CachedRunViewData`
 * snapshot for cold-boot and cache-miss reads, while already-warm `BaseEngine` peers apply only
 * the mutated rows in $O(\Delta)$ instead of transferring and re-materializing all $N$ rows.
 */
export interface CacheRowDeltaPayload {
    /** Full row objects for created or updated records, shaped identically to the cached slot rows. */
    upsertedRows: Array<Record<string, CacheRowValue>>;
    /** Primary-key field-value maps for deleted records, e.g. `[{ ID: '...' }]`. */
    deletedPrimaryKeys: Array<Record<string, CachePrimaryKeyValue>>;
    /** Ordered primary-key column names for this entity (supports single and composite PKs). */
    primaryKeyFields: string[];
    /** Post-mutation `maxUpdatedAt` ISO timestamp of the cached slot. */
    maxUpdatedAt: string;
    /** Authoritative post-mutation row count of the cached slot (used by peers to detect drift or missed deltas). */
    rowCount: number;
    /** Authoritative post-mutation `TotalRowCount` of the cached slot. */
    totalRowCount: number;
    /** Entity schema hash (`CachedRunViewData.schemaHash`), validated by peers before applying the delta. */
    schemaHash?: string;
}

export interface CacheChangedEvent {
    /**
     * The cache key that changed. For RunView results, this is the fingerprint
     * generated by {@link LocalCacheManager.GenerateRunViewFingerprint}
     * (format: `EntityName|Filter|OrderBy|MaxRows|StartRow|AggHash[|Connection]`).
     */
    CacheKey: string;

    /**
     * The storage category of the changed entry.
     * One of: `'RunViewCache'`, `'RunQueryCache'`, `'DatasetCache'`, `'Metadata'`, `'default'`.
     */
    Category: string;

    /**
     * What happened to the cache entry.
     * - `'set'` — a new value was stored (create or replace)
     * - `'row_delta'` — one or more rows were upserted/deleted in place (`Data` encodes {@link CacheRowDeltaPayload})
     * - `'removed'` — a single key was deleted
     * - `'category_cleared'` — all keys in the category were deleted
     */
    Action: 'set' | 'removed' | 'category_cleared' | 'row_delta';

    /**
     * UTC Unix timestamp in milliseconds when the change occurred (`Date.now()`).
     */
    Timestamp: number;

    /**
     * The {@link MJGlobal.ProcessUUID} of the server that made the change.
     * Used to filter out self-originated events (a server doesn't need to
     * react to its own mutations).
     */
    SourceServerId: string;

    /**
     * The new cached value as a JSON string, included in the event to avoid
     * a round-trip back to Redis. Only present for `'set'` actions.
     * For `'removed'` and `'category_cleared'` actions, this is `undefined`.
     */
    Data?: string;

    /**
     * Monotonic counter shared by every server, incremented once per shared-cache mutation.
     *
     * For recovery rather than ordering: a subscriber that was disconnected cannot see what pub/sub
     * did not replay, so it records the highest epoch it has seen and compares that with the current
     * value on reconnect to learn whether anything was invalidated meanwhile.
     *
     * Optional — transports without the counter omit it, and consumers that do not reconcile can
     * ignore it.
     */
    Epoch?: number;
}

// ============================================================================
// STORAGE CATEGORIES
// ============================================================================

/**
 * Storage categories for organizing cache data.
 * These map to IndexedDB object stores or localStorage key prefixes.
 */
export const CacheCategory = {
    /** Cache for RunView results */
    RunViewCache: 'RunViewCache',
    /** Cache for RunQuery results */
    RunQueryCache: 'RunQueryCache',
    /** Cache for Dataset results */
    DatasetCache: 'DatasetCache',
    /** Cache for metadata */
    Metadata: 'Metadata',
    /** Default category for uncategorized data */
    Default: 'default'
} as const;

export type CacheCategory = typeof CacheCategory[keyof typeof CacheCategory];

// ============================================================================
// LOCAL CACHE MANAGER
// ============================================================================

/**
 * LocalCacheManager is a singleton that provides a unified caching abstraction
 * for datasets, RunView results, and RunQuery results. It wraps ILocalStorageProvider
 * for actual storage and maintains an internal registry of all cached items.
 *
 * Key features:
 * - Typed methods for datasets, RunViews, and RunQueries
 * - Automatic cache metadata tracking (timestamps, access counts, sizes)
 * - Hit/miss statistics for performance monitoring
 * - Eviction policies (LRU, LFU, FIFO) for memory management
 * - Dashboard-friendly registry queries
 *
 * Usage:
 * ```typescript
 * // Initialize during app startup
 * await LocalCacheManager.Instance.Initialize(storageProvider);
 *
 * // Cache a dataset
 * await LocalCacheManager.Instance.SetDataset('MyDataset', filters, dataset, keyPrefix);
 *
 * // Retrieve cached data
 * const cached = await LocalCacheManager.Instance.GetDataset('MyDataset', filters, keyPrefix);
 * ```
 */
export class LocalCacheManager extends BaseSingleton<LocalCacheManager> {
    /**
     * Returns the singleton instance of LocalCacheManager
     */
    public static get Instance(): LocalCacheManager {
        return super.getInstance<LocalCacheManager>();
    }

    /**
     * True only for result arrays recorded by this cache after a successful freeze walk.
     * A caller's shallow Object.freeze is insufficient. Consumers must still handle Date
     * internal slots, binary buffers and accessors, which a freeze cannot make immutable.
     */
    public static IsFullyFrozenResultArray(rows: readonly object[]): boolean {
        return fullyFrozenResultArrays.has(rows);
    }

    private _storageProvider: ILocalStorageProvider | null = null;

    /**
     * Whether the active storage provider hands back live object references, resolved once at
     * initialization — from the provider's declared {@link ILocalStorageProvider.SharesReferences}
     * when it states one, otherwise measured empirically. Gates the defensive deep-freeze.
     */
    private _sharesReferences: boolean = false;
    private _registry: Map<string, CacheEntryInfo> = new Map();
    private _lastVerifiedAt: Map<string, number> = new Map();
    private _initialized: boolean = false;
    private _initializePromise: Promise<void> | null = null;
    private _stats = { hits: 0, misses: 0 };
    private _config: LocalCacheManagerConfig = { ...DEFAULT_CONFIG };

    /**
     * Per-fingerprint mutation lock. Serializes concurrent read-modify-write
     * operations (RemoveSingleEntity, UpsertSingleEntity) on the same cache entry
     * to prevent lost updates when multiple entity events fire simultaneously
     * (e.g., TransactionGroup batch deletes).
     */
    private _fingerprintLocks = new Map<string, Promise<void>>();

    /** Logged once when a local TTL is configured against a shared store. See {@link runEvictionSweep}. */
    private _sharedTTLWarned = false;

    /** Open entity-event batches. See {@link BeginEntityEventBatch}. */
    private _entityEventBatches = new EntityEventBatchSet();
    /** Save/delete events a batch took when they were raised. See {@link WasTakenByEntityEventBatch}. */
    private _eventsTakenByBatch = new WeakSet<BaseEntityEvent>();

    /**
     * Write holds on entities whose shared slots were found under a different schema, keyed by
     * lowercased entity name. While a hold applies, {@link SetRunViewResult} skips or rate-limits
     * writes of that entity's slots. See {@link handleSchemaMismatch} and {@link mayWriteUnderSchemaHold}.
     */
    private _schemaWriteHolds = new Map<string, SchemaWriteHold>();
    /**
     * How often, at most, a process writes an entity's shared slots while it keeps finding that
     * entity's slots under a schema different from its own. See {@link handleSchemaMismatch}.
     */
    public static readonly SCHEMA_MISMATCH_WRITE_INTERVAL_MS = 60_000;
    /** Schema mismatches already reported, so each entity/hash pair is logged once per process. */
    private _reportedSchemaMismatches = new Set<string>();

    private readonly REGISTRY_KEY = '__MJ_CACHE_REGISTRY__';

    /**
     * Reverse index from entity name to the set of RunView cache fingerprints
     * that contain data for that entity. Enables O(1) lookup when a BaseEntity
     * event fires so we can update all relevant cached results.
     */
    private _entityFingerprintIndex: Map<string, Set<string>> = new Map();

    protected constructor() {
        super();
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    /**
     * Initialize the cache manager with a storage provider.
     * This should be called during app startup after the storage provider is available.
     *
     * Safe to call repeatedly: the cache is initialized once, but **a `config` passed by a later
     * caller is still applied**. That matters because a database provider initializes this manager
     * from inside its own `Config()` — before the host has a chance to pass anything — so a host
     * that hands its settings to `StartupManager` would otherwise have them silently dropped, and
     * every `cacheSettings` knob would be inert. The host's explicit settings win
     * over the provider's implicit initialization, whichever runs first.
     *
     * @param storageProvider - The local storage provider to use for persistence
     * @param config - Optional configuration overrides, applied even when already initialized
     * @returns A promise that resolves when initialization is complete
     */
    public Initialize(
        storageProvider?: ILocalStorageProvider,
        config?: Partial<LocalCacheManagerConfig>
    ): Promise<void> {
        if (this._initialized) {
            if (config) {
                this.UpdateConfig(config);
            }
            return Promise.resolve();
        }

        // Initialization in flight: share it, then apply this caller's settings on top.
        if (this._initializePromise) {
            return config
                ? this._initializePromise.then(() => { this.UpdateConfig(config); })
                : this._initializePromise;
        }

        // First caller - start initialization and store the promise.
        // Fall back to the currently configured storage provider or a fresh in-memory
        // provider when a caller passes only `config` overrides before any provider has
        // initialized the cache manager (e.g. single-node MJServer without Redis).
        const effectiveProvider = storageProvider ?? this._storageProvider ?? new InMemoryLocalStorageProvider();
        this._initializePromise = this.doInitialize(effectiveProvider, config);
        return this._initializePromise;
    }

    /**
     * Decides whether the storage provider hands back live object references — the condition
     * that makes the defensive deep-freeze necessary.
     *
     * Prefers the provider's declared {@link ILocalStorageProvider.SharesReferences}. When a
     * provider does not state one (any implementation written before that property existed),
     * MEASURE it rather than guessing: store a sentinel object, read it back, and compare
     * identity. A reference-sharing store returns the very same object; anything with a
     * serialization or structured-clone boundary returns a copy. This is what keeps the
     * property optional — an external provider that never declares it still gets the correct
     * protection instead of silently losing it to a falsy default.
     *
     * Fails closed to `false` if the probe cannot complete (a provider whose backing store is
     * not ready at init): that matches the pre-freeze behavior rather than immobilizing rows
     * for a provider we could not classify.
     */
    private async resolveSharesReferences(storageProvider: ILocalStorageProvider): Promise<boolean> {
        if (typeof storageProvider.SharesReferences === 'boolean') {
            return storageProvider.SharesReferences;
        }

        const probeKey = '__mj_sharesreferences_probe__';
        const sentinel = { probe: true };
        try {
            await storageProvider.SetItem(probeKey, sentinel, CacheCategory.Default);
            const readBack = await storageProvider.GetItem<typeof sentinel>(probeKey, CacheCategory.Default);
            const shares = readBack === sentinel;
            LogStatusVerbose(
                `[CACHE-INIT] Storage provider "${storageProvider.constructor?.name ?? 'unknown'}" did not declare ` +
                `SharesReferences; probed it as ${shares} (freeze-on-write ${shares ? 'ENABLED' : 'disabled'}).`
            );
            return shares;
        } catch (e) {
            LogError(
                `LocalCacheManager: could not probe SharesReferences on the storage provider; ` +
                `assuming it isolates (freeze-on-write disabled). Declare SharesReferences to be explicit. ${e}`
            );
            return false;
        } finally {
            try {
                await storageProvider.Remove(probeKey, CacheCategory.Default);
            } catch {
                /* best-effort cleanup — a leftover probe key is harmless */
            }
        }
    }

    /**
     * Internal initialization logic - only called once by the first caller
     */
    private async doInitialize(
        storageProvider: ILocalStorageProvider,
        config?: Partial<LocalCacheManagerConfig>
    ): Promise<void> {
        if (config) {
            this._config = { ...this._config, ...config };
        }
        // Resolve the freeze decision BEFORE publishing the provider. The probe awaits I/O, and
        // `_storageProvider` is what every write path reads to decide whether to freeze — so
        // assigning it first opens a window where writes see the new provider paired with the
        // PREVIOUS provider's (or the default `false`) freeze decision. Same ordering bug that
        // `SetStorageProvider` had; fixed here too rather than left as the one asymmetric path.
        this._sharesReferences = await this.resolveSharesReferences(storageProvider);
        this._storageProvider = storageProvider;

        await this.loadRegistry();
        this._initialized = true;

        // Start periodic eviction sweep for TTL-expired entries
        this.startEvictionSweep();

        // Subscribe to BaseEntity events for universal cache invalidation.
        // When any entity is saved/deleted, update all cached RunView results for that entity.
        this.subscribeToBaseEntityEvents();

        this.notifyInitialized();
    }

    private _initializedListeners: Array<() => void> = [];

    /**
     * Runs `listener` once the cache manager is initialized — immediately if it already is.
     * Lets code that ran too early (an engine loaded before startup initialized the cache) finish
     * its cache wiring later instead of never.
     *
     * @param listener - Called once; errors are logged and do not affect other listeners
     */
    public WhenInitialized(listener: () => void): void {
        if (this._initialized) {
            this.runInitializedListener(listener);
            return;
        }
        this._initializedListeners.push(listener);
    }

    private runInitializedListener(listener: () => void): void {
        try {
            listener();
        } catch (e) {
            LogError(`LocalCacheManager.WhenInitialized listener failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private notifyInitialized(): void {
        const listeners = this._initializedListeners;
        this._initializedListeners = [];
        for (const listener of listeners) {
            this.runInitializedListener(listener);
        }
    }

    /**
     * Returns whether the cache manager has been initialized
     */
    public get IsInitialized(): boolean {
        return this._initialized;
    }

    /**
     * Returns the current configuration
     */
    public get Config(): LocalCacheManagerConfig {
        return { ...this._config };
    }

    /**
     * Updates the configuration at runtime, and re-arms the eviction sweep so a changed interval
     * (or a disabled cache) takes effect immediately instead of at the next restart.
     */
    public UpdateConfig(config: Partial<LocalCacheManagerConfig>): void {
        const previousInterval = this._config.evictionSweepIntervalMs;
        const wasEnabled = this._config.enabled;
        this._config = { ...this._config, ...config };
        if (!this._initialized) {
            return; // doInitialize starts the sweep with the merged config
        }
        if (this._config.evictionSweepIntervalMs !== previousInterval || this._config.enabled !== wasEnabled) {
            if (this._config.enabled) {
                this.startEvictionSweep();
            } else {
                this.stopEvictionSweep();
            }
        }
    }

    /**
     * Checks whether caching is enabled for a given entity. Returns the entity's
     * AllowCaching metadata flag. This is the single source of truth for cache
     * eligibility — schema-level opt-in is applied at CodeGen time via the
     * `newEntityDefaults.AllowCachingBySchema` config, which flips this flag when
     * the entity is first inserted into the metadata.
     */
    public IsCachingEnabledForEntity(entityInfo: { AllowCaching: boolean }): boolean {
        return entityInfo.AllowCaching === true;
    }

    /**
     * Replaces the storage provider after initialization. This is needed when
     * the initial provider (e.g., in-memory) needs to be swapped for a
     * persistent provider (e.g., Redis) that becomes available later.
     *
     * Migrates the in-memory registry to the new provider and rebuilds
     * the entity→fingerprint reverse index.
     *
     * @param newProvider - The new storage provider to use
     */
    public async SetStorageProvider(newProvider: ILocalStorageProvider): Promise<void> {
        if (newProvider === this._storageProvider) {
            // Already in use (a host that installed its shared store before startup): migrating
            // every entry onto itself would rewrite — and republish — all of them.
            return;
        }
        // The freeze decision belongs to the ACTIVE provider, not to whichever one happened to be
        // installed at Initialize. A host may still swap stores after initialization (and MJAPI did,
        // before it began installing Redis ahead of metadata), and the two have OPPOSITE reference
        // semantics on
        // every Redis deployment — carrying the old answer forward means freezing rows Redis has
        // already isolated (all of the hazard, none of the protection), or, on the reverse swap,
        // silently dropping the protection.
        //
        // Resolved BEFORE `_storageProvider` is published in both branches: the probe awaits I/O,
        // and write paths read `_storageProvider` to decide whether to freeze, so publishing first
        // would pair the new provider with the old provider's decision for the duration of the probe.
        if (!this._initialized) {
            // Not yet initialized — just set the provider and return
            this._sharesReferences = await this.resolveSharesReferences(newProvider);
            this._storageProvider = newProvider;
            return;
        }

        const oldProvider = this._storageProvider;
        this._sharesReferences = await this.resolveSharesReferences(newProvider);
        this._storageProvider = newProvider;

        // Migrate existing cached data from old provider to new provider
        const entries = this.GetAllEntries();
        let migratedCount = 0;

        for (const entry of entries) {
            try {
                const category = this.getCategoryForType(entry.type);
                const data = await oldProvider?.GetItem(entry.key, category);
                if (data) {
                    await newProvider.SetItem(entry.key, data, category, this.writeOptionsForEntry(entry));
                    migratedCount++;
                }
            } catch (err) {
                LogError(`LocalCacheManager.SetStorageProvider: Failed to migrate key "${entry.key}": ${(err as Error).message}`);
            }
        }

        // Persist the registry to the new provider
        await this.persistRegistry();

        LogStatusVerbose(`LocalCacheManager.SetStorageProvider: Migrated ${migratedCount}/${entries.length} entries to new storage provider`);
    }

    // ========================================================================
    // ENTITY → FINGERPRINT REVERSE INDEX
    // ========================================================================

    /**
     * Extracts the entity name from a RunView fingerprint.
     * Fingerprint format: `Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch[|…]`
     * (built in GenerateRunViewFingerprint below — that array is the ground truth). NOTE:
     * `ResultType` is deliberately NOT a segment; the cache stores plain JSON regardless and
     * transformation happens post-cache. An earlier version of this comment listed it, which
     * would put any new segment-indexing predicate one position off — MaxRows is [3], not [4].
     * @param fingerprint - The RunView cache fingerprint
     * @returns The entity name, or null if the fingerprint is malformed
     */
    protected extractEntityFromFingerprint(fingerprint: string): string | null {
        const pipeIndex = fingerprint.indexOf('|');
        return pipeIndex > 0 ? fingerprint.substring(0, pipeIndex) : null;
    }

    /**
     * Returns true if the fingerprint includes a non-trivial filter (not just '_' or empty).
     * Unfiltered fingerprints can safely have records upserted in-place; filtered ones
     * must be invalidated conservatively since the new data may not match the filter.
     * @param fingerprint - The RunView cache fingerprint
     */
    protected isFilteredFingerprint(fingerprint: string): boolean {
        const parts = fingerprint.split('|');
        return (parts.length >= 2 && parts[1] !== '_' && parts[1] !== '')
            || this.hasOrderBy(parts)
            || this.hasUserSearch(parts)
            || this.hasNarrowingSegment(parts)
            || this.hasAggregates(parts);
    }

    /**
     * Returns true when a cached `RunView` slot identified by `fingerprint` is eligible for
     * in-place maintenance across entity saves (unfiltered, unordered, uncapped, no aggregates
     * or narrowing segments).
     */
    public IsRunViewFingerprintMaintainableOnSave(fingerprint: string): boolean {
        if (!fingerprint || !fingerprint.includes('|')) {
            return false;
        }
        return !this.isSubsetFingerprint(fingerprint) && !this.isFilteredFingerprint(fingerprint);
    }

    /**
     * Returns true if the slot was cached under an ORDER BY (fingerprint segment [2]).
     *
     * An ordered slot's row SET can be maintained in place, but its ORDER cannot: an upsert
     * appends the new row at map-insertion end and leaves re-sorted rows at their old positions,
     * so the slot silently stops honoring the order the caller asked for — wrong for any
     * "first row of the ordered set" consumer. Re-sorting in JS would require reimplementing SQL
     * ORDER BY semantics (collations, NULL ordering, expression sorts), which is exactly the kind
     * of "derive it in JS" shortcut this file keeps having to walk back.
     *
     * DELETE remains maintainable: removing a row preserves the relative order of the rest. This
     * mirrors the filtered-slot asymmetry, and the branch order in
     * processEntityEventForFingerprint (delete is checked before the filtered classification)
     * delivers it without extra wiring. `BaseEngine` already refuses ordered configs for
     * in-place mutation (`canUseImmediateMutation`); this closes the same gap in the raw
     * provider cache. (B42)
     *
     * Maintaining the order in place was built and then withdrawn, so the payoff is on record rather
     * than left to be rediscovered. It is possible for a narrow subset — plain column terms over
     * numeric/date/boolean fields with no NULLs present, where JavaScript and SQL provably agree —
     * but the subset is where the value dies, not the implementation. Of 918 RunView param literals
     * in this repo, 289 carry an ORDER BY, 112 are also unfiltered and uncapped (the only ones a slot
     * could maintain), and roughly 26 fall in that type subset, several of which order on a
     * uniqueidentifier and are refused anyway. The survivors are about a dozen configuration and
     * admin lists — API keys, credentials, view types, schema info — saved rarely, so the saving is a
     * handful of small indexed reads per day. High-write entities gain nothing: every ordered read of
     * MJ: AI Agent Runs, MJ: Conversation Details and MJ: AI Prompt Runs is FILTERED, so their slots
     * land in the invalidate branch regardless. Against that, the cost is a comparator that must keep
     * agreeing with SQL collation and NULL placement across dialects forever, whose failure mode is a
     * silently reordered list in a slot other readers treat as authoritative. Widening it to strings —
     * by far the largest bucket, `Name` — means owning collation per dialect and per column.
     *
     * If you are about to attempt this, the measurement above is the argument not to.
     *
     * @param parts - the fingerprint already split on '|'
     */
    protected hasOrderBy(parts: string[]): boolean {
        const ORDER_BY_INDEX = 2;
        const orderBy = parts[ORDER_BY_INDEX];
        return !!orderBy && orderBy !== '_';
    }

    /**
     * Returns true if the slot was produced by a user search (fingerprint segment [6]).
     *
     * `UserSearchString` generates LIKE / full-text WHERE clauses, so it narrows rows exactly as
     * `ExtraFilter` does — but it lives at index [6], INSIDE the 7-segment base, where neither the
     * `parts[1]` filter check nor `hasNarrowingSegment` (which starts at index 7) was looking.
     *
     * Same bug class as H1/H3, different hiding place: a row-narrowing predicate invisible to the
     * maintainability check. Demonstrated by upserting a non-matching row into a search slot —
     * a search for "annual gala" subsequently served "Totally Unrelated Row". Explorer grid
     * searches are the reachable surface. (N1)
     *
     * @param parts - the fingerprint already split on '|'
     */
    protected hasUserSearch(parts: string[]): boolean {
        const USER_SEARCH_INDEX = 6;
        const search = parts[USER_SEARCH_INDEX];
        return !!search && search !== '_';
    }

    /**
     * Returns true if the slot carries aggregate results (fingerprint segment [5], `aggHash`).
     *
     * ## Why an aggregate slot must be INVALIDATED, not maintained (H2)
     * The aggregate was computed by the DATABASE over the pre-mutation row set. After an in-place
     * upsert/remove there is no way to recompute it in JS for the general case: `COUNT(*)` shifts
     * by one, `SUM`/`AVG` need the mutated row's contribution to the specific expression, and
     * `MAX`/`MIN` may or may not move depending on the value.
     *
     * The first attempt at this fix CARRIED the cached aggregate forward — which was worse than
     * the bug it replaced. Verified live: after a save the slot reported `rows=7` alongside
     * `COUNT(*) = 6`. A caller can detect a MISSING aggregate; it cannot detect a stale one, and
     * the read path reports `Success: true` / `cacheStatus: 'hit'` either way. Silently wrong
     * beats loudly absent only if you never look.
     *
     * So: same treatment as subset slots. The value is not derivable in JS, therefore the slot is
     * dropped and the next read recomputes it against the database.
     *
     * @param parts - the fingerprint already split on '|'
     */
    protected hasAggregates(parts: string[]): boolean {
        const AGG_HASH_INDEX = 5;
        const agg = parts[AGG_HASH_INDEX];
        return !!agg && agg !== '_';
    }

    /**
     * Returns true if the fingerprint carries any segment BEYOND the 7-part base that narrows the
     * result set — i.e. the slot holds fewer rows than an unfiltered read of the same entity would.
     *
     * ## Why this exists (H1/H3)
     * The base fingerprint is `Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch`, and the
     * original filtered-check inspected ONLY `parts[1]`. But two later segments narrow the rows
     * WITHOUT touching that segment:
     *
     *   - `vw:<id>`  — a saved view's `WhereClause` lives ON THE VIEW, not in `params.ExtraFilter`,
     *                  so the filter segment stays `_`. The slot was therefore classified
     *                  unfiltered and UPSERTED IN PLACE on save — serving rows the view's own
     *                  WhereClause excludes. Views are how users are shown a restricted row set,
     *                  so this reads as a data/permission leak, not merely stale data.
     *   - `rls:<h>`  — the per-user Row-Level-Security predicate is appended AFTER the filter
     *                  segment is built. Same misclassification, worse consequence: a save by
     *                  user A was upserted into user B's RLS-scoped slot, injecting a row B's
     *                  predicate excludes. That is an RLS bypass.
     *   - `fls:<h>`  — the slot holds only the columns one permission class may read. Upserting a
     *                  saver's row would put columns into it that its readers may not see (or
     *                  take away ones they may), so it is invalidated like the two above.
     *
     * ## Why it is written as a DENY-by-default allowlist
     * Enumerating the narrowing segments would repeat the original mistake: the next segment
     * someone appends is silently treated as maintainable until it causes a leak. So this
     * enumerates only what is provably SAFE and treats everything else as narrowing:
     *
     *   - `imr:1`     — IgnoreMaxRows WIDENS the set (it removes a cap), so in-place maintenance
     *                   remains valid.
     *   - connection  — the `<driver>://host:port/` suffix is slot IDENTITY, not a predicate.
     *
     * Anything else — present or future — falls through to "narrowing", and the slot is
     * conservatively invalidated on mutation rather than maintained. A new segment can therefore
     * cost a cache refill, but it can never silently serve the wrong rows.
     *
     * @param parts - the fingerprint already split on '|'
     */
    protected hasNarrowingSegment(parts: string[]): boolean {
        const BASE_SEGMENTS = 7;   // Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch
        for (let i = BASE_SEGMENTS; i < parts.length; i++) {
            const seg = parts[i];
            if (!seg) {
                continue;
            }
            if (seg.startsWith('abv:')) {
                return true;           // alternate base view applies a canonical WHERE/JOIN — never maintain in place on save
            }
            if (seg.startsWith('imr:')) {
                continue;          // widens the set — safe to maintain
            }
            if (seg.includes('://')) {
                continue;          // connection identity — not a predicate
            }
            if (seg === 'f:*') {
                // Full-width client projection. `ProviderBase.clientCacheFingerprint` appends an
                // `f:<fields>` segment to EVERY client fingerprint, so omitting this classified
                // 100% of client slots as narrowing — which disabled the client's entire
                // differential-merge path (R1). `f:*` means "all fields", so it narrows neither
                // rows nor columns and is genuinely safe to maintain.
                //
                // A NARROW `f:<a,b,c>` deliberately still falls through to narrowing: upserting a
                // full row into a column-projected slot poisons its shape for the next reader.
                continue;
            }
            return true;           // unknown or known-narrowing segment → do not maintain
        }
        return false;
    }

    /**
     * Returns true if the fingerprint identifies a **subset slot** — a cache entry whose rows are
     * a TRUNCATION (`MaxRows`) or an OFFSET WINDOW (`StartRow`) of the matching set rather than
     * the complete set.
     *
     * Subset slots are safe to STORE and SERVE (a cold read of the slot is exactly what the DB
     * would have returned), but they must NEVER be maintained in place by the BaseEntity
     * save/delete event path:
     *
     *  - **Save/upsert** appends the saved row to the slot, so a `MaxRows: 1` slot grows to 2, 3,
     *    4 … rows — silently violating the caller's own row limit and serving a set that is
     *    neither the first-N nor the full set (one arbitrary original row plus every locally
     *    saved row).
     *  - **Delete/remove** shrinks the slot below the limit, so a `MaxRows: 1` slot serves 0 rows
     *    while the DB still has 47 matching rows to choose a TOP 1 from.
     *
     * Neither can be repaired in JS: deciding whether a newly saved row belongs *inside* the
     * window, and which row it would displace, requires re-running the query's TOP/OFFSET against
     * the database. So we treat subset slots exactly as filtered slots are treated on save —
     * conservatively INVALIDATE and let the next read repopulate from the DB.
     *
     * This is the row-level counterpart to the `totalRowCount` subset-slot handling: the total is
     * maintained across the delta because the DB total is knowable; the ROWS are not, so the slot
     * is dropped instead.
     *
     * Fingerprint format: `Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch[|…]`.
     * Parsing is deliberately conservative — if the segments aren't cleanly numeric (e.g. a filter
     * value containing a literal `|` shifts the positions), we return false and preserve existing
     * behavior rather than over-invalidating. Such a fingerprint is filtered by definition, and
     * filtered slots are already invalidated on save.
     *
     * @param fingerprint - The RunView cache fingerprint
     */
    protected isSubsetFingerprint(fingerprint: string): boolean {
        const parts = fingerprint.split('|');
        if (parts.length < 5) return false;

        // MaxRows: -1 (or 0) means "no limit"; any positive value truncates the set.
        const maxRows = Number(parts[3]);
        if (Number.isFinite(maxRows) && maxRows > 0) return true;

        // StartRow: > 0 means the slot is an offset window, not the head of the set.
        const startRow = Number(parts[4]);
        return Number.isFinite(startRow) && startRow > 0;
    }

    /**
     * Compares a cached RunView entry's schema hash against this process's current field list for
     * the entity (a mismatch follows a migration + CodeGen that added, removed or reordered
     * columns). Entries without a hash, and entities this process cannot resolve, never mismatch.
     * @param fingerprint - The cache fingerprint
     * @param data - The cached data to validate
     * @returns The mismatch, or null when the entry may be served
     */
    private findSchemaMismatch(fingerprint: string, data: CachedRunViewData): SignatureMismatch | null {
        if (!data.schemaHash) return null;

        const entityName = this.extractEntityFromFingerprint(fingerprint);
        if (!entityName) return null;

        const current = this.computeSchemaSignature(undefined, entityName, data.schemaHash);
        if (!current || current.Hash === data.schemaHash) return null;

        return {
            Subject: LocalCacheManager.runViewSubject(entityName),
            CachedHash: data.schemaHash,
            Current: current,
            EntryIsNewer: LocalCacheManager.isNewerSchemaStamp(data.schemaStamp, current.Stamp),
        };
    }

    /** The mismatch subject for an entity's RunView slots. */
    private static runViewSubject(entityName: string): SignatureSubject {
        return { Kind: 'runview', Name: entityName, Key: entityName.trim().toLowerCase() };
    }

    /** The mismatch subject for a query's RunQuery slots. */
    private static runQuerySubject(definition: QueryDefinitionSignature, queryName: string | undefined): SignatureSubject {
        return { Kind: 'runquery', Name: queryName || definition.QueryID, Key: definition.QueryID.trim().toLowerCase() };
    }

    /**
     * True only when both stamps are present and the cached entry's is strictly newer than this
     * process's. Equal or missing stamps leave the order unknown, which counts as not newer.
     */
    private static isNewerSchemaStamp(entryStamp: string | undefined, currentStamp: string | undefined): boolean {
        if (!entryStamp || !currentStamp) {
            return false;
        }
        return LocalCacheManager.timestampMs(entryStamp) > LocalCacheManager.timestampMs(currentStamp);
    }

    /**
     * Decides what a signature mismatch does to the slot: an entity schema mismatch on a RunView
     * slot, or a query definition mismatch on a RunQuery slot. The entry is never served; the
     * question is whether the slot is deleted, which on a shared store may also tell every peer to
     * reload.
     *
     * - Process-local store, or a slot-maintenance read: delete it (`drop`). No other process reads a
     *   local store. A maintenance read happens because a row changed, and a slot that cannot take
     *   the change in place must go, whichever process wrote it.
     * - Shared store, serving read: leave it, and hold back this process's writes of the subject's
     *   slots. Deleting a RunView slot publishes `removed`, every peer engine holding the slot
     *   reloads and rewrites it under its own hash, and processes on either side of a migration keep
     *   doing that to each other. The caller reads the database instead.
     *   - When the slot is known to come from newer metadata, this process is the one out of date.
     *     It stops writing the subject's slots until its own hash changes.
     *   - Otherwise it writes the subject's slots at most once per
     *     {@link SCHEMA_MISMATCH_WRITE_INTERVAL_MS} while mismatches keep appearing. That still
     *     replaces a slot left by older metadata, but a peer running code that deletes mismatched
     *     slots (any release before this check stopped deleting them) gets one slot to delete per
     *     interval instead of one per read. The hold lapses after an interval with no mismatch.
     *     For RunView slots the first replacement waits one interval. For RunQuery slots it is
     *     immediate: no release ever deleted a RunQuery slot over its definition and the category
     *     is not published, so an immediate replacement cannot feed a loop, and waiting would make
     *     every server run an edited query against the database for a full interval.
     */
    private handleSchemaMismatch(mismatch: SignatureMismatch, purpose: SlotReadPurpose, drop: () => Promise<void>): void {
        const shared = this._storageProvider?.SharedAcrossProcesses === true;
        if (!shared || purpose === 'maintain') {
            this.reportSchemaMismatch(mismatch, 'dropping the slot');
            drop().catch(() => {});
            return;
        }
        this.holdSchemaWrites(mismatch);
        this.reportSchemaMismatch(mismatch, LocalCacheManager.describeHeldMismatch(mismatch));
    }

    /** The log text for a mismatch that left the slot in place and took a write hold. */
    private static describeHeldMismatch(mismatch: SignatureMismatch): string {
        const seconds = LocalCacheManager.SCHEMA_MISMATCH_WRITE_INTERVAL_MS / 1000;
        if (mismatch.Subject.Kind === 'runquery') {
            return mismatch.EntryIsNewer
                ? 'another process wrote the slot under a newer query definition. This process runs the query against ' +
                  'the database and stops writing its cache slots until its own definition catches up.'
                : `running the query against the database. While slots under other definitions keep appearing, this ` +
                  `process writes the query's slots at most once every ${seconds}s.`;
        }
        return mismatch.EntryIsNewer
            ? 'another process wrote the slot under newer metadata. This process reads the entity from the database ' +
              'and stops writing its cache slots until its metadata changes. If it started before a migration, restart it.'
            : `reading from the database. While slots under other metadata keep appearing, this process writes the entity's ` +
              `slots at most once every ${seconds}s.`;
    }

    /** The key of a subject's write hold. RunView and RunQuery holds share one map. */
    private static holdKey(subject: SignatureSubject): string {
        return `${subject.Kind}:${subject.Key}`;
    }

    /** Records or extends the write hold for a mismatch seen on a shared store. */
    private holdSchemaWrites(mismatch: SignatureMismatch): void {
        const key = LocalCacheManager.holdKey(mismatch.Subject);
        const now = Date.now();
        const existing = this._schemaWriteHolds.get(key);
        if (mismatch.EntryIsNewer) {
            this._schemaWriteHolds.set(key, { OwnHash: mismatch.Current.Hash, NextWriteAt: Number.POSITIVE_INFINITY, LastMismatchAt: now });
        } else if (existing && existing.OwnHash === mismatch.Current.Hash) {
            existing.LastMismatchAt = now;
        } else {
            const firstWriteDelay = mismatch.Subject.Kind === 'runquery' ? 0 : LocalCacheManager.SCHEMA_MISMATCH_WRITE_INTERVAL_MS;
            this._schemaWriteHolds.set(key, {
                OwnHash: mismatch.Current.Hash,
                NextWriteAt: now + firstWriteDelay,
                LastMismatchAt: now,
            });
        }
    }

    /** Logs a mismatch once per subject and hash pair per process. */
    private reportSchemaMismatch(mismatch: SignatureMismatch, outcome: string): void {
        const key = `${LocalCacheManager.holdKey(mismatch.Subject)}|${mismatch.CachedHash}|${mismatch.Current.Hash}`;
        if (this._reportedSchemaMismatches.has(key)) {
            return;
        }
        this._reportedSchemaMismatches.add(key);
        const label = mismatch.Subject.Kind === 'runquery'
            ? `[CACHE-QUERY-DEFINITION-STALE] Query "${mismatch.Subject.Name}" definition`
            : `[CACHE-SCHEMA-STALE] Entity "${mismatch.Subject.Name}" schema`;
        LogWarning(`${label} differs from a cached slot ` +
            `(cached=${mismatch.CachedHash || '(none)'}, current=${mismatch.Current.Hash}) — ${outcome}`, 'Cache');
    }

    /**
     * Whether a slot of `subject` may be written now, given its write hold (see
     * {@link handleSchemaMismatch}). A permitted write under a rate-limiting hold uses up the
     * interval. The hold is dropped once this process's hash changes (a metadata refresh, or a
     * query edit reaching this process) or, for a rate-limiting hold, once an interval passes with
     * no mismatch.
     */
    private mayWriteUnderSchemaHold(subject: SignatureSubject, currentHash: string): boolean {
        if (this._storageProvider?.SharedAcrossProcesses !== true) {
            return true;
        }
        const key = LocalCacheManager.holdKey(subject);
        const hold = this._schemaWriteHolds.get(key);
        if (!hold) {
            return true;
        }
        const now = Date.now();
        const interval = LocalCacheManager.SCHEMA_MISMATCH_WRITE_INTERVAL_MS;
        const lapsed = hold.NextWriteAt !== Number.POSITIVE_INFINITY && now - hold.LastMismatchAt > interval;
        if (hold.OwnHash !== currentHash || lapsed) {
            this._schemaWriteHolds.delete(key);
            return true;
        }
        if (now < hold.NextWriteAt) {
            return false;
        }
        hold.NextWriteAt = now + interval;
        return true;
    }

    /**
     * The newest `__mj_UpdatedAt` among `rows` as an ISO string, `''` for an empty set, or
     * `undefined` when the rows carry no such column (so the caller can fall back to its own stamp).
     * Mirrors how the RunView fill path stamps a slot.
     */
    public static MaxUpdatedAtOfRows(rows: ReadonlyArray<unknown>): string | undefined {
        let max = Number.NEGATIVE_INFINITY;
        let sawColumn = false;
        for (const row of rows) {
            if (!row || typeof row !== 'object') {
                continue;
            }
            // `UpdatedAt` is the fallback an entity whose view predates the `__mj_` prefix carries.
            // Both cache-write funnels must agree on the stamp they compute, or the same rows get
            // different slot timestamps depending on which path wrote them and every currency check
            // between them misfires.
            const record = row as Record<string, unknown>;
            const raw = record['__mj_UpdatedAt'] !== undefined ? record['__mj_UpdatedAt'] : record['UpdatedAt'];
            if (raw === undefined) {
                continue;
            }
            sawColumn = true;
            if (raw === null) {
                continue;   // new Date(null) is the epoch, not "no timestamp"
            }
            const ms = raw instanceof Date ? raw.getTime() : new Date(raw as string).getTime();
            if (!Number.isNaN(ms) && ms > max) {
                max = ms;
            }
        }
        if (rows.length === 0) {
            return '';
        }
        if (!sawColumn) {
            return undefined;
        }
        return max === Number.NEGATIVE_INFINITY ? '' : new Date(max).toISOString();
    }

    /**
     * Resolves the primary key field names for a given entity name against the provided or default metadata provider.
     */
    private resolveEntityPrimaryKeyFields(entityName?: string, provider?: IMetadataProvider): string[] | undefined {
        if (!entityName) return undefined;
        try {
            const md = provider ?? new Metadata();
            const entity = md.EntityByName(entityName);
            if (entity?.PrimaryKeys && entity.PrimaryKeys.length > 0) {
                return entity.PrimaryKeys.map(pk => pk.Name);
            }
        } catch {
            // fail-safe: ignore errors when metadata is unavailable
        }
        return undefined;
    }

    /**
     * Storage write options for a RunView slot: the entity name as index group, so a shared
     * provider can find the slot from any process, and the time left before the slot's own expiry
     * (external-data-source entities), so a rewrite does not extend it.
     *
     * @param fingerprint - The slot key
     * @param expiresAt - Absolute expiry (ms since epoch), when the slot has one
     * @param pubSubOverride - Compact row-delta payload and action when broadcasting row updates
     * @param primaryKeyFields - Ordered primary-key field names for the entity
     */
    private runViewWriteOptions(
        fingerprint: string,
        expiresAt?: number,
        pubSubOverride?: { pubSubAction: 'row_delta'; pubSubData: string },
        primaryKeyFields?: string[]
    ): LocalStorageWriteOptions {
        const options: LocalStorageWriteOptions = {};
        const entity = this.extractEntityFromFingerprint(fingerprint);
        if (entity) {
            options.IndexGroup = entity;
        }
        if (expiresAt) {
            options.TTLSeconds = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
        }
        if (pubSubOverride) {
            options.pubSubAction = pubSubOverride.pubSubAction;
            options.pubSubData = pubSubOverride.pubSubData;
        }
        if (primaryKeyFields && primaryKeyFields.length > 0) {
            options.PrimaryKeyFields = primaryKeyFields;
        }
        return options;
    }

    /** Storage write options for any registry entry; only RunView slots are indexed. */
    private writeOptionsForEntry(entry: CacheEntryInfo): LocalStorageWriteOptions | undefined {
        if (entry.type === 'runview') {
            return this.runViewWriteOptions(entry.key, entry.expiresAt);
        }
        return entry.expiresAt ? { TTLSeconds: Math.max(1, Math.ceil((entry.expiresAt - Date.now()) / 1000)) } : undefined;
    }

    /**
     * Adds a fingerprint to the entity→fingerprint reverse index.
     * Called when a RunView result is cached.
     */
    private addToEntityIndex(fingerprint: string): void {
        const entity = this.extractEntityFromFingerprint(fingerprint);
        if (!entity) return;
        if (!this._entityFingerprintIndex.has(entity)) {
            this._entityFingerprintIndex.set(entity, new Set());
        }
        this._entityFingerprintIndex.get(entity)!.add(fingerprint);
    }

    /**
     * Removes a fingerprint from the entity→fingerprint reverse index.
     * Called when a RunView result is invalidated.
     */
    private removeFromEntityIndex(fingerprint: string): void {
        const entity = this.extractEntityFromFingerprint(fingerprint);
        if (!entity) return;
        const set = this._entityFingerprintIndex.get(entity);
        if (set) {
            set.delete(fingerprint);
            if (set.size === 0) {
                this._entityFingerprintIndex.delete(entity);
            }
        }
    }

    /**
     * Returns the set of cached fingerprints for a given entity name.
     * Useful for diagnostics and testing.
     */
    public GetFingerprintsForEntity(entityName: string): ReadonlySet<string> {
        return this._entityFingerprintIndex.get(entityName) ?? new Set();
    }

    /**
     * Resolves cached fingerprints for an entity: this process's own index, plus — on a storage
     * provider shared between processes — the slots other processes wrote.
     *
     * A save on server A has to reach slots server B wrote after A booted, because nothing else
     * will: B only hears about A's save through the slots A rewrites. A shared provider therefore
     * answers from its per-entity index ({@link ILocalStorageProvider.GetIndexGroupKeys}) on every
     * call. A provider without that index is process-local or cannot enumerate cheaply, and keeps
     * the older behaviour: the category is listed only when the local index knows nothing.
     */
    private async resolveFingerprintsForEntity(entityName: string): Promise<Set<string> | undefined> {
        if (this._storageProvider?.GetIndexGroupKeys) {
            const shared = await this._storageProvider.GetIndexGroupKeys(CacheCategory.RunViewCache, entityName);
            // The local index is deliberately NOT pruned against the shared group here. A slot this
            // process wrote that the group no longer lists is one that expired or was cleared
            // elsewhere — and peers may still be holding its rows in memory. Keeping it means the
            // next save invalidates it, which is what publishes the `removed` those peers reload
            // on (pinned by localCacheManager.sharedIndex.test.ts). The invalidation then
            // drops it from the index, so that costs one notice per slot, once — not per save.
            // Reviewed as and rejected on that evidence
            for (const fp of shared) {
                this.addToEntityIndex(fp);
            }
            const merged = this._entityFingerprintIndex.get(entityName);
            return merged && merged.size > 0 ? merged : undefined;
        }

        const local = this._entityFingerprintIndex.get(entityName);
        if (local && local.size > 0) return local;

        if (!this._storageProvider?.GetCategoryKeys) return undefined;

        const allKeys = await this._storageProvider.GetCategoryKeys(CacheCategory.RunViewCache);
        const entityPrefix = entityName + '|';
        const remoteFingerprints = allKeys.filter(k => k.startsWith(entityPrefix));
        if (remoteFingerprints.length > 0) {
            LogStatusVerbose(`LocalCacheManager: found ${remoteFingerprints.length} remote cached fingerprint(s) for "${entityName}" via storage provider`);
            const result = new Set(remoteFingerprints);
            // Populate local index so subsequent lookups are O(1) instead of hitting Redis again
            for (const fp of result) {
                this.addToEntityIndex(fp);
            }
            return result;
        }

        return undefined;
    }

    // ========================================================================
    // UNIVERSAL CACHE INVALIDATION (BaseEntity Events)
    // ========================================================================

    /**
     * Subscribes to MJGlobal BaseEntity events to proactively update all cached
     * RunView results when entities are saved or deleted. This ensures ALL cached
     * data stays consistent, not just engine-managed data.
     */
    private subscribeToBaseEntityEvents(): void {
        LogStatusVerbose('LocalCacheManager: Subscribed to BaseEntity events for universal cache invalidation');
        MJGlobal.Instance.GetEventListener(false).subscribe((mjEvent) => {
            if (mjEvent.event !== MJEventType.ComponentEvent) return;
            if (mjEvent.eventCode !== BaseEntity.BaseEventCode) return;

            const entityEvent = mjEvent.args as BaseEntityEvent;
            if (!entityEvent) return;

            // Handle remote-invalidate events with embedded record data
            if (entityEvent.type === 'remote-invalidate') {
                this.HandleRemoteInvalidateEvent(entityEvent).catch((err) => {
                    LogError(`LocalCacheManager.HandleRemoteInvalidateEvent error: ${(err as Error).message}`);
                });
                return;
            }

            // Only react to completed save and delete events
            if (entityEvent.type !== 'save' && entityEvent.type !== 'delete') return;

            // Inside an open batch the change is recorded now and applied when the batch closes.
            if (this.bufferIfBatching(entityEvent)) return;

            // Fire-and-forget to avoid blocking the save/delete operation
            this.HandleBaseEntityEvent(entityEvent).catch((err) => {
                LogError(`LocalCacheManager.HandleBaseEntityEvent error: ${(err as Error).message}`);
            });
        });
    }

    /**
     * Handles a BaseEntity event by updating all cached RunView results for the
     * affected entity. For unfiltered caches, updates the record in-place.
     * For filtered caches, invalidates the cache entry (conservative approach
     * since we can't verify filter match without re-querying).
     *
     * @param entityEvent - The BaseEntity event payload
     */
    protected async HandleBaseEntityEvent(entityEvent: BaseEntityEvent): Promise<void> {
        const baseEntity = entityEvent.baseEntity;
        if (!baseEntity?.EntityInfo?.Name) return;

        if (entityEvent.type === 'delete') {
            await this.invalidateCascadeDeletedRelatedEntities(baseEntity.EntityInfo);
        }
        if (entityEvent.type === 'save' || entityEvent.type === 'delete') {
            await this.invalidateDeclaredColumnDependents(baseEntity.EntityInfo);
        }
        if ((entityEvent.type === 'save' || entityEvent.type === 'delete') && baseEntity.EntityInfo.IsParentType) {
            const activeChainLower = new Set<string>();
            let currChild: BaseEntity | null = baseEntity.ISAChild;
            while (currChild) {
                const cName = currChild.EntityInfo?.Name?.trim().toLowerCase();
                if (cName) {
                    activeChainLower.add(cName);
                }
                currChild = currChild.ISAChild;
            }
            await this.invalidateISADescendantEntities(baseEntity.EntityInfo, activeChainLower);
        }

        const entityName = baseEntity.EntityInfo.Name;

        // Short-circuit: if caching is disabled for this entity, skip the fingerprint scan
        if (!this.IsCachingEnabledForEntity(baseEntity.EntityInfo)) return;

        const fingerprints = await this.resolveFingerprintsForEntity(entityName);
        if (!fingerprints || fingerprints.size === 0) return;

        const primaryKeys = baseEntity.EntityInfo.PrimaryKeys;
        if (!primaryKeys || primaryKeys.length === 0) return;

        // Build a CompositeKey from the entity's primary key fields.
        //
        // CRITICAL for deletes: BaseEntity.Delete() raises the 'delete' event and then
        // immediately calls NewRecord(), wiping the entity's values — and THIS handler
        // runs fire-and-forget async, so by the time it executes, baseEntity.GetAll()
        // returns the wiped new-record state (null PKs) and the guard below would
        // silently skip invalidation, leaving deleted rows visible in every cached
        // filtered RunView (ghost rows). The delete event payload carries the
        // pre-delete snapshot (OldValues) for exactly this reason — prefer it.
        const payload = entityEvent.payload as { OldValues?: Record<string, unknown> } | undefined;
        const record = (entityEvent.type === 'delete' && payload?.OldValues)
            ? payload.OldValues
            : baseEntity.GetAll();
        const key = new CompositeKey();
        key.LoadFromEntityInfoAndRecord(baseEntity.EntityInfo, record);
        if (key.KeyValuePairs.length === 0 || key.KeyValuePairs.some(kv => kv.Value == null)) return;

        LogStatusVerbose(`LocalCacheManager: BaseEntity ${entityEvent.type} event for "${entityName}" PK=${key.ToConcatenatedString()}, updating ${fingerprints.size} cached fingerprint(s)`);

        const fingerprintSnapshot = [...fingerprints];
        const nowISO = new Date().toISOString();

        // Process fingerprints with bounded concurrency — entities with many cached
        // filtered views previously serialized one await per fingerprint, stretching
        // the invalidation window after saves/deletes. Per-fingerprint failures are
        // isolated; the batch size keeps storage-provider pressure bounded.
        const BATCH_SIZE = 8;
        for (let i = 0; i < fingerprintSnapshot.length; i += BATCH_SIZE) {
            const batch = fingerprintSnapshot.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(async (fingerprint) => {
                try {
                    await this.processEntityEventForFingerprint(
                        entityEvent.type,
                        fingerprint,
                        baseEntity,
                        key,
                        nowISO
                    );
                } catch (err) {
                    LogError(`HandleBaseEntityEvent: failed to update fingerprint "${fingerprint}": ${(err as Error).message}`);
                }
            }));
        }
    }

    // ========================================================================
    // ENTITY-EVENT BATCHES
    // ========================================================================

    /**
     * Opens a batch for `owner` (normally a provider), or enters the one already open. Until the
     * matching {@link EndEntityEventBatch}, saves and deletes raised by entities that use `owner`
     * as their provider are recorded instead of applied; closing the batch rewrites each affected
     * slot once. `DatabaseProviderBase.BeginEntityTransaction` opens one for every transaction, so
     * callers rarely need this directly — {@link RunInEntityEventBatch} is the wrapper for bulk
     * writers that do not use a transaction.
     *
     * Every call must be paired with exactly one {@link EndEntityEventBatch}.
     */
    public BeginEntityEventBatch(owner: object): void {
        this._entityEventBatches.Open(owner);
    }

    /**
     * Replaces a RunView slot wholesale while holding the cross-process lock for it.
     *
     * The event-driven path already reads-modifies-writes under that lock; a writer that replaces
     * the same slot outside it can land between a peer's read and its write, and whichever `SET`
     * lands second wins — the engine sweep's fresh rows lost, or the peer's delta lost, and either
     * way the losing state is published to the fleet.
     */
    public async ReplaceRunViewResultLocked(
        fingerprint: string,
        params: RunViewParams,
        results: unknown[],
        maxUpdatedAt: string,
        totalRowCount: number | undefined,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        if (!this._storageProvider || !this._config.enabled) {
            return false;
        }
        // Carry the slot's existing expiry across the replace. An external-data-source slot has one,
        // and a rewrite that dropped it would turn a bounded cache entry into a permanent one
        //.
        const ttlMs = this.remainingTTLForSlot(fingerprint);
        return this.maintainSlotLocked(fingerprint, async () => {
            await this.SetRunViewResult(fingerprint, params, results, maxUpdatedAt, undefined, totalRowCount, provider, ttlMs);
            return true;
        });
    }

    /** Milliseconds left on a slot's expiry, or undefined when it has none. @internal */
    private remainingTTLForSlot(fingerprint: string): number | undefined {
        const expiresAt = this._registry.get(fingerprint)?.expiresAt;
        if (!expiresAt) {
            return undefined;
        }
        return Math.max(1, expiresAt - Date.now());
    }

    /**
     * Abandons `owner`'s batch at any depth and invalidates every slot it touched.
     *
     * For an owner that cannot settle its batch normally: an independent provider instance being
     * released with a transaction still open, or a transaction handle reset after a failure. The
     * buffered rows may or may not have reached the database, so the affected slots are invalidated
     * rather than written, and the entities stop counting as pending — a batch left open makes
     * every cached read of its entities miss, for the life of the process.
     *
     * Never throws. Safe when no batch is open.
     */
    public async AbandonEntityEventBatch(owner: object): Promise<void> {
        const batch = this._entityEventBatches.Abandon(owner);
        if (!batch) {
            return;
        }
        LogWarning(`LocalCacheManager: an entity-event batch was abandoned with ${batch.Changes.length} buffered change(s) across ${batch.TouchedEntities.size} entit${batch.TouchedEntities.size === 1 ? 'y' : 'ies'} — invalidating them, because whether those rows reached the database is unknown`, 'Cache');
        try {
            await this.invalidateBatchEntities(batch);
        } catch (e) {
            LogError(`LocalCacheManager.AbandonEntityEventBatch failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            this._entityEventBatches.ReleasePending(batch);
        }
    }

    /**
     * Leaves one level of `owner`'s batch. Closing the outermost level applies the batch: with
     * every level successful, each affected slot is rewritten once with all its changes; if any
     * level failed (a rollback), the affected slots are invalidated instead, so every server reloads
     * them from the database. Never throws.
     *
     * @param owner - The object passed to {@link BeginEntityEventBatch}
     * @param succeeded - False when the work this level covered was rolled back or failed
     */
    public async EndEntityEventBatch(owner: object, succeeded: boolean): Promise<void> {
        const batch = this._entityEventBatches.Close(owner, succeeded);
        if (!batch) {
            return;
        }
        try {
            await this.applyEntityEventBatch(batch);
        } catch (e) {
            LogError(`LocalCacheManager: applying an entity-event batch failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            this._entityEventBatches.ReleasePending(batch);
        }
    }

    /**
     * Claims a named lease on the storage provider for `ttlMs`: on a shared store only one process
     * gets it per period; on a private store the caller always does. A lease that cannot be
     * checked is reported as not claimed.
     */
    public async TryAcquireSharedLease(name: string, ttlMs: number): Promise<boolean> {
        return (await this.claimLease(name, ttlMs)) === 'claimed';
    }

    /** One lease attempt: claimed, held by another process, or the store could not be asked. */
    private async claimLease(name: string, ttlMs: number): Promise<'claimed' | 'held' | 'error'> {
        const provider = this._storageProvider;
        if (!provider?.TryAcquireLease) {
            return 'claimed';
        }
        try {
            return (await provider.TryAcquireLease(name, ttlMs)) ? 'claimed' : 'held';
        } catch (e) {
            LogWarning(`LocalCacheManager: could not claim lease "${name}" (${e instanceof Error ? e.message : String(e)})`, 'Cache');
            return 'error';
        }
    }

    /**
     * Extends a lease this process already holds, so long-running work keeps its turn. Falls back
     * to re-claiming when the store has no dedicated renewal, which is a no-op for anyone else's
     * lease because the claim is `SET NX`. Never throws.
     *
     * @returns true when the lease is still (or again) held by this process.
     */
    public async RenewSharedLease(name: string, ttlMs: number): Promise<boolean> {
        const provider = this._storageProvider;
        if (!provider?.TryAcquireLease) {
            return true; // no shared store: this process is the only one, and holds it by default
        }
        try {
            const renew = (provider as { RenewLease?: (n: string, ttl: number) => Promise<boolean> }).RenewLease;
            if (renew) {
                return await renew.call(provider, name, ttlMs);
            }
            return await provider.TryAcquireLease(name, ttlMs);
        } catch (e) {
            LogWarning(`LocalCacheManager: could not renew lease "${name}" (${e instanceof Error ? e.message : String(e)})`, 'Cache');
            return false;
        }
    }

    /** Ends a lease claimed with {@link TryAcquireSharedLease}. Never throws. */
    public async ReleaseSharedLease(name: string): Promise<void> {
        try {
            await this._storageProvider?.ReleaseLease?.(name);
        } catch (e) {
            LogWarning(`LocalCacheManager: could not release lease "${name}" (${e instanceof Error ? e.message : String(e)})`, 'Cache');
        }
    }

    /**
     * Waits until this process claims the lease, polling every `pollMs`, for at most `maxWaitMs`.
     * @returns Whether the lease was claimed, and how long the wait took.
     */
    public async WaitForSharedLease(name: string, ttlMs: number, maxWaitMs: number, pollMs: number = 100): Promise<{ Acquired: boolean; WaitedMs: number }> {
        const started = Date.now();
        for (;;) {
            const outcome = await this.claimLease(name, ttlMs);
            if (outcome !== 'held') {
                // An unreachable store coordinates nothing, so waiting on it would only delay the caller.
                return { Acquired: outcome === 'claimed', WaitedMs: Date.now() - started };
            }
            if (Date.now() - started >= maxWaitMs) {
                return { Acquired: false, WaitedMs: Date.now() - started };
            }
            await new Promise(resolve => setTimeout(resolve, pollMs));
        }
    }

    /** True while a batch is open for `owner`. */
    public IsBatchingEntityEvents(owner: object | null | undefined): boolean {
        return this._entityEventBatches.Find(owner) !== undefined;
    }

    /**
     * True when a batch took `entityEvent` as it was raised, so closing that batch maintains every
     * slot indexed for the entity. A listener that reaches its cache write only after an `await`
     * asks this instead of {@link IsBatchingEntityEvents}: by then the batch may have closed, and
     * a write of its own would rewrite the slot once per event.
     */
    public WasTakenByEntityEventBatch(entityEvent: BaseEntityEvent): boolean {
        return this._eventsTakenByBatch.has(entityEvent);
    }

    /**
     * Runs `work` inside an entity-event batch for `owner` and applies the batch when it finishes
     * (as a failure when `work` throws). Use for bulk writes that do not already run in a
     * transaction.
     */
    public async RunInEntityEventBatch<T>(owner: object, work: () => Promise<T>): Promise<T> {
        this.BeginEntityEventBatch(owner);
        let succeeded = false;
        try {
            const result = await work();
            succeeded = true;
            return result;
        } finally {
            await this.EndEntityEventBatch(owner, succeeded);
        }
    }

    /**
     * Records a save/delete in the batch open for the entity's provider.
     * @returns True when the event was taken by a batch (or needs no cache work at all).
     */
    private bufferIfBatching(entityEvent: BaseEntityEvent): boolean {
        const owner = entityEvent.baseEntity?.ProviderToUse;
        if (!this._entityEventBatches.Find(owner)) {
            return false;
        }
        const change = this.captureEntityChange(entityEvent);
        const taken = this._entityEventBatches.Record(owner, change);
        if (taken) {
            this._eventsTakenByBatch.add(entityEvent);
            if (!change) {
                const entityInfo = entityEvent.baseEntity?.EntityInfo;
                if (
                    (entityEvent.type === 'save' || entityEvent.type === 'delete') &&
                    entityInfo?.Name &&
                    Array.isArray(entityInfo.DeclaredColumnDependents) &&
                    entityInfo.DeclaredColumnDependents.length > 0
                ) {
                    this._entityEventBatches.Touch(owner, entityInfo);
                }
            }
        }
        return taken;
    }

    /**
     * True when `fingerprint`'s entity has changes waiting in an open batch. Such a slot is behind
     * what the unit of work has written, so reads treat it as a miss (the database answers,
     * including the uncommitted rows for a reader inside the transaction) and fills are not stored.
     */
    private isPendingInBatch(fingerprint: string): boolean {
        const entityName = this.extractEntityFromFingerprint(fingerprint);
        return entityName !== null && this._entityEventBatches.HasPendingChanges(entityName);
    }

    /**
     * The change a save/delete event describes, captured now — the entity object can change (or,
     * after a delete, be reset) before a batch closes. Null when the event needs no cache work.
     */
    private captureEntityChange(entityEvent: BaseEntityEvent): BufferedEntityChange | null {
        const entityInfo = entityEvent.baseEntity?.EntityInfo;
        if (!entityInfo?.Name || !this.IsCachingEnabledForEntity(entityInfo) || !entityInfo.PrimaryKeys?.length) {
            return null;
        }
        if (entityEvent.type !== 'save' && entityEvent.type !== 'delete') {
            return null;
        }
        // A delete resets the entity right after raising the event; its payload keeps the old values.
        const payload = entityEvent.payload as { OldValues?: Record<string, unknown> } | undefined;
        const record = (entityEvent.type === 'delete' && payload?.OldValues)
            ? payload.OldValues
            : entityEvent.baseEntity.GetAll() as Record<string, unknown>;
        const key = new CompositeKey();
        key.LoadFromEntityInfoAndRecord(entityInfo, record);
        if (key.KeyValuePairs.length === 0 || key.KeyValuePairs.some(kv => kv.Value == null)) {
            return null;
        }
        return { EntityInfo: entityInfo, Type: entityEvent.type, Key: key, Record: record };
    }

    /** Applies a closed batch; see {@link EndEntityEventBatch}. */
    private async applyEntityEventBatch(batch: EntityEventBatch): Promise<void> {
        if (!batch.CanApplyRows) {
            await this.invalidateBatchEntities(batch);
            return;
        }
        const byEntity = new Map<string, BufferedEntityChange[]>();
        for (const change of batch.Changes) {
            const list = byEntity.get(change.EntityInfo.Name) ?? [];
            list.push(change);
            byEntity.set(change.EntityInfo.Name, list);
        }
        const touchedLower = new Set<string>(
            Array.from(byEntity.keys(), k => k.trim().toLowerCase())
        );
        for (const [entityName, changes] of byEntity) {
            await this.applyEntityChanges(entityName, changes);
            const cascadeDelete = changes.find(c => c.Type === 'delete' && c.EntityInfo?.CascadeDeletes);
            if (cascadeDelete) {
                await this.invalidateCascadeDeletedRelatedEntities(cascadeDelete.EntityInfo);
            }
            const parentInfo = changes[0]?.EntityInfo;
            await this.invalidateDeclaredColumnDependents(parentInfo);
            if (parentInfo?.IsParentType) {
                await this.invalidateISADescendantEntities(parentInfo, touchedLower);
            }
        }
        // Uncached source entities have no buffered row in byEntity, but still need their
        // declared-column dependents invalidated when the batch closes (matching the non-batch path).
        for (const [entityName, entityInfo] of batch.TouchedEntities.entries()) {
            if (!byEntity.has(entityName)) {
                await this.invalidateDeclaredColumnDependents(entityInfo);
            }
        }
    }

    /** Invalidates every entity a batch touched — for a batch that failed or was abandoned. */
    private async invalidateBatchEntities(batch: EntityEventBatch): Promise<void> {
        for (const [entityName, entityInfo] of batch.TouchedEntities.entries()) {
            await this.InvalidateEntityCaches(entityName);
            await this.invalidateCascadeDeletedRelatedEntities(entityInfo);
            await this.invalidateDeclaredColumnDependents(entityInfo);
            await this.invalidateISADescendantEntities(entityInfo);
        }
    }

    /**
     * Invalidates cached RunView/dataset slots for IS-A child entities whose SQL views join
     * `entityInfo`'s table when a mutation on `entityInfo` was not accompanied by a row-level
     * update for those children:
     * - Overlapping subtypes (`AllowMultipleSubtypes === true`): sibling subtypes can share the
     *   same parent PK, so any child not in `updatedEntityNamesLower` may hold stale inherited
     *   parent columns and must be invalidated.
     * - Disjoint subtypes (`AllowMultipleSubtypes === false`): a parent PK belongs to at most one
     *   child subtype. If one of `entityInfo.ChildEntities` was already updated in the same
     *   operation (`updatedEntityNamesLower`), sibling child tables cannot contain that PK and stay
     *   cached; if no child was part of the operation (e.g. a bare parent save/delete or a parent-only
     *   remote invalidation), all child subtypes are invalidated.
     */
    private async invalidateISADescendantEntities(
        entityInfo: EntityInfo | null | undefined,
        updatedEntityNamesLower?: ReadonlySet<string>
    ): Promise<void> {
        if (!entityInfo?.IsParentType || !Array.isArray(entityInfo.ChildEntities) || entityInfo.ChildEntities.length === 0) {
            return;
        }
        const directChildren = entityInfo.ChildEntities;
        if (!entityInfo.AllowMultipleSubtypes && updatedEntityNamesLower && updatedEntityNamesLower.size > 0) {
            const anyDirectChildUpdated = directChildren.some(
                c => c?.Name && updatedEntityNamesLower.has(c.Name.trim().toLowerCase())
            );
            if (anyDirectChildUpdated) {
                return;
            }
        }

        const visited = new Set<string>([(entityInfo.Name ?? '').trim().toLowerCase()]);
        const queue: EntityInfo[] = [...directChildren];
        while (queue.length > 0) {
            const child = queue.shift()!;
            const childName = child?.Name?.trim();
            if (!childName) {
                continue;
            }
            const childLower = childName.toLowerCase();
            if (visited.has(childLower)) {
                continue;
            }
            visited.add(childLower);
            if (!updatedEntityNamesLower?.has(childLower)) {
                await this.InvalidateEntityCaches(childName);
            }
            if (Array.isArray(child.ChildEntities) && child.ChildEntities.length > 0) {
                queue.push(...child.ChildEntities);
            }
        }
    }

    /**
     * Invalidates the cached RunView slots of every entity whose declared columns read
     * `entityInfo`, through any number of links ({@link EntityInfo.DeclaredColumnDependents}):
     * their views compute those columns from its rows, which have changed.
     */
    private async invalidateDeclaredColumnDependents(entityInfo: EntityInfo | null | undefined): Promise<void> {
        // Same guard as the other cascades: an event's EntityInfo may be a plain object without metadata.
        const dependents = entityInfo?.DeclaredColumnDependents;
        if (!entityInfo || !Array.isArray(dependents)) {
            return;
        }
        for (const dependent of dependents) {
            await this.InvalidateEntityCaches(dependent.Name, MetadataProviderFor(entityInfo));
        }
    }

    /**
     * When a parent entity with `CascadeDeletes = true` is deleted (e.g. via its generated
     * `spDelete*` stored procedure), the database deletes its `One To Many` child records directly
     * without raising per-child `BaseEntity.Delete()` events. Invalidate cached RunView/dataset
     * slots for those child entities so cascade-deleted rows do not linger in `LocalCacheManager`.
     */
    private async invalidateCascadeDeletedRelatedEntities(entityInfo: EntityInfo | null | undefined): Promise<void> {
        if (!entityInfo?.CascadeDeletes || !Array.isArray(entityInfo.RelatedEntities)) {
            return;
        }
        const parentLower = (entityInfo.Name ?? '').trim().toLowerCase();
        const invalidated = new Set<string>();
        for (const rel of entityInfo.RelatedEntities) {
            const relatedName = rel?.RelatedEntity?.trim();
            if (!relatedName) {
                continue;
            }
            const relType = (rel.Type ?? 'One To Many').trim().toUpperCase();
            if (relType !== 'ONE TO MANY') {
                continue;
            }
            const relatedLower = relatedName.toLowerCase();
            if (relatedLower === parentLower || invalidated.has(relatedLower)) {
                continue;
            }
            invalidated.add(relatedLower);
            await this.InvalidateEntityCaches(relatedName);
        }
    }

    /** Applies one entity's buffered changes to every slot indexed for it, each slot once. */
    private async applyEntityChanges(entityName: string, changes: BufferedEntityChange[]): Promise<void> {
        const fingerprints = await this.resolveFingerprintsForEntity(entityName);
        if (!fingerprints || fingerprints.size === 0) {
            return;
        }
        const snapshot = [...fingerprints];
        const nowISO = new Date().toISOString();
        const savesComplete = LocalCacheManager.everySavedRowComplete(changes); // per change, not per slot
        const BATCH_SIZE = 8;
        for (let i = 0; i < snapshot.length; i += BATCH_SIZE) {
            await Promise.all(snapshot.slice(i, i + BATCH_SIZE).map(async (fingerprint) => {
                try {
                    await this.applyEntityChangesToSlot(fingerprint, changes, nowISO, savesComplete);
                } catch (err) {
                    LogError(`LocalCacheManager: failed to apply batched changes to "${fingerprint}": ${(err as Error).message}`);
                    try {
                        await this.InvalidateRunViewResult(fingerprint);
                    } catch (invalidateErr) {
                        LogError(
                            `LocalCacheManager: failed to invalidate "${fingerprint}" after maintenance error: ${(invalidateErr as Error).message}`,
                        );
                    }
                }
            }));
        }
    }

    /**
     * One slot, several changes: the same decisions {@link processEntityEventForFingerprint} makes
     * per event, made once for the whole list.
     */
    private async applyEntityChangesToSlot(
        fingerprint: string,
        changes: BufferedEntityChange[],
        nowISO: string,
        savesComplete: boolean = LocalCacheManager.everySavedRowComplete(changes),
    ): Promise<void> {
        const hasSave = changes.some(c => c.Type === 'save');
        const structuredFilters = hasSave ? this.extractStructuredFiltersOnly(fingerprint) : null;
        // Subset and aggregate slots cannot be maintained in place; filtered slots cannot take an
        // upsert (unless their only filter is a structured `cf:` filter evaluated below) but can drop deleted rows.
        // A saved row missing columns cannot replace a full-width row either (see RowHasEveryField).
        if (this.isSubsetFingerprint(fingerprint) || this.hasAggregates(fingerprint.split('|'))
            || (hasSave && this.isFilteredFingerprint(fingerprint) && !structuredFilters)
            || !savesComplete) {
            await this.InvalidateRunViewResult(fingerprint);
            return;
        }
        const rowChanges = changes.map(c => {
            if (c.Type !== 'save') {
                return { Key: c.Key, Row: null };
            }
            if (structuredFilters && (!c.Record || !structuredFilters.every(f => f.Evaluate({ '': c.Record })))) {
                return { Key: c.Key, Row: null };
            }
            return { Key: c.Key, Row: c.Record };
        });
        const maintained = await this.ApplyRowChanges(fingerprint, rowChanges, nowISO);
        await this.invalidateIfNotMaintained(fingerprint, maintained);
    }

    /**
     * Handles remote-invalidate events that include recordData (the saved entity as JSON).
     * Updates all cached RunView results for the entity without a server round-trip.
     * For delete events or events without recordData, the cache entries are invalidated
     * so the next RunView call will fetch fresh data from the server.
     */
    protected async HandleRemoteInvalidateEvent(entityEvent: BaseEntityEvent): Promise<void> {
        const payload = entityEvent.payload as { action?: 'save' | 'delete'; recordData?: string; primaryKeyValues?: string } | undefined;
        const entityName = entityEvent.entityName;
        if (!entityName) return;

        // Short-circuit: if caching is disabled for this entity, skip processing.
        // Use the provider attached to the event (from the publisher — e.g. GraphQLDataProvider)
        // so multi-provider client setups resolve metadata against the correct server. Fall back
        // to a default Metadata instance when no provider is attached (single-provider apps);
        // the Metadata helper itself proxies to the global provider with sensible fallbacks.
        const md = entityEvent.provider ?? new Metadata();
        const entityInfo = md.EntityByName(entityName);
        if (payload?.action === 'delete' && entityInfo) {
            await this.invalidateCascadeDeletedRelatedEntities(entityInfo);
        }
        // Every remote-invalidate means the entity's rows changed on another instance or session.
        await this.invalidateDeclaredColumnDependents(entityInfo);
        if ((payload?.action === 'save' || payload?.action === 'delete') && entityInfo?.IsParentType) {
            await this.invalidateISADescendantEntities(entityInfo);
        }
        if (entityInfo && !this.IsCachingEnabledForEntity(entityInfo)) return;

        const fingerprints = await this.resolveFingerprintsForEntity(entityName);
        if (!fingerprints || fingerprints.size === 0) return;

        const action = payload?.action;

        // entityInfo was looked up above for the AllowCaching check
        if (!entityInfo) {
            LogStatusVerbose(`LocalCacheManager: remote-invalidate — entity "${entityName}" not found in metadata, invalidating caches`);
            for (const fp of [...fingerprints]) {
                await this.InvalidateRunViewResult(fp);
            }
            return;
        }

        const primaryKeys = entityInfo.PrimaryKeys;
        if (!primaryKeys || primaryKeys.length === 0) {
            LogStatusVerbose(`LocalCacheManager: remote-invalidate — no PKs for "${entityName}", invalidating ${fingerprints.size} cached fingerprint(s)`);
            for (const fp of [...fingerprints]) {
                await this.InvalidateRunViewResult(fp);
            }
            return;
        }

        const nowISO = new Date().toISOString();
        const fingerprintSnapshot = [...fingerprints];

        // Handle delete: remove the record from all cached results
        if (action === 'delete') {
            const key = this.parseCompositeKeyFromJSON(payload?.primaryKeyValues);
            if (!key) {
                LogStatusVerbose(`LocalCacheManager: remote-invalidate (delete) — no PK values for "${entityName}", invalidating caches`);
                for (const fp of fingerprintSnapshot) {
                    await this.InvalidateRunViewResult(fp);
                }
                return;
            }

            LogStatusVerbose(`LocalCacheManager: remote-invalidate (delete) for "${entityName}" PK=${key.ToConcatenatedString()}, removing from ${fingerprints.size} cached fingerprint(s)`);
            for (const fingerprint of fingerprintSnapshot) {
                try {
                    // Subset slot (MaxRows/StartRow): removing a row would shrink it below the
                    // caller's own row limit while the DB still has rows to fill the window.
                    if (this.hasAggregates(fingerprint.split('|'))) {
                        // The remote DELETE branch checked only isSubsetFingerprint, so an
                        // aggregate slot took RemoveSingleEntity — whose storeCachedResults drops
                        // aggregates on the premise "this path never runs for one". False here.
                        // The slot survived with correct rows and NO aggregates, so later hits
                        // returned Success with nothing for a caller that requested COUNT(*).
                        // Same miss the LOCAL delete branch had; this is the second copy of the
                        // maintenance logic. (N2)
                        await this.InvalidateRunViewResult(fingerprint);
                    } else if (this.isSubsetFingerprint(fingerprint)) {
                        await this.InvalidateRunViewResult(fingerprint);
                    } else {
                        await this.RemoveSingleEntity(fingerprint, key, nowISO);
                    }
                } catch (err) {
                    LogError(`HandleRemoteInvalidateEvent: failed to remove from "${fingerprint}": ${(err as Error).message}`);
                }
            }
            return;
        }

        // Handle save: upsert record data into cached results
        if (action === 'save' && payload?.recordData) {
            try {
                const recordData = JSON.parse(payload.recordData) as Record<string, unknown>;

                // Build CompositeKey from record data using entity PK fields
                const key = this.buildCompositeKeyFromRow(recordData, primaryKeys.map(pk => pk.Name));
                if (key.KeyValuePairs.some(kv => kv.Value == null)) return;

                LogStatusVerbose(`LocalCacheManager: remote-invalidate (save) for "${entityName}" PK=${key.ToConcatenatedString()}, updating ${fingerprints.size} cached fingerprint(s)`);

                const rowComplete = LocalCacheManager.RowHasEveryField(entityInfo, recordData)
                    && !LocalCacheManager.RowContainsPlaintextEncryptedField(entityInfo, recordData); // per row, not per slot
                for (const fingerprint of fingerprintSnapshot) {
                    try {
                        // Subset slot (MaxRows/StartRow) or aggregate slot: upserting/removing would corrupt row limits or aggregates.
                        if (rowComplete && !this.isSubsetFingerprint(fingerprint) && !this.hasAggregates(fingerprint.split('|'))) {
                            if (!this.isFilteredFingerprint(fingerprint) || this.matchesStructuredFilterOnlyFingerprint(fingerprint, recordData)) {
                                await this.UpsertSingleEntity(fingerprint, recordData, key, nowISO);
                            } else if (this.isStructuredFilterOnlyFingerprint(fingerprint)) {
                                await this.RemoveSingleEntity(fingerprint, key, nowISO);
                            } else {
                                await this.InvalidateRunViewResult(fingerprint);
                            }
                        } else {
                            await this.InvalidateRunViewResult(fingerprint);
                        }
                    } catch (err) {
                        LogError(`HandleRemoteInvalidateEvent: failed to update "${fingerprint}": ${(err as Error).message}`);
                    }
                }
            } catch (e) {
                LogError(`HandleRemoteInvalidateEvent: failed to parse recordData for "${entityName}": ${(e as Error).message}`);
                for (const fp of fingerprintSnapshot) {
                    await this.InvalidateRunViewResult(fp);
                }
            }
            return;
        }

        // Fallback: no record data or unrecognized action — invalidate
        LogStatusVerbose(`LocalCacheManager: remote-invalidate (${action || 'unknown'}) for "${entityName}", invalidating ${fingerprints.size} cached fingerprint(s)`);
        for (const fp of fingerprintSnapshot) {
            await this.InvalidateRunViewResult(fp);
        }
    }

    /**
     * Parses a JSON-encoded primaryKeyValues string (array of {FieldName, Value} pairs)
     * into a CompositeKey. Returns null if parsing fails or the string is empty.
     */
    private parseCompositeKeyFromJSON(primaryKeyValuesJSON: string | undefined): CompositeKey | null {
        if (!primaryKeyValuesJSON) return null;
        try {
            const pairs = JSON.parse(primaryKeyValuesJSON) as Array<{ FieldName: string; Value: string }>;
            if (!pairs || pairs.length === 0) return null;
            return CompositeKey.FromKeyValuePairs(pairs.map(p => new KeyValuePair(p.FieldName, p.Value)));
        } catch {
            return null;
        }
    }

    /**
     * Builds a CompositeKey from a plain row object using the specified PK field names.
     */
    private buildCompositeKeyFromRow(row: Record<string, unknown>, pkFieldNames: string[]): CompositeKey {
        const pairs = pkFieldNames.map(fn => new KeyValuePair(fn, row[fn]));
        return CompositeKey.FromKeyValuePairs(pairs);
    }

    /**
     * Delimiter for cheap PK keying. The NUL character (U+0000) is used because it is effectively
     * impossible inside a real PK value. This prevents composite-key collisions: with a space
     * delimiter, composite PKs ("A","B C") and ("A B","C") would both serialize to "A B C" and
     * target the WRONG row in UpsertSingleEntity/RemoveSingleEntity. With NUL they become distinct.
     * This string is only ever compared cheap-key-to-cheap-key (cheapRowKey vs
     * cheapKeyFromCompositeKey), never against CompositeKey.ToConcatenatedString(), so the exact
     * delimiter is internal — only mutual consistency between the two builders matters. Both
     * builders iterate the PK fields in the SAME order: cheapRowKey iterates pkFieldNames (which
     * callers derive from key.KeyValuePairs.map(kv => kv.FieldName)) and cheapKeyFromCompositeKey
     * iterates key.KeyValuePairs directly — so position i refers to the same PK field in both.
     */
    private static readonly ROW_KEY_DELIM = ' ';

    /**
     * Builds a cheap, allocation-free composite-key string for a result row from its PK field
     * values. Used by UpsertSingleEntity/RemoveSingleEntity for their internal dedup Map instead
     * of allocating a CompositeKey + KeyValuePair[] per row. Matching is consistent because both
     * the row keys and the target key (see {@link cheapKeyFromCompositeKey}) use this same format —
     * the string is never compared against CompositeKey.ToConcatenatedString().
     */
    private cheapRowKey(row: Record<string, unknown>, pkFieldNames: string[]): string {
        let s = '';
        for (let i = 0; i < pkFieldNames.length; i++) {
            if (i > 0) s += LocalCacheManager.ROW_KEY_DELIM;
            s += String(row[pkFieldNames[i]] ?? '');
        }
        return s;
    }

    /** Target-key counterpart of {@link cheapRowKey}, built from a CompositeKey's value pairs (same field order). */
    private cheapKeyFromCompositeKey(key: CompositeKey): string {
        const pairs = key.KeyValuePairs;
        let s = '';
        for (let i = 0; i < pairs.length; i++) {
            if (i > 0) s += LocalCacheManager.ROW_KEY_DELIM;
            s += String(pairs[i].Value ?? '');
        }
        return s;
    }

    /**
     * Processes a single fingerprint for a BaseEntity event.
     * Decomposed from HandleBaseEntityEvent for clarity and testability.
     */
    private async processEntityEventForFingerprint(
        eventType: BaseEntityEvent['type'],
        fingerprint: string,
        baseEntity: BaseEntity,
        key: CompositeKey,
        nowISO: string
    ): Promise<void> {
        const keyStr = key.ToConcatenatedString();
        // Subset slots (MaxRows-truncated / StartRow-offset) cannot be maintained in place in
        // EITHER direction — upserting grows them past the caller's own row limit and removing
        // shrinks them below it. Drop the slot and let the next read repopulate it from the DB.
        if (this.isSubsetFingerprint(fingerprint)) {
            LogStatusVerbose(`LocalCacheManager: Invalidating subset (MaxRows/StartRow) cache "${fingerprint.substring(0, 60)}"`);
            await this.InvalidateRunViewResult(fingerprint);
        } else if (this.hasAggregates(fingerprint.split('|'))) {
            // Aggregates go stale on EITHER mutation, so this must precede the delete branch.
            // Removal is safe for the ROWS of a filtered/view slot (a deleted row matches no
            // predicate), which is why delete otherwise maintains in place — but a cached
            // COUNT/SUM/MAX computed by the DB cannot be adjusted in JS, so the slot would serve
            // rows=6 alongside COUNT(*)=7. Drop it and let the next read recompute (H2, delete half).
            LogStatusVerbose(`LocalCacheManager: Invalidating aggregate-bearing cache "${fingerprint.substring(0, 60)}"`);
            await this.InvalidateRunViewResult(fingerprint);
        } else if (eventType === 'delete') {
            LogStatusVerbose(`LocalCacheManager: Removing entity ${keyStr} from cache "${fingerprint.substring(0, 60)}"`);
            const maintained = await this.RemoveSingleEntity(fingerprint, key, nowISO);
            await this.invalidateIfNotMaintained(fingerprint, maintained);
        } else if (!this.isFilteredFingerprint(fingerprint) || this.isStructuredFilterOnlyFingerprint(fingerprint)) {
            // Unfiltered or structured-filter-only (`cf:`) cache: update or remove the record in place,
            // unless the saved row is missing columns or carries decrypted plaintext on an Encrypt=true field
            // (BaseEntity.GetAll() holds in-memory plaintext after Save(), which must never be persisted to shared cache/Redis).
            const entityData = baseEntity.GetAll() as Record<string, unknown>;
            if (
                !LocalCacheManager.RowHasEveryField(baseEntity.EntityInfo, entityData) ||
                LocalCacheManager.RowContainsPlaintextEncryptedField(baseEntity.EntityInfo, entityData)
            ) {
                LogStatusVerbose(`LocalCacheManager: Invalidating "${fingerprint.substring(0, 60)}" — the saved row is missing columns or holds decrypted plaintext`);
                await this.InvalidateRunViewResult(fingerprint);
                return;
            }
            if (!this.isFilteredFingerprint(fingerprint) || this.matchesStructuredFilterOnlyFingerprint(fingerprint, entityData)) {
                LogStatusVerbose(`LocalCacheManager: Upserting entity ${keyStr} in cache "${fingerprint.substring(0, 60)}"`);
                const maintained = await this.UpsertSingleEntity(fingerprint, entityData, key, nowISO);
                await this.invalidateIfNotMaintained(fingerprint, maintained);
            } else {
                LogStatusVerbose(`LocalCacheManager: Removing non-matching entity ${keyStr} from structured-filtered cache "${fingerprint.substring(0, 60)}"`);
                const maintained = await this.RemoveSingleEntity(fingerprint, key, nowISO);
                await this.invalidateIfNotMaintained(fingerprint, maintained);
            }
        } else {
            // Filtered cache: conservatively invalidate (can't verify filter match)
            LogStatusVerbose(`LocalCacheManager: Invalidating filtered cache "${fingerprint.substring(0, 60)}"`);
            await this.InvalidateRunViewResult(fingerprint);
        }
    }

    /**
     * True when `row` has a key for every non-binary field of `entity`, so it may replace the
     * cached copy of its record in place.
     *
     * A save event carries the saver's own values (`GetAll()`), and an object leaves out every
     * field it does not hold: one its user may not read, or one that was never loaded. Upserting
     * such a row into a full-width slot would replace a complete cached row with a partial one,
     * and every later reader of that slot, including users entitled to the missing columns, would
     * be served the row without them. A partial row therefore clears the slot instead, and the
     * next read refills it from the database. Binary fields are not required, because slots
     * leave them out unless asked for.
     *
     * A row is judged against the entity's field list, so without one (no entity metadata on
     * the event, which a real entity always carries) there is nothing to compare and the row is
     * accepted, as before this check existed.
     *
     * @param entity - The saved record's entity
     * @param row - The values the event carries
     */
    public static RowHasEveryField(entity: EntityInfo | null | undefined, row: Record<string, unknown> | null | undefined): boolean {
        if (!row || typeof row !== 'object') {
            return false;
        }
        const fields = entity?.Fields;
        if (!Array.isArray(fields) || fields.length === 0) {
            return true;
        }
        for (const field of fields) {
            if (!field.IsBinaryFieldType && !Object.prototype.hasOwnProperty.call(row, field.Name)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Returns `true` when `entity` declares one or more encrypted fields (`Encrypt && EncryptionKeyID`)
     * and `row` contains a non-empty string value for any such field that is neither ciphertext
     * (`$ENC$...`) nor `ENCRYPTED_SENTINEL`.
     *
     * Used as a defense-in-depth gate so decrypted in-memory entity values (e.g. from
     * `BaseEntity.GetAll()` during `save` events) are never written in plaintext to local or
     * distributed Redis caches.
     */
    public static RowContainsPlaintextEncryptedField(
        entity: EntityInfo | null | undefined,
        row: object | null | undefined,
    ): boolean {
        if (!entity || !row || typeof row !== 'object') {
            return false;
        }
        const encryptedFields = Array.isArray(entity.EncryptedFields)
            ? entity.EncryptedFields
            : Array.isArray(entity.Fields)
              ? entity.Fields.filter(f => f.Encrypt && Boolean(f.EncryptionKeyID))
              : [];
        if (encryptedFields.length === 0) {
            return false;
        }
        const rowMap = row as Record<string, string | number | boolean | null | undefined>;
        for (const field of encryptedFields) {
            if (!field.EncryptionKeyID) continue;
            const val = rowMap[field.Name];
            if (typeof val === 'string' && val.length > 0 && val !== ENCRYPTED_SENTINEL && !IsValueEncrypted(val)) {
                return true;
            }
        }
        return false;
    }

    /** Whether every saved row among `changes` carries every column ({@link RowHasEveryField}) and no plaintext encrypted values. */
    private static everySavedRowComplete(changes: BufferedEntityChange[]): boolean {
        return changes.every(
            c =>
                c.Type !== 'save' ||
                (LocalCacheManager.RowHasEveryField(c.EntityInfo, c.Record) &&
                    !LocalCacheManager.RowContainsPlaintextEncryptedField(c.EntityInfo, c.Record)),
        );
    }

    /**
     * True when a saved row may be written into `fingerprint`'s slot in place: the slot is neither
     * filtered (including row-security and field-security segments) nor a subset — or its only
     * narrowing predicate is a structured `CompositeFilter` (`cf:...`) that `row` satisfies — and
     * the row carries every column ({@link RowHasEveryField}) with no plaintext secrets.
     * Otherwise the slot must be invalidated.
     *
     * @param fingerprint - The slot to maintain
     * @param entity - The saved record's entity
     * @param row - The values the save carries
     */
    public CanUpsertRowIntoSlot(fingerprint: string, entity: EntityInfo | null | undefined, row: Record<string, unknown> | null | undefined): boolean {
        return (!this.isFilteredFingerprint(fingerprint) || this.matchesStructuredFilterOnlyFingerprint(fingerprint, row))
            && !this.isSubsetFingerprint(fingerprint)
            && LocalCacheManager.RowHasEveryField(entity, row)
            && !LocalCacheManager.RowContainsPlaintextEncryptedField(entity, row);
    }

    /**
     * Parses and returns the structured `CompositeFilter` list when `fingerprint`'s only narrowing
     * segment is one or more `cf:<json>` segments (no SQL `ExtraFilter`, `OrderBy`, `UserSearch`,
     * aggregates, or other narrowing segments such as `vw:`, `rls:`, `fls:`, `abv:`, `prm:`, `ds:`,
     * or narrow `f:`). Returns `null` otherwise.
     */
    protected extractStructuredFiltersOnly(fingerprint: string): CompositeFilter[] | null {
        const parts = fingerprint.split('|');
        const BASE_SEGMENTS = 7;
        if (parts.length < BASE_SEGMENTS) {
            return null;
        }
        if ((parts[1] !== '_' && parts[1] !== '')
            || this.hasOrderBy(parts)
            || this.hasUserSearch(parts)
            || this.hasAggregates(parts)) {
            return null;
        }
        const cfSegments: string[] = [];
        for (let i = BASE_SEGMENTS; i < parts.length; i++) {
            const seg = parts[i];
            if (!seg || seg.startsWith('imr:') || seg.includes('://') || seg === 'f:*') {
                continue;
            }
            if (seg.startsWith('cf:')) {
                cfSegments.push(seg.slice(3).replace(/\\u007c/g, '|'));
                continue;
            }
            return null;
        }
        if (cfSegments.length === 0) {
            return null;
        }
        try {
            const filters = cfSegments.map(cfJson => CompositeFilter.FromJSON(cfJson));
            if (filters.some(f => CompositeFilter.HasUnsupportedInMemoryFeatures(f.ToDescriptor()))) {
                return null;
            }
            return filters;
        } catch {
            return null;
        }
    }

    /**
     * Returns true when `fingerprint`'s only narrowing segment is one or more valid structured
     * `CompositeFilter` segments (`cf:<json>`).
     */
    protected isStructuredFilterOnlyFingerprint(fingerprint: string): boolean {
        return this.extractStructuredFiltersOnly(fingerprint) !== null;
    }

    /**
     * Returns true when `fingerprint`'s only narrowing segment is one or more structured
     * `CompositeFilter` segments (`cf:<json>`) and `row` satisfies every such filter in memory.
     * Any SQL `ExtraFilter`, `OrderBy`, `UserSearch`, aggregate, or other narrowing segment
     * (`vw:`, `rls:`, `fls:`, `abv:`, `prm:`, `ds:`, narrow `f:`) returns false.
     */
    protected matchesStructuredFilterOnlyFingerprint(
        fingerprint: string,
        row: Record<string, unknown> | null | undefined
    ): boolean {
        if (!row || typeof row !== 'object') {
            return false;
        }
        const filters = this.extractStructuredFiltersOnly(fingerprint);
        if (!filters) {
            return false;
        }
        try {
            return filters.every(f => f.Evaluate({ '': row }));
        } catch {
            return false;
        }
    }

    /**
     * Handles a save/delete that could not be applied to a slot this process indexed — in practice
     * because the slot expired or was removed by someone else.
     *
     * Rewriting the slot is how peer servers hear about the change: their engines hold the rows in
     * memory and never read the slot again, so a slot that expired while they were running leaves
     * nothing to rewrite and the change would never reach them. Invalidating instead publishes a
     * `removed` event on a shared provider, which makes every peer engine tracking the slot reload
     * it from the database. It also drops the dead fingerprint from this process's index.
     *
     * @param fingerprint - The slot the event was applied to
     * @param maintained - What the in-place upsert/remove reported
     */
    private async invalidateIfNotMaintained(fingerprint: string, maintained: boolean): Promise<void> {
        if (maintained) {
            return;
        }
        LogStatusVerbose(`LocalCacheManager: slot "${fingerprint.substring(0, 60)}" could not be maintained in place — invalidating so peers reload`);
        await this.InvalidateRunViewResult(fingerprint);
    }

    // ========================================================================
    // CROSS-SERVER CACHE CHANGE CALLBACKS
    // ========================================================================

    /**
     * Map from cache fingerprint (or category for category_cleared events) to
     * registered {@link CacheChangedEvent} callbacks. Callbacks are invoked when
     * another server instance modifies the corresponding cached entry via Redis pub/sub.
     */
    private _changeCallbacks: Map<string, Set<(event: CacheChangedEvent) => void>> = new Map();

    /**
     * Registers a callback that fires when a specific cache fingerprint is updated
     * by another server instance. Returns an unsubscribe function to remove the callback.
     *
     * This is the mechanism that powers the `OnDataChanged` callback in {@link RunViewParams}.
     * Engines, components, and other callers can use this to react to cross-server
     * cache invalidation without polling.
     *
     * @param fingerprint - The cache key/fingerprint to watch. For RunView results,
     *                      use {@link GenerateRunViewFingerprint} to build this.
     * @param callback - Function invoked with the {@link CacheChangedEvent} when
     *                   the fingerprint's cached data changes on another server.
     * @returns A function that, when called, removes this specific callback registration.
     *
     * @example
     * ```typescript
     * const fingerprint = cache.GenerateRunViewFingerprint(params, connectionPrefix);
     * const unsubscribe = cache.RegisterChangeCallback(fingerprint, (event) => {
     *     console.log(`Data changed for ${event.CacheKey}`);
     *     // Reload, re-render, etc.
     * });
     *
     * // Later, on cleanup:
     * unsubscribe();
     * ```
     */
    public RegisterChangeCallback(
        fingerprint: string,
        callback: (event: CacheChangedEvent) => void
    ): () => void {
        if (!this._changeCallbacks.has(fingerprint)) {
            this._changeCallbacks.set(fingerprint, new Set());
        }
        this._changeCallbacks.get(fingerprint)!.add(callback);

        return () => {
            const callbacks = this._changeCallbacks.get(fingerprint);
            if (callbacks) {
                callbacks.delete(callback);
                if (callbacks.size === 0) {
                    this._changeCallbacks.delete(fingerprint);
                }
            }
        };
    }

    /**
     * Dispatches a cache change event to all registered callbacks for the affected
     * fingerprint. Called by infrastructure code (e.g., {@link RedisLocalStorageProvider})
     * when another server modifies a cached entry.
     *
     * For `category_cleared` events on the RunView category, dispatches to ALL registered
     * callbacks (they all watch RunView slots); a clear of any other category reaches none.
     *
     * Errors in individual callbacks are caught and logged via {@link LogError}
     * to prevent one bad callback from blocking others.
     *
     * @param event - The cache change event to dispatch
     */
    public DispatchCacheChange(event: CacheChangedEvent): void {
        const sourceShort = event.SourceServerId ? event.SourceServerId.substring(0, 8) : 'unknown';
        LogStatusVerbose(`LocalCacheManager: DispatchCacheChange received — action="${event.Action}", key="${event.CacheKey}", source="${sourceShort}"`);

        if (event.Action === 'category_cleared') {
            // Every registered callback watches a RunView slot (engine configs and RunView
            // OnDataChanged both key on RunView fingerprints), so only clearing that category
            // affects them. Notifying them for a Metadata or Dataset clear as well would make a
            // tool that clears several categories reload every engine once per category.
            if (event.Category !== CacheCategory.RunViewCache) {
                return;
            }
            for (const [, callbacks] of this._changeCallbacks) {
                for (const cb of callbacks) {
                    try {
                        cb(event);
                    } catch (err) {
                        LogError(`OnDataChanged callback error for category_cleared "${event.CacheKey}": ${(err as Error).message}`);
                    }
                }
            }
        } else {
            this._lastVerifiedAt.delete(event.CacheKey);
            if (event.Action === 'row_delta' && event.Data) {
                const existingEntry = this._registry.get(event.CacheKey);
                if (existingEntry) {
                    try {
                        const parsedDelta = JSON.parse(event.Data) as Partial<CacheRowDeltaPayload>;
                        if (typeof parsedDelta.rowCount === 'number') {
                            existingEntry.rowCount = parsedDelta.rowCount;
                        }
                        if (typeof parsedDelta.maxUpdatedAt === 'string') {
                            existingEntry.maxUpdatedAt = parsedDelta.maxUpdatedAt;
                        }
                    } catch {
                        // Best-effort local registry metadata update; callbacks handle invalid payloads safely.
                    }
                }
            }
            // For set/row_delta/removed, dispatch only to callbacks for the specific fingerprint
            const callbacks = this._changeCallbacks.get(event.CacheKey);
            if (callbacks) {
                for (const cb of callbacks) {
                    try {
                        cb(event);
                    } catch (err) {
                        LogError(`OnDataChanged callback error for key "${event.CacheKey}": ${(err as Error).message}`);
                    }
                }
            }
        }
    }

    /**
     * Returns the number of fingerprints that have registered change callbacks.
     * Useful for diagnostics and testing.
     */
    public get ChangeCallbackCount(): number {
        return this._changeCallbacks.size;
    }

    // ========================================================================
    // DATASET CACHING
    // ========================================================================

    /**
     * Stores a dataset in the local cache.
     *
     * @param name - The dataset name
     * @param itemFilters - Optional filters applied to the dataset
     * @param dataset - The dataset result to cache. Deep-frozen on reference-sharing storage,
     *                  like every other cache write funnel — see below.
     * @param keyPrefix - Prefix for the cache key (typically includes connection info)
     */
    public async SetDataset(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        dataset: DatasetResultType,
        keyPrefix: string
    ): Promise<void> {
        if (!this._storageProvider || !this._config.enabled) return;

        const key = this.buildDatasetKey(name, itemFilters, keyPrefix);
        // Estimate size by sampling item result arrays instead of stringifying the entire dataset
        const sizeBytes = Array.isArray(dataset?.Results)
            ? dataset.Results.reduce((sum, item) => sum + this.estimateResultsSize(item.Results), 128)
            : 128;

        // Fourth write funnel, held to the same contract as SetRunViewResult /
        // SetRunQueryResult / storeCachedResults. `GetDataset` hands this object straight back
        // out, so on a reference-sharing provider every reader shares it — the same exposure the
        // other three close. It has no in-repo caller today (GetDatasetByName caches per ITEM via
        // SetRunViewResult), but it is exported public API, so an external caller would otherwise
        // get an unprotected slot with no indication that it differs from the documented rule.
        //
        // Frozen BEFORE the awaited eviction below, for the same reason as the other funnels: a
        // yield point between the decision to cache and the freeze is a window in which the
        // caller can still mutate what is about to become shared state.
        this.freezeRowDataIfProviderSharesReferences(dataset);

        // Check if we need to evict entries
        await this.evictIfNeeded(sizeBytes);

        try {
            // Store the dataset object natively — no JSON.stringify needed. IndexedDB uses
            // structured clone; localStorage / Redis serialize internally.
            await this._storageProvider.SetItem<DatasetResultType>(key, dataset, CacheCategory.DatasetCache);
            await this._storageProvider.SetItem<string>(key + '_date', dataset.LatestUpdateDate.toISOString(), CacheCategory.DatasetCache);

            this.registerEntry({
                key,
                type: 'dataset',
                name,
                params: itemFilters ? { itemFilters } : undefined,
                cachedAt: Date.now(),
                lastAccessedAt: Date.now(),
                accessCount: 1,
                sizeBytes,
                maxUpdatedAt: dataset.LatestUpdateDate.toISOString()
            });
        } catch (e) {
            LogError(`LocalCacheManager.SetDataset failed: ${e}`);
        }
    }

    /**
     * Retrieves a cached dataset.
     *
     * @param name - The dataset name
     * @param itemFilters - Optional filters applied to the dataset
     * @param keyPrefix - Prefix for the cache key
     * @returns The cached dataset or null if not found
     */
    public async GetDataset(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        keyPrefix: string
    ): Promise<DatasetResultType | null> {
        if (!this._storageProvider || !this._config.enabled) return null;

        const key = this.buildDatasetKey(name, itemFilters, keyPrefix);

        try {
            // Native object read — no JSON.parse needed.
            const value = await this._storageProvider.GetItem<DatasetResultType>(key, CacheCategory.DatasetCache);

            if (value) {
                this.recordAccess(key);
                this._stats.hits++;
                return value;
            }
        } catch (e) {
            LogError(`LocalCacheManager.GetDataset failed: ${e}`);
        }

        this._stats.misses++;
        return null;
    }

    /**
     * Gets the timestamp of a cached dataset.
     *
     * @param name - The dataset name
     * @param itemFilters - Optional filters applied to the dataset
     * @param keyPrefix - Prefix for the cache key
     * @returns The cache timestamp or null if not found
     */
    public async GetDatasetTimestamp(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        keyPrefix: string
    ): Promise<Date | null> {
        if (!this._storageProvider) return null;

        const key = this.buildDatasetKey(name, itemFilters, keyPrefix);

        try {
            // The date is stored as an ISO string for forward-compatibility across providers
            // (Redis can't natively round-trip Date; localStorage requires string).
            const dateStr = await this._storageProvider.GetItem<string>(key + '_date', CacheCategory.DatasetCache);
            return dateStr ? new Date(dateStr) : null;
        } catch (e) {
            return null;
        }
    }

    /**
     * Clears a cached dataset.
     *
     * @param name - The dataset name
     * @param itemFilters - Optional filters applied to the dataset
     * @param keyPrefix - Prefix for the cache key
     */
    public async ClearDataset(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        keyPrefix: string
    ): Promise<void> {
        if (!this._storageProvider) return;

        const key = this.buildDatasetKey(name, itemFilters, keyPrefix);

        try {
            await this._storageProvider.Remove(key, CacheCategory.DatasetCache);
            await this._storageProvider.Remove(key + '_date', CacheCategory.DatasetCache);
            this.unregisterEntry(key);
        } catch (e) {
            LogError(`LocalCacheManager.ClearDataset failed: ${e}`);
        }
    }

    /**
     * Checks if a dataset is cached.
     *
     * @param name - The dataset name
     * @param itemFilters - Optional filters applied to the dataset
     * @param keyPrefix - Prefix for the cache key
     * @returns True if the dataset is cached
     */
    public async IsDatasetCached(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        keyPrefix: string
    ): Promise<boolean> {
        if (!this._storageProvider) return false;

        const key = this.buildDatasetKey(name, itemFilters, keyPrefix);

        try {
            const val = await this._storageProvider.GetItem(key, CacheCategory.DatasetCache);
            return val != null;
        } catch (e) {
            return false;
        }
    }

    // ========================================================================
    // RUNVIEW CACHING
    // ========================================================================

    /**
     * Generates a human-readable cache fingerprint for a RunView request.
     * This fingerprint uniquely identifies the query based on its parameters and connection.
     *
     * Format: Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch[|appended…][|connection]
     * (the parts array below is the ground truth). NOTE: resultType is NOT a segment — an older
     * version of this comment listed it, which put every index after [2] off by one; that exact
     * off-by-one trap has already bitten a segment-indexing predicate once (see the note on
     * extractEntityFromFingerprint).
     * Example: Users|Active=1|Name ASC|simple|100|0|a1b2c3d4|localhost
     *
     * @param params - The RunView parameters
     * @param connectionPrefix - Prefix identifying the connection (e.g., server URL) to differentiate caches across connections
     * @param rlsWhereClause - The per-user Row-Level-Security WHERE clause that the provider will
     *   append to this query for the current user. This MUST participate in the fingerprint:
     *   an RLS-scoped read produces a different (smaller) result set than an unscoped read of the
     *   same entity+filter, so they must never share a cache entry. When empty/undefined (the
     *   common case — users with no RLS filter), the fingerprint is byte-for-byte identical to the
     *   pre-RLS format so normal cache sharing is preserved and no existing entries are invalidated.
     * @param flsFieldsKey - Canonical key identifying this user's field-security access on the
     *   entity: lowercased field names, sorted, comma-joined. Opaque here — the caller decides
     *   what goes in it, and `ProviderBase.ComputeRunViewFLSFingerprintKey` is the single place
     *   that decision lives so the two tiers cannot drift.
     *
     *   **Both tiers pass it.** Each slot holds the rows of one permission class: the provider
     *   fetches only the columns the reading user may see, so the field set has to be part of slot
     *   identity on the server exactly as it is in the browser, where rows are stored as the server
     *   returned them and never projected on read. Users with the same allowed set share a slot;
     *   users with different sets never do. That also keeps a user search's row set apart, since
     *   which rows match depends on which columns the reader may search.
     *
     *   Keyed on the ALLOWED set rather than the denied one deliberately: once client metadata is
     *   filtered for restricted users ([#3485](https://github.com/MemberJunction/MJ/issues/3485))
     *   a denied field will not appear in the client's field list at all, so a denied-set key
     *   would be empty and would silently stop segmenting. It also resolves the `f:*` ambiguity
     *   in the projection segment, where "full width" means different columns for different users.
     *
     *   Empty for unrestricted users and non-FLS entities, which appends no segment at all — so
     *   their fingerprints stay byte-identical and keep sharing slots (the `rls:` rule). A
     *   permission change produces a new hash → fresh slot; slots keyed to the old hash strand
     *   until eviction (memory cost, not a leak). Hashed with {@link HashSecuritySegment}.
     * @param datasetSegment - Namespace for dataset-item slots (see the `ds:` append below): keeps
     *   `GetDatasetByName` item caching from colliding with a plain unfiltered read of the same
     *   entity. Appended only when supplied, so ordinary reads keep their pre-existing key.
     * @returns A unique, human-readable fingerprint string
     */
    public GenerateRunViewFingerprint(params: RunViewParams, connectionPrefix?: string, rlsWhereClause?: string, datasetSegment?: string, flsFieldsKey?: string): string {
        const entity = params.EntityName?.trim() || 'Unknown';
        const rawFilter = params.ExtraFilter;
        const filter = (typeof rawFilter === 'string' ? rawFilter : rawFilter ? JSON.stringify(rawFilter) : '').trim();
        const rawOrderBy = params.OrderBy;
        const orderBy = (typeof rawOrderBy === 'string' ? rawOrderBy : rawOrderBy ? JSON.stringify(rawOrderBy) : '').trim();
        // ResultType is intentionally excluded from the fingerprint.
        // The cache always stores plain JSON objects regardless of ResultType.
        // Transformation to entity objects happens post-cache at consumption time.
        //
        // Fields is also intentionally excluded. On cache miss, we always fetch ALL
        // fields from the DB (overriding any caller-specified Fields). This means one
        // cache entry per entity+filter satisfies all field subsets. On cache hit,
        // the caller's Fields list is used to filter columns from the cached data.
        // This avoids N separate cache entries for different field subsets and guarantees
        // a narrow-field query never poisons the cache for a full-field query.
        const maxRows = params.MaxRows ?? -1;
        const startRow = params.StartRow ?? 0;
        const connection = connectionPrefix || '';
        const aggHash = this.generateAggregateHash(params.Aggregates);

        // UserSearchString affects which rows are returned (generates LIKE/FTS WHERE clauses)
        // and MUST be part of the fingerprint to prevent cross-query cache poisoning.
        const userSearch = (params.UserSearchString ?? '').trim();

        // NOTE: a stored view's identity IS part of the fingerprint (appended below as `vw:`).
        // The prior assumption — "views are just containers for entity + filter + orderBy" — is
        // false: a saved view carries its own server-side WhereClause that is NOT reflected in
        // params.ExtraFilter (it's applied later, in InternalRunView). Without the view segment a
        // filtered view and a plain unfiltered read of the same entity produce identical
        // fingerprints and cross-serve — the view is handed the unfiltered slot and returns rows
        // outside its own WhereClause (a correctness/permission leak). See the `vw:` append below.

        // Build human-readable fingerprint with pipe separators
        // Format: Entity|Filter|OrderBy|MaxRows|StartRow|AggHash|UserSearch[|Connection]
        const parts = [
            entity,
            filter || '_',           // Use underscore for empty filter
            orderBy || '_',          // Use underscore for empty orderBy
            maxRows.toString(),
            startRow.toString(),
            aggHash,                 // Aggregate hash (or '_' for no aggregates)
            userSearch || '_'        // User search string (generates LIKE/FTS clauses)
        ];

        // IgnoreMaxRows skips the entity-level UserViewMaxRows TOP cap, so a request with it
        // returns a DIFFERENT (larger) row set than the otherwise-identical default (capped)
        // query for the same entity — the two must never share a cache slot (else the capped
        // result gets served to an IgnoreMaxRows caller, or vice-versa). Appended only when
        // true, so the common case keeps producing the exact pre-existing fingerprint and no
        // existing cache entries are invalidated.
        if (params.IgnoreMaxRows === true) {
            parts.push('imr:1');
        }

        // Binary-width segment. Cached slots are fetched at full width, but "full width" leaves
        // binary columns out unless the caller asks for them (RunViewParams.IncludeBinaryFields,
        // set automatically by ProviderBase when a caller names a binary field in Fields). A slot
        // without binary columns must never answer a request that needs them, so the two widths
        // get separate slots. Appended only when true, so every existing fingerprint stays
        // byte-for-byte identical.
        if (params.IncludeBinaryFields === true) {
            parts.push('bin:1');
        }

        // SkipTotalRowCount segment. A call that skips the fallback COUNT stores a result whose
        // TotalRowCount was never counted, so it must not share a slot with the otherwise
        // identical counted call (each would be served the other's TotalRowCount). Appended only
        // when true, so every existing fingerprint stays byte-for-byte identical. Not allowlisted
        // in hasNarrowingSegment, so such a slot is invalidated on save rather than maintained.
        if (params.SkipTotalRowCount === true) {
            parts.push('strc:1');
        }

        // DataSource segment. RunViewParams.DataSource:'Materialized' routes the read to the entity's
        // materialized snapshot view (GetEffectiveBaseView), a DIFFERENT physical source than the default
        // live base view — so a Live read and a Materialized read of the same entity/filter/orderBy MUST
        // NOT share a cache slot (else one is silently served the other's source). Appended ONLY for the
        // non-default 'Materialized' so every existing (Live/default) fingerprint stays byte-for-byte
        // identical and no existing cache entries are invalidated.
        if (IsMaterializedDataSource(params.DataSource)) {
            parts.push('ds:materialized');
        }

        // AlternateBaseView segment. Routing a read through an alternate base view (explicitly via
        // params.AlternateBaseView or pinned inside a loaded params.ViewEntity's DisplayState JSON)
        // targets a different physical SQL view with its own canonical WHERE/JOIN, so it MUST NOT
        // share a cache slot with the entity's canonical BaseView or another alternate view.
        // Appended only when non-empty so canonical reads keep their exact pre-existing fingerprint.
        const effectiveAbv = NormalizeAlternateBaseViewName(GetEffectiveAlternateBaseViewName(params));
        if (effectiveAbv.length > 0) {
            parts.push(`abv:${effectiveAbv}`);
        }

        // Keyset (AfterKey) seek cursor MUST be part of the fingerprint. Each keyset page
        // sends a different AfterKey but otherwise-identical params; without this, sequential
        // pages collide on the same fingerprint and the dedup/linger layer hands page N+1 the
        // result of page N — freezing the cursor and looping forever. Appended only when present
        // so non-keyset fingerprints stay byte-for-byte identical (no cache invalidation).
        if (params.AfterKey) {
            parts.push(`ak:${params.AfterKey.ToString()}`);
        }

        // Row-Level-Security segment. The provider appends a per-user RLS WHERE clause to the
        // executed SQL AFTER the cache key would otherwise be computed, so without this an
        // RLS-scoped read could collide with (and be served) a cached unscoped result — a data
        // leak. We hash the clause and append it ONLY when non-empty, so users with no RLS filter
        // (the vast majority) keep producing the exact same fingerprint as before and continue to
        // share cache entries unchanged. Distinct RLS clauses (e.g. different {{ScopeResourceID}}
        // substitutions) hash differently and therefore never collide.
        const rls = (rlsWhereClause ?? '').trim();
        if (rls.length > 0) {
            parts.push(`rls:${this.HashSecuritySegment(rls)}`);
        }

        // Server-authored PreRunView security predicates (Finding 427): attached via the
        // AttachServerSecurityPredicate Symbol channel. Hash into the fingerprint so callers
        // with different server security predicates never share a cache slot, and
        // hasNarrowingSegment classifies the slot as filtered.
        const serverSecurityPredicates = GetServerSecurityPredicates(params);
        if (serverSecurityPredicates.length > 0) {
            parts.push(`sec:${this.HashSecuritySegment(serverSecurityPredicates.join(' AND '))}`);
        }

        // Field-Level-Security segment — the column counterpart of `rls:`.
        //
        // A slot holds the columns one permission class may read, on both tiers: the server
        // fetches only the reader's allowed columns, and a browser stores rows exactly as the
        // server returned them. So the field set is part of slot identity, and a user is only
        // ever served a slot filled for the same allowed set. Without it, a user whose access is
        // tightened keeps being served a slot with the column in it (the currency check compares
        // maxUpdatedAt and rowCount only, neither of which notices a column), and a restricted
        // reader's narrow rows would be served to an unrestricted one.
        // ProviderBase.ComputeRunViewFLSFingerprintKey decides what the key contains.
        //
        // Appended ONLY when non-empty, so unrestricted users and non-FLS entities keep
        // byte-identical fingerprints and shared slots (the rls: rule).
        const fls = (flsFieldsKey ?? '').trim();
        if (fls.length > 0) {
            parts.push(`fls:${this.HashSecuritySegment(fls)}`);
        }

        // Stored-view identity. A saved view's WhereClause/OrderBy live on the view, not in
        // params.ExtraFilter, so a view run and a plain entity read (or a different view) can
        // otherwise collide on the same fingerprint and be cross-served the wrong rows. Keyed by
        // ViewID / ViewName / the passed ViewEntity's PK. Appended ONLY when a view identifier is
        // present, so plain entity+filter queries keep the exact pre-existing fingerprint (no cache
        // invalidation). Per-view rendering is deterministic; per-user row scoping is the separate
        // `rls:` segment above.
        const viewKey = (params.ViewID || params.ViewName || params.ViewEntity?.PrimaryKey?.ToConcatenatedString() || '').trim();
        if (viewKey.length > 0) {
            parts.push(`vw:${viewKey}`);
        }

        // View-property segment. A stored view's property values (RunViewParams.Properties and
        // ServerProperties) each add a predicate the provider builds, so one chapter's run must
        // never be served another chapter's slot. On the server the provider has already replaced
        // both with the resolved values (token defaults included) before this runs. The values go
        // in as canonical JSON rather than a hash: a 32-bit hash of values a client partly chooses
        // could be steered onto another run's slot. Appended ONLY when a value is present, so every
        // run without properties keeps its exact fingerprint.
        const propertyKey = ViewPropertyValuesKey(params.Properties, params.ServerProperties);
        if (propertyKey.length > 0) {
            parts.push(`vp:${propertyKey}`);
        }

        // Bound-parameter segment (RunViewParams.Parameters). Two calls that share the same
        // parameterized ExtraFilter template (e.g. `Status = @status`) but supply different bound
        // values must never share a cache slot, and a parameterized view is a narrowed view
        // (`hasNarrowingSegment` checks index >= 7). Appended ONLY when at least one defined
        // parameter is present, so non-parameterized calls keep their exact fingerprint.
        const paramsKey = RunViewParametersKey(params.Parameters);
        if (paramsKey.length > 0) {
            parts.push(`prm:${paramsKey}`);
        }

        const filterKey = CanonicalCompositeFilterKey(params.Filter);
        if (filterKey.length > 0) {
            parts.push(`cf:${filterKey.replace(/\|/g, '\\u007c')}`);
        }

        // Dataset namespace. `GetDatasetByName` caches each dataset ITEM's rows through this same
        // builder, supplying only entity + the item's WhereClause — and every shipped item has a
        // NULL WhereClause, so without this segment a dataset item emits the identical fingerprint
        // to a plain unfiltered read of the same entity and the two silently share one slot.
        //
        // Dataset items may also project columns (`DatasetItem.Columns`), where a RunView slot is
        // always the full field set — so the two are not interchangeable in shape either.
        //
        // Appended ONLY when supplied, so ordinary reads keep their exact pre-existing key and no
        // existing cache entry is invalidated by this change.
        const dataset = (datasetSegment ?? '').trim();
        if (dataset.length > 0) {
            parts.push(`ds:${dataset}`);
        }

        // Only include connection if provided
        if (connection) {
            parts.push(connection);
        }

        return parts.join('|');
    }

    /**
     * Generates a hash string representing the aggregate expressions.
     * This ensures different aggregate configurations get different fingerprints.
     * @param aggregates - The aggregate expressions array
     * @returns A hash string, or '_' if no aggregates
     */
    private generateAggregateHash(aggregates: AggregateExpression[] | undefined): string {
        if (!aggregates || aggregates.length === 0) {
            return '_';
        }

        // Create a deterministic string from aggregates (sorted by expression for consistency)
        const aggString = aggregates
            .map(a => `${a.expression}:${a.alias || ''}`)
            .sort()
            .join(';');

        return this.simpleHash(aggString);
    }

    /**
     * Reorders cached AggregateResults to match the CALLER's requested Aggregates[] order.
     *
     * The aggregate fingerprint (see {@link generateAggregateHash}) is deliberately
     * order-insensitive — it sorts the aggregates — so two semantically-identical views
     * requested as [A,B] and [B,A] share a single cache slot (cache-efficient). But the
     * {@link RunViewResult.AggregateResults} contract is "in same order as input Aggregates
     * array" — PER caller. A slot warmed as [A,B] therefore hands a [B,A] caller its results
     * in the wrong order unless we remap on the way out. This does that remap.
     *
     * Matching is by (expression, effective alias) — the same identity that produced the
     * aggHash (a result's alias defaults to its expression when the request omitted one).
     * Fail-safe: returns the input unchanged when there are no aggregates to reorder, the
     * counts differ, or any aggregate can't be matched — so a remap is never able to drop or
     * fabricate a result.
     */
    public ReorderAggregateResultsToRequest(
        cachedResults: AggregateResult[] | undefined,
        requestedAggregates: AggregateExpression[] | undefined
    ): AggregateResult[] | undefined {
        if (!cachedResults || cachedResults.length === 0 || !requestedAggregates || requestedAggregates.length === 0) {
            return cachedResults;
        }
        if (cachedResults.length !== requestedAggregates.length) {
            return cachedResults; // shape mismatch — don't risk a bad remap
        }
        const key = (expression: string, alias: string): string => `${expression} ${alias}`;
        const remaining = new Map<string, AggregateResult>();
        for (const r of cachedResults) {
            remaining.set(key(r.expression, r.alias), r);
        }
        const reordered: AggregateResult[] = [];
        for (const agg of requestedAggregates) {
            const k = key(agg.expression, agg.alias || agg.expression);
            const match = remaining.get(k);
            if (!match) {
                return cachedResults; // can't confidently remap — leave as-is
            }
            remaining.delete(k);
            reordered.push(match);
        }
        return reordered;
    }

    /**
     * A 128-bit hash, as 32 hex characters, of a security key that becomes part of a slot's
     * identity: the `rls:` and `fls:` fingerprint segments, and the field-security key a browser
     * sends with its cache status.
     *
     * These keys decide which users may share a slot, so two different keys must not land on the
     * same value. The 32-bit {@link simpleHash} used for the other segments is too short for that:
     * at a few tens of thousands of distinct row filters a collision becomes likely, and a
     * collision here serves one user's rows to another. Four independent 32-bit multiply-xor lanes
     * keep it synchronous, deterministic and identical in Node and the browser.
     *
     * @param str - The security key
     * @returns 32 lowercase hex characters
     */
    public HashSecuritySegment(str: string): string {
        let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
        for (let i = 0; i < str.length; i++) {
            const k = str.charCodeAt(i);
            h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
            h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
            h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
            h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
        }
        h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
        h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
        h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
        h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
        h1 ^= (h2 ^ h3 ^ h4); h2 ^= h1; h3 ^= h1; h4 ^= h1;
        return [h1, h2, h3, h4].map(h => (h >>> 0).toString(16).padStart(8, '0')).join('');
    }

    /**
     * Simple hash function for creating short fingerprints from strings.
     * Not cryptographic, just for deduplication/fingerprinting purposes.
     * Uses djb2 algorithm.
     * @param str - The string to hash
     * @returns A hex string hash
     */
    private simpleHash(str: string): string {
        return (this.appendHash(5381, str) >>> 0).toString(16);
    }

    /** Same low 32 bits as the original djb2 shift/add. Feed UTF-16 code units
     * so the fingerprint stays identical across old and new cache readers. */
    private appendHash(hash: number, text: string): number {
        for (let i = 0; i < text.length; i++) {
            hash = Math.imul(hash, 33) + text.charCodeAt(i);
        }
        return hash;
    }

    /**
     * Computes a hash of an entity's field names in sequence order.
     * Used to detect schema changes (new/removed/reordered columns) that would
     * make cached RunView data structurally stale.
     * @param provider - The metadata provider to resolve the entity
     * @param entityName - The entity name to compute the hash for
     * @returns The schema hash string, or undefined if the entity can't be resolved
     */
    public ComputeSchemaHash(provider: IMetadataProvider | undefined, entityName: string): string | undefined {
        return this.computeSchemaSignature(provider, entityName, false)?.Hash;
    }

    /**
     * The entity's schema hash (see {@link ComputeSchemaHash}) together with its schema stamp: the
     * newest `__mj_UpdatedAt` across the entity row and its field rows, as an ISO string, or
     * undefined when the metadata carries no timestamps. Writers always need
     * the stamp. Pass false for hash-only, or the stored hash on a read so
     * only a mismatch needs the cross-process timestamp comparison.
     */
    private computeSchemaSignature(provider: IMetadataProvider | undefined, entityName: string, stampUnlessMatching?: string | false): SchemaSignature | undefined {
        try {
            const md = provider ?? new Metadata();
            const entity = md.EntityByName(entityName);
            const fields = entity?.Fields;
            if (!fields?.length) return undefined;
            // Feed the exact ordered join('|') without allocating a name array
            // or concatenated string. Re-read the names even on warm hits.
            let value = 5381; // djb2 seed
            for (let i = 0; i < fields.length; i++) {
                if (i) value = this.appendHash(value, '|');
                value = this.appendHash(value, String(fields[i].Name ?? ''));
            }
            const hash = (value >>> 0).toString(16);
            if (stampUnlessMatching === false || stampUnlessMatching === hash) return { Hash: hash };

            let newest = LocalCacheManager.timestampMs(entity.__mj_UpdatedAt);
            for (const field of fields) {
                newest = Math.max(newest, LocalCacheManager.timestampMs(field.__mj_UpdatedAt));
            }
            return {
                Hash: hash,
                Stamp: newest > 0 ? new Date(newest).toISOString() : undefined,
            };
        } catch {
            return undefined;
        }
    }

    /** Milliseconds since the epoch for a metadata timestamp (a Date or a string), or 0 when unreadable. */
    private static timestampMs(value: Date | string | null | undefined): number {
        if (value == null) {
            return 0;
        }
        const ms = value instanceof Date ? value.getTime() : Date.parse(value);
        return Number.isNaN(ms) ? 0 : ms;
    }

    /**
     * Deep-freezes an about-to-be-stored cache payload when — and only when — the active
     * storage provider hands out live object references
     * ({@link ILocalStorageProvider.SharesReferences}).
     *
     * This is the cache's structural defense against consumer corruption. Under a
     * reference-sharing provider the rows a caller receives ARE the cached rows, in both
     * directions: on a hit the reader gets the stored array, and on a miss the cache stored
     * the caller's own array. Any in-place mutation therefore edits process-wide state. One
     * such mutation shipped as a P1 (a resolver renamed `__mj_CreatedAt` to its GraphQL
     * transport alias in place, so every later read served rows `BaseEntity.SetMany`
     * rejects). Freezing makes that failure immediate and attributable — a `TypeError` at
     * the offending line — instead of silent corruption, and costs nothing per cache hit.
     *
     * On serializing providers this is a no-op: their stored data is already isolated, and
     * freezing would only immobilize the caller's own rows for no safety gain.
     *
     * @param payload - The envelope being handed to the storage provider. Frozen in place;
     *                  the same reference is returned for call-site convenience.
     */
    /**
     * Whether the CURRENTLY-INSTALLED provider hands back live references.
     *
     * Prefers the active provider's own declaration, read live on each call — a property read,
     * so it costs nothing on the write path, and it stays correct no matter how many times the
     * provider is swapped or which code path does the swapping. `_sharesReferences` (resolved at
     * `Initialize`/`SetStorageProvider`) is the fallback for providers that declare nothing, where
     * the answer can only come from the async probe and therefore cannot be recomputed here.
     *
     * Belt-and-braces with the re-resolution in {@link SetStorageProvider}: that keeps the probed
     * value correct across swaps, and this keeps DECLARED providers correct even if some future
     * swap site forgets to re-resolve.
     */
    private activeProviderSharesReferences(): boolean {
        const declared = this._storageProvider?.SharesReferences;
        return typeof declared === 'boolean' ? declared : this._sharesReferences;
    }

    private freezeRowDataIfProviderSharesReferences<T>(payload: T): T {
        if (!this.activeProviderSharesReferences()) {
            return payload;
        }
        return LocalCacheManager.FreezeSharedCachePayload(payload);
    }

    /**
     * Freeze a payload in place before sharing its references, including when a storage
     * provider promotes deserialized rows to a local cache. Only a completed walk here
     * can establish the proof consumed by {@link IsFullyFrozenResultArray}. Wire flags
     * and a shallow Object.freeze are insufficient. Previously walked subtrees are reused.
     */
    public static FreezeSharedCachePayload<T>(payload: T): T {
        try {
            deepFreezeCacheValue(payload);
            if (payload !== null && typeof payload === 'object') {
                markResultsFullyFrozen(payload);
            }
            return payload;
        } catch (e) {
            // The freeze is protective, never load-bearing — an exotic value Object.freeze
            // rejects (beyond the guarded binary kinds) must degrade to a stored write rather
            // than taking down the read path it defends.
            //
            // The payload is PARTIALLY frozen at this point and cannot be un-frozen: the walk
            // freezes parent-first, so everything visited before the throw is already immutable.
            // Say that plainly instead of claiming "unfrozen" — an operator debugging a
            // downstream TypeError needs to know the entry is a mix, not a clean opt-out.
            LogError(
                `LocalCacheManager: freeze-on-write failed partway; storing the entry with ` +
                `whatever was frozen before the failure (partial protection, not none). ${e}`
            );
            return payload;
        }
    }

    /**
     * Stores a RunView result in the cache.
     *
     * Note: rowCount is NOT persisted - it is always derived from results.length
     * when reading to prevent data inconsistency.
     *
     * @param fingerprint - The cache fingerprint (from GenerateRunViewFingerprint)
     * @param params - The original RunView parameters
     * @param results - The results to cache
     * @param maxUpdatedAt - The latest __mj_UpdatedAt from the results
     * @param aggregateResults - Optional aggregate results to cache alongside the row data
     * @param totalRowCount - Optional total row count when paging
     * @param provider - The IMetadataProvider that produced these results. Required for correct
     *   AllowCaching gating in multi-provider scenarios (parallel client connections to multiple
     *   servers). Falls back to `Metadata.Provider` (global default) when omitted, which is fine
     *   for single-provider apps but wrong when AllowCaching differs across servers.
     * @param ttlMs - Optional time-based expiry (required for external-data-source entities).
     * @param options - See {@link CacheWriteOptions}. Pass `{ ProviderInternalScaffolding: true }`
     *   only for slots the writing provider is the sole consumer of.
     */
    public async SetRunViewResult(
        fingerprint: string,
        params: RunViewParams,
        results: unknown[],
        maxUpdatedAt: string,
        aggregateResults?: AggregateResult[],
        totalRowCount?: number,
        provider?: IMetadataProvider,
        ttlMs?: number,
        options?: CacheWriteOptions
    ): Promise<void> {
        if (!this._storageProvider || !this._config.enabled) return;

        // Keyset (AfterKey) queries are inherently single-use — each call uses a different
        // seek key, so a cached entry would never be reusable by a subsequent caller.
        // Skip the cache write entirely to avoid polluting the cache with one-shot entries.
        if (params.AfterKey) {
            LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for keyset (AfterKey) query on "${params.EntityName}"`, verboseOnly: true });
            return;
        }

        // Rows read while a unit of work has unapplied changes for this entity may include its
        // uncommitted writes (or miss them); either way they must not become the shared slot.
        if (this.isPendingInBatch(fingerprint)) {
            LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for "${params.EntityName}" — an open batch has changes for it`, verboseOnly: true });
            return;
        }

        // Short-circuit: if the entity has AllowCaching = false, do not write to the cache.
        // The invalidation path (HandleBaseEntityEvent line 552) already short-circuits for
        // these entities, so any entry we write here would never be invalidated and would
        // serve stale data on subsequent reads. This was causing the "newly created
        // Channel Actions / Organization Actions don't show up in the UI" bug.
        //
        // Resolve metadata via the caller's provider when available — in multi-provider
        // client scenarios, the global Metadata.Provider may belong to a different server
        // and have different AllowCaching flags. Fall back to the global provider only when
        // no provider was passed.
        //
        // EntityByName is case-insensitive, trims whitespace, and uses the O(1) entity-by-name
        // map. During startup the provider may not be ready, in which case EntityByName
        // returns undefined; we fall through and write to avoid blocking legitimate boot-time
        // caching of system/metadata entities.
        const cacheProvider = provider as (IMetadataProvider & { TrustLocalCacheCompletely?: boolean }) | null;
        const isServerTrustingCache = cacheProvider?.TrustLocalCacheCompletely === true;
        const viewEntityIdRaw = !params.EntityName && params.ViewEntity ? params.ViewEntity.Get('EntityID') : null;
        const hasEntityOrViewTarget = Boolean(
            params.EntityName || viewEntityIdRaw || params.ViewEntity || params.ViewID || params.ViewName
        );
        if (hasEntityOrViewTarget) {
            try {
                // Use the caller's provider when supplied (multi-provider correctness); fall back
                // to a default Metadata instance (which proxies to the global provider) for
                // single-provider apps and tests that mock Metadata.prototype.
                const md = provider ?? new Metadata();
                const entity = params.EntityName
                    ? md.EntityByName(params.EntityName)
                    : (typeof viewEntityIdRaw === 'string' && viewEntityIdRaw.trim().length > 0
                        ? md.EntityByID(viewEntityIdRaw)
                        : undefined);
                // On trusting server caches (L1/Redis shared across users), fail closed whenever a
                // view-only request cannot resolve its target EntityInfo — otherwise AllowCaching=false,
                // PostRunView hooks, and encrypted-field guards would be bypassed.
                if (!entity && isServerTrustingCache && (params.ViewEntity || params.ViewID || params.ViewName)) {
                    LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping server cache write for unresolved view-only request`, verboseOnly: true });
                    return;
                }
                const entityLabel = entity?.Name ?? params.EntityName ?? params.ViewName ?? params.ViewID ?? 'unknown';
                if (entity && !this.IsCachingEnabledForEntity(entity)) {
                    LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for non-cacheable entity "${entityLabel}" (AllowCaching=false)`, verboseOnly: true });
                    return;
                }
                // External-data-source entities have no BaseEntity events to invalidate their
                // cache (their data changes on the remote system), so an entry written without a
                // TTL would serve stale data forever. Require an explicit TTL for them — the
                // provider passes ttlMs from the data source's DefaultCacheTTLSeconds. Without
                // one, skip the write entirely (fail-safe against the stale-forever hazard).
                if (entity?.ExternalDataSourceID && !ttlMs) {
                    LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for external entity "${entityLabel}" — no TTL provided (would never invalidate)`, verboseOnly: true });
                    return;
                }
                // Defense-in-depth on server caches (TrustLocalCacheCompletely === true):
                // never persist decrypted plaintext values for Encrypt=true columns into shared/Redis cache.
                if (
                    entity &&
                    isServerTrustingCache &&
                    !options?.ProviderInternalScaffolding &&
                    Array.isArray(results) &&
                    results.some(r => typeof r === 'object' && r !== null && LocalCacheManager.RowContainsPlaintextEncryptedField(entity, r))
                ) {
                    LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping server cache write for "${entityLabel}" — rows contain decrypted plaintext for an encrypted field`, verboseOnly: true });
                    return;
                }
            } catch (err) {
                if (isServerTrustingCache) {
                    // Fail closed on shared server caches so metadata errors cannot bypass AllowCaching or encryption gates.
                    return;
                }
                // Client-side: fall through and write (an unexpected exception shouldn't break local caching for valid entities)
            }
        }

        // Type guard — coerce maxUpdatedAt to ISO string if caller passed wrong type
        if (maxUpdatedAt && typeof maxUpdatedAt !== 'string') {
            const coerced = new Date(maxUpdatedAt as unknown as number).toISOString();
            LogError(`SetRunViewResult: maxUpdatedAt was ${typeof maxUpdatedAt}, coerced to ISO string: ${coerced}`);
            maxUpdatedAt = coerced;
        }

        // Persist results, maxUpdatedAt, aggregateResults, totalRowCount, and schemaHash
        const initialNow = Date.now();
        const data: CachedRunViewData = { results, maxUpdatedAt, cachedAt: initialNow, lastVerifiedAt: initialNow };
        if (options?.ProviderInternalScaffolding) {
            // Persisted so event-driven in-place maintenance carries the exemption forward.
            data.providerInternalScaffolding = true;
        }
        if (aggregateResults && aggregateResults.length > 0) {
            data.aggregateResults = aggregateResults;
        }
        if (totalRowCount !== undefined) {
            data.totalRowCount = totalRowCount;
        }
        // Compute and store schema hash for upgrade detection
        if (params.EntityName) {
            const signature = this.computeSchemaSignature(provider, params.EntityName);
            if (signature) {
                if (!this.mayWriteUnderSchemaHold(LocalCacheManager.runViewSubject(params.EntityName), signature.Hash)) {
                    LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for "${params.EntityName}" — its shared slots were found under different metadata`, verboseOnly: true });
                    return;
                }
                data.schemaHash = signature.Hash;
                if (signature.Stamp) {
                    data.schemaStamp = signature.Stamp;
                }
            }
        }
        // Estimate size by sampling rows (eviction accounting only); the actual stored
        // value is the native object — no full JSON.stringify on the hot path.
        const sizeBytes = this.estimateResultsSize(data.results as unknown[]);

        // Oversized-entry gate: an entry too large to be RETAINED within the budget is
        // never cached — storing it would evict other entries for something the next store
        // evicts again. An entry that fits under MaxEntrySizeBytes is cached however large
        // it is. Always logged (not verbose-gated): a query too big to cache is a cost the
        // operator is paying on every call and must be able to see.
        if (this.exceedsMaxEntrySize(sizeBytes)) {
            LogWarning(this.describeOversizedEntry(params.EntityName || fingerprint.substring(0, 60), sizeBytes), 'Cache');
            return;
        }

        // The schema gate and the oversized gate above are the ONLY steps that can decline this
        // write, and they are synchronous — so by here the row set is definitely becoming shared
        // state, and it is frozen with no intervening yield point. That ordering is load-bearing: the eviction
        // steps below are awaited, and callers hold this very array while they run (the
        // smart-cache stale leg does not await this method at all). Freezing after them leaves
        // a window in which shared rows are handed out still mutable — and `BaseEntity`
        // samples `Object.isFrozen` once at load, so a freeze arriving mid-construction makes
        // a later field READ throw. Declining writes still leave the caller's rows mutable,
        // because the decline happens before this point.
        if (!options?.ProviderInternalScaffolding) {
            this.freezeRowDataIfProviderSharesReferences(data);
        }

        // Per-entity memory limit: evict oldest entries for this entity if over budget.
        // Evicts OTHER entries only — it cannot cancel this write.
        const entityName = params.EntityName || 'Unknown';
        await this.enforcePerEntityMemoryLimit(entityName, sizeBytes);

        // Check if we need to evict entries (global budget). Also eviction-only.
        await this.evictIfNeeded(sizeBytes);

        try {
            // Native object storage — IDB structured-clones, localStorage / Redis serialize internally.
            const writeNow = Date.now();
            const expiresAt = ttlMs ? writeNow + ttlMs : undefined;
            const primaryKeyFields = this.resolveEntityPrimaryKeyFields(params.EntityName, provider);
            await this._storageProvider.SetItem<CachedRunViewData>(fingerprint, data, CacheCategory.RunViewCache,
                this.runViewWriteOptions(fingerprint, expiresAt, undefined, primaryKeyFields));

            this._lastVerifiedAt.set(fingerprint, writeNow);
            this.registerEntry({
                key: fingerprint,
                type: 'runview',
                name: params.EntityName || 'Unknown',
                fingerprint,
                params: {
                    EntityName: params.EntityName,
                    ExtraFilter: params.ExtraFilter,
                    OrderBy: params.OrderBy,
                    ResultType: params.ResultType,
                    MaxRows: params.MaxRows,
                    HasAggregates: (params.Aggregates?.length ?? 0) > 0
                },
                cachedAt: writeNow,
                lastAccessedAt: writeNow,
                lastVerifiedAt: writeNow,
                accessCount: 1,
                sizeBytes,
                maxUpdatedAt,
                rowCount: results.length,  // Registry still tracks this for display/stats, derived from actual results
                expiresAt  // time-based expiry (external entities); undefined => event-invalidated (MJ-DB entities)
            });

            // Maintain entity→fingerprint reverse index for universal cache invalidation
            this.addToEntityIndex(fingerprint);
            LogStatusVerbose(`LocalCacheManager.SetRunViewResult: Cached ${results.length} rows for "${fingerprint.substring(0, 60)}" (${sizeBytes} bytes)`);
        } catch (e) {
            LogError(`LocalCacheManager.SetRunViewResult failed: ${e}`);
        }
    }

    /**
     * Retrieves a cached RunView result.
     *
     * Note: rowCount is always derived from results.length, never from persisted data.
     *
     * @param fingerprint - The cache fingerprint
     * @returns The cached results, maxUpdatedAt, rowCount (derived), and aggregateResults, or null if not found
     */
    public async GetRunViewResult(fingerprint: string): Promise<CachedRunViewResult | null> {
        if (this.isPendingInBatch(fingerprint)) {
            this._stats.misses++;
            return null;
        }
        return this.readRunViewSlot(fingerprint, 'serve');
    }

    /** {@link GetRunViewResult} without the open-batch check; slot maintenance reads through this. */
    private async readRunViewSlot(fingerprint: string, purpose: SlotReadPurpose): Promise<CachedRunViewResult | null> {
        if (!this._storageProvider || !this._config.enabled) return null;

        try {
            // Native object read — IDB structured-clones the result back, no JSON.parse needed.
            const parsed = await this._storageProvider.GetItem<CachedRunViewData>(fingerprint, CacheCategory.RunViewCache);
            return this.materializeCachedRunViewResult(fingerprint, parsed, purpose);
        } catch (e) {
            LogError(`LocalCacheManager.GetRunViewResult failed: ${e}`);
            this._stats.misses++;
            return null;
        }
    }

    /**
     * Batched retrieval for many cached RunView results in a single underlying
     * IndexedDB transaction (or Redis MGET, or one in-memory pass — depends on
     * provider). N keys, one call.
     *
     * Returns a `Map` keyed by fingerprint. Missing entries map to `null`. The
     * map preserves the order of the input array's first occurrence of each key.
     *
     * **Why this exists**: the smart-cache-check flow reads N cached entries in
     * two passes — once to build the per-fingerprint cacheStatus payload, then
     * again after the server response to materialize "current" entries. Per-key
     * `GetItem` calls serialize across IDB transactions; one batched read trades
     * ~N transactions of overhead for a single transaction's commit cost.
     *
     * Hits/misses are accounted per fingerprint just like {@link GetRunViewResult}.
     *
     * @param fingerprints - Cache fingerprints to look up. Duplicates are
     *                       deduplicated; the returned map has one entry per unique key.
     * @returns Map from fingerprint to {@link CachedRunViewResult} (or `null` if not cached).
     *          Always returns a map (possibly empty); never throws.
     */
    public async GetRunViewResults(fingerprints: string[]): Promise<Map<string, CachedRunViewResult | null>> {
        const out = new Map<string, CachedRunViewResult | null>();
        if (!this._storageProvider || !this._config.enabled || fingerprints.length === 0) {
            // Still preserve the contract: each requested key gets an entry.
            for (const fp of new Set(fingerprints)) out.set(fp, null);
            return out;
        }

        // A pending write may finish while storage is returning an older
        // snapshot. Exclude it up front, then check for newly pending writes
        // on receipt. Preseed the output to preserve first-request order.
        const eligible: string[] = [];
        for (const fp of fingerprints) {
            if (out.has(fp)) continue;
            out.set(fp, null);
            if (this.isPendingInBatch(fp)) this._stats.misses++;
            else eligible.push(fp);
        }
        if (!eligible.length) return out;
        try {
            const raw = await this._storageProvider.GetItems<CachedRunViewData>(eligible, CacheCategory.RunViewCache);
            for (const fp of eligible) {
                if (this.isPendingInBatch(fp)) this._stats.misses++;
                else out.set(fp, this.materializeCachedRunViewResult(fp, raw.get(fp), 'serve'));
            }
            return out;
        } catch (e) {
            LogError(`LocalCacheManager.GetRunViewResults failed: ${e}`);
            for (const fp of eligible) {
                this._stats.misses++;
                out.set(fp, null);
            }
            return out;
        }
    }

    /**
     * Shared helper used by both `GetRunViewResult` and `GetRunViewResults` to
     * unwrap the persisted shape into the consumer-facing `CachedRunViewResult`,
     * recording the appropriate hit/miss + access-tracking side effects.
     *
     * Also validates the schema hash (if present) to detect structurally stale
     * cache entries after schema migrations. If the entity's field list differs
     * from the one the entry was cached under, null is returned; whether the slot
     * is also deleted depends on `purpose` (see {@link handleSchemaMismatch}).
     */
    private materializeCachedRunViewResult(
        fingerprint: string,
        parsed: CachedRunViewData | null | undefined,
        purpose: SlotReadPurpose
    ): CachedRunViewResult | null {
        if (!parsed) {
            this._stats.misses++;
            return null;
        }

        // TTL expiry — external-data-source entries carry an expiresAt (time-based, since their
        // remote data changes can't be observed via BaseEntity events); MJ-DB entries don't and
        // fall through to the normal event-invalidated path.
        const registryEntry = this._registry.get(fingerprint);
        if (registryEntry?.expiresAt && Date.now() > registryEntry.expiresAt) {
            this.InvalidateRunViewResult(fingerprint).catch(() => {});
            this._stats.misses++;
            return null;
        }

        const schemaMismatch = this.findSchemaMismatch(fingerprint, parsed);
        if (schemaMismatch) {
            this.handleSchemaMismatch(schemaMismatch, purpose, () => this.InvalidateRunViewResult(fingerprint));
            this._stats.misses++;
            return null;
        }

        this.recordAccess(fingerprint);
        this.indexSlotThisProcessDidNotWrite(fingerprint);
        this._stats.hits++;
        const results = parsed.results || [];
        const cachedAt = registryEntry?.cachedAt ?? parsed.cachedAt;
        const lastVerifiedAt = this._lastVerifiedAt.get(fingerprint)
            ?? registryEntry?.lastVerifiedAt
            ?? parsed.lastVerifiedAt
            ?? cachedAt;
        const result: CachedRunViewResult = {
            results,
            maxUpdatedAt: parsed.maxUpdatedAt,
            rowCount: results.length,
            totalRowCount: parsed.totalRowCount,
            // Surfaced so in-place maintenance can carry it forward on rewrite (B38).
            schemaHash: parsed.schemaHash,
            schemaStamp: parsed.schemaStamp,
            // Same carry-forward rationale: a maintained scaffolding slot must stay exempt.
            providerInternalScaffolding: parsed.providerInternalScaffolding,
            cachedAt,
            lastVerifiedAt,
        };
        if (parsed.aggregateResults) {
            result.aggregateResults = parsed.aggregateResults;
        }
        return result;
    }

    /**
     * Updates the `lastVerifiedAt` timestamp for a cached RunView slot in O(1) time
     * without re-cloning, re-freezing, or rewriting its stored row array.
     *
     * Used by server-side smart-cache verification after a lightweight SQL status probe
     * (`MAX(__mj_UpdatedAt)`, `COUNT(*)`) confirms that a cached slot is still current.
     *
     * @param fingerprint - The cache fingerprint to touch
     * @param timestamp - Verification timestamp in epoch ms (defaults to `Date.now()`)
     */
    public TouchRunViewResultVerifiedAt(fingerprint: string, timestamp: number = Date.now()): void {
        this._lastVerifiedAt.set(fingerprint, timestamp);
        const entry = this._registry.get(fingerprint);
        if (entry) {
            entry.lastVerifiedAt = timestamp;
        }
    }

    /**
     * Records a slot this process READ, so a later save can still find it once it has expired.
     *
     * An engine loads its rows once and never reads its slot again — that is the design, not a
     * defect: the slot is a boot shortcut and a propagation channel, and correctness comes from
     * events. Giving slots a finite expiry opened a window those events could not cross. When a
     * slot expires under running replicas, a save finds nothing to rewrite and publishes nothing,
     * so every peer engine keeps serving what it loaded.
     *
     * The fix — invalidate a slot that cannot be maintained, which publishes `removed` — only
     * fires if the saving process still holds the fingerprint, and only the process that WROTE the
     * slot did. A server that booted warm read it instead, and a read indexed nothing; behind a
     * load balancer, which server takes the save is arbitrary. A warm read is the only trace such a
     * process has of that slot, so it is indexed too.
     *
     * Gated on the provider exposing a shared per-entity index, which is exactly the case
     * {@link resolveFingerprintsForEntity} answers from that index — with no category-scan
     * fallback. On a process-local store there is nothing to gain (no peers to notify, and every
     * slot in it was written by this process, so it is already indexed) and something to lose: a
     * non-empty index SUPPRESSES that fallback scan, which is what finds persisted slots the index
     * does not know about.
     * @internal
     */
    private indexSlotThisProcessDidNotWrite(fingerprint: string): void {
        if (this._storageProvider?.GetIndexGroupKeys) {
            this.addToEntityIndex(fingerprint);
        }
    }

    /**
     * Invalidates a cached RunView result.
     *
     * @param fingerprint - The cache fingerprint to invalidate
     */
    public async InvalidateRunViewResult(fingerprint: string): Promise<void> {
        if (!this._storageProvider) return;

        LogStatusEx({ message: `    🗑️ [Cache INVALIDATE] fingerprint="${fingerprint}"`, verboseOnly: true });

        await this.withLocalFingerprintLock(fingerprint, async () => {
            if (!this._storageProvider) return;
            this.removeFromEntityIndex(fingerprint);
            try {
                await this._storageProvider.Remove(fingerprint, CacheCategory.RunViewCache);
                this.unregisterEntry(fingerprint);
            } catch (e) {
                LogError(`LocalCacheManager.InvalidateRunViewResult failed: ${e}`);
            }
        });
    }

    /**
     * Applies a differential update to a cached RunView result.
     * Merges updated/created rows and removes deleted records from the existing cache.
     *
     * This is the core method for differential caching - instead of replacing the entire cache,
     * we efficiently merge only the changes (deltas) with the existing cached data.
     *
     * Note: rowCount is always derived from the merged results length, not from a parameter.
     * Note: Aggregates cannot be differentially updated - if provided, they replace the cached aggregates;
     *       if not provided, cached aggregates are cleared (they would be stale after a differential update).
     *
     * @param fingerprint - The cache fingerprint to update
     * @param params - The original RunView parameters (for re-storing the cache)
     * @param updatedRows - Rows that have been created or updated since the cache was stored
     * @param deletedRecordIDs - Record IDs (in CompositeKey concatenated string format) that have been deleted
     * @param primaryKeyFieldNames - Every primary key column name, in key order (a single name is accepted for a
     *   single-column key). Cached and updated rows are keyed on ALL of them so a composite key matches the
     *   server's full `deletedRecordIDs` segment; passing only the first column silently truncates the key.
     * @param newMaxUpdatedAt - The new maxUpdatedAt timestamp after applying the delta
     * @param serverRowCount - The database's authoritative total row count (fresh COUNT(*) over the
     *   view) from the smart-cache check. Used as the merged entry's `totalRowCount` when it exceeds
     *   the cached slice size — this keeps paginated / MaxRows-limited slots from undercounting the
     *   true total. The visible `rowCount` is still derived from the merged results length.
     * @param aggregateResults - Optional fresh aggregate results (since aggregates can't be differentially computed)
     * @param provider - The IMetadataProvider that produced these results (for AllowCaching gating
     *   in multi-provider scenarios). Falls back to global Metadata.Provider when omitted.
     * @returns The merged results after applying the differential update, or null if cache not found
     */
    public async ApplyDifferentialUpdate(
        fingerprint: string,
        params: RunViewParams,
        updatedRows: unknown[],
        deletedRecordIDs: string[],
        primaryKeyFieldNames: string | string[],
        newMaxUpdatedAt: string,
        serverRowCount?: number,
        aggregateResults?: AggregateResult[],
        provider?: IMetadataProvider
    ): Promise<CachedRunViewResult | null> {
        if (!this._storageProvider || !this._config.enabled) return null;

        try {
            // Subset / narrowing slots are NOT differentially updatable (H5 / H4).
            //
            // H5 — the #3199 defect, third instance. Merging a delta into a MaxRows/StartRow slot
            // shrinks it below the caller's limit on deletes and cannot know window membership on
            // inserts, exactly as the BaseEntity-event path could not. #3199 fixed
            // processEntityEventForFingerprint and HandleRemoteInvalidateEvent; this third write
            // path was left unfixed and, critically, unpinned by any test.
            //
            // H4 — this path delegates its write to SetRunViewResult, which RECOMPUTES schemaHash
            // from the CURRENT entity. That stamps today's schema onto a merged array containing
            // rows fetched under the OLD schema — asserting they match a field list they may not,
            // and masking the very drift the guard exists to catch. B38's fix was to CARRY the
            // hash, never recompute it; refusing the merge here keeps that invariant intact
            // instead of duplicating the carry logic on a second path.
            //
            // Aggregate slots are refused for a third reason: this path's own contract is "if
            // aggregateResults are not provided, cached aggregates are cleared (they'd be stale)".
            // A revalidation that carries only row deltas therefore SILENTLY STRIPS the aggregates
            // from a slot the caller still expects them from — the caller asked for COUNT(*) and
            // gets Success with nothing. Invalidating instead forces a clean refetch that returns
            // them. (Diagnosed from client-cache C13.)
            //
            // Refusing the merge is safe: the caller falls back to a normal fetch, which
            // repopulates the slot correctly. A missed optimization, never wrong data.
            const fpParts = fingerprint.split('|');
            // hasNarrowingSegment is INCLUDED here again (B41 closed). It was removed under R1
            // because the caller THREW on a decline with no refetch path — one undecidable slot
            // failed the whole batch. The caller now performs a real full fetch on decline
            // (processSingleSmartCacheResult), so declining a vw:/rls:/narrow-f: slot costs one
            // plain query instead of correctness or availability. Note `f:*` is allowlisted in
            // hasNarrowingSegment itself, so ordinary full-width client slots still merge.
            if (this.isSubsetFingerprint(fingerprint) || this.hasAggregates(fpParts) || this.hasNarrowingSegment(fpParts)) {
                LogStatusVerbose(`LocalCacheManager.ApplyDifferentialUpdate: refusing to merge into a subset/narrowing slot "${fingerprint.substring(0, 60)}" — invalidating instead`);
                await this.InvalidateRunViewResult(fingerprint);
                return null;
            }

            // Get existing cached data
            const cached = await this.GetRunViewResult(fingerprint);
            if (!cached) {
                // No existing cache - can't apply differential, caller should do full fetch
                return null;
            }

            // Build a map of existing records by composite key string for O(1) lookups
            const pkFieldNames = Array.isArray(primaryKeyFieldNames) ? primaryKeyFieldNames : [primaryKeyFieldNames];
            const resultMap = new Map<string, unknown>();
            for (const row of cached.results) {
                const rowObj = row as Record<string, unknown>;
                const rowKey = this.buildCompositeKeyFromRow(rowObj, pkFieldNames);
                resultMap.set(rowKey.ToConcatenatedString(), row);
            }

            // Apply deletions - remove records that have been deleted
            for (const deletedID of deletedRecordIDs) {
                // deletedID is already in CompositeKey concatenated format: "Field1|Value1||Field2|Value2"
                // Use it directly as the map key since ToConcatenatedString() produces the same format
                resultMap.delete(deletedID);
            }

            // Apply updates/inserts - add or replace records
            for (const row of updatedRows) {
                const rowObj = row as Record<string, unknown>;
                const rowKey = this.buildCompositeKeyFromRow(rowObj, pkFieldNames);
                resultMap.set(rowKey.ToConcatenatedString(), row);
            }

            // Convert map back to array
            const mergedResults = Array.from(resultMap.values());

            // TotalRowCount must reflect the DATABASE total, not the size of the cached
            // slice. The server sends the authoritative fresh COUNT(*) over the view in
            // `serverRowCount` (via the smart-cache check). Collapsing the total to
            // `mergedResults.length` is only correct for a FULL-dataset cache slot, where the
            // cached rows ARE every matching row. For a paginated / MaxRows-limited slot the
            // cached rows are a SUBSET, so `mergedResults.length` silently UNDERCOUNTS the true
            // total — the exact defect behind the RunView TotalRowCount discrepancy where a
            // fresh `count_only` read reported a LARGER count than a cached paginated read of
            // the same entity. Take the max so the total is never below the rows we actually
            // hold and always honors the server's (larger) authoritative count when provided.
            const mergedTotalRowCount = serverRowCount != null && serverRowCount > mergedResults.length
                ? serverRowCount
                : mergedResults.length;

            // Store the updated cache with optional aggregate results
            // Note: If aggregateResults not provided, cached aggregates are cleared (they'd be stale)
            await this.SetRunViewResult(
                fingerprint,
                params,
                mergedResults,
                newMaxUpdatedAt,
                aggregateResults,
                mergedTotalRowCount,
                provider
            );

            // Return with rowCount derived from merged results and aggregates if provided
            const verifiedNow = this._lastVerifiedAt.get(fingerprint) ?? Date.now();
            this._lastVerifiedAt.set(fingerprint, verifiedNow);
            const registryEntry = this._registry.get(fingerprint);
            const result: CachedRunViewResult = {
                results: mergedResults,
                maxUpdatedAt: newMaxUpdatedAt,
                rowCount: mergedResults.length,
                totalRowCount: mergedTotalRowCount,
                cachedAt: registryEntry?.cachedAt ?? verifiedNow,
                lastVerifiedAt: verifiedNow
            };
            if (aggregateResults) {
                result.aggregateResults = aggregateResults;
            }
            return result;
        } catch (e) {
            LogError(`LocalCacheManager.ApplyDifferentialUpdate failed: ${e}`);
            return null;
        }
    }

    /**
     * Runs an in-place slot rewrite under {@link withFingerprintLock}. When the lock itself fails
     * (a shared lock another server held too long), reports the rewrite as not done rather than
     * throwing, so the caller's fallback — invalidate the slot, making every server reload —
     * applies.
     */
    private async maintainSlotLocked(fingerprint: string, fn: () => Promise<boolean>): Promise<boolean> {
        try {
            return await this.withFingerprintLock(fingerprint, fn);
        } catch (e) {
            // Distinguish "another process holds this slot" (expected contention — the caller
            // invalidates instead of writing) from a fault inside the work itself, which is a bug
            // and must be reported as one rather than filed under lock contention. The
            // storage provider owns those error types, and it depends on this package, so they are
            // recognised by name rather than imported.
            const name = e instanceof Error ? e.name : '';
            const isLockProblem = name === 'KeyLockTimeoutError' || name === 'KeyLockLostError';
            const detail = e instanceof Error ? e.message : String(e);
            if (isLockProblem) {
                LogWarning(`LocalCacheManager: could not hold the lock on "${fingerprint.substring(0, 60)}" for an in-place update (${detail}) — invalidating instead`, 'Cache');
            } else {
                LogError(`LocalCacheManager: the in-place update of "${fingerprint.substring(0, 60)}" failed (${detail}) — invalidating instead`);
            }
            return false;
        }
    }

    /** Serializes local in-process operations on a single RunView fingerprint. */
    private async withLocalFingerprintLock<T>(fingerprint: string, fn: () => Promise<T>): Promise<T> {
        const existing = this._fingerprintLocks.get(fingerprint) ?? Promise.resolve();

        let releaseLock: () => void;
        const lockPromise = new Promise<void>(resolve => { releaseLock = resolve; });
        this._fingerprintLocks.set(fingerprint, lockPromise);

        try {
            await existing;
            return await fn();
        } finally {
            releaseLock!();
            if (this._fingerprintLocks.get(fingerprint) === lockPromise) {
                this._fingerprintLocks.delete(fingerprint);
            }
        }
    }

    private async withFingerprintLock<T>(fingerprint: string, fn: () => Promise<T>): Promise<T> {
        return this.withLocalFingerprintLock(fingerprint, async () => {
            const provider = this._storageProvider;
            if (provider?.WithKeyLock) {
                return await provider.WithKeyLock(fingerprint, CacheCategory.RunViewCache, fn);
            }
            return await fn();
        });
    }

    /**
     * Upserts a single entity in a cached RunView result.
     * Used by BaseEngine for immediate cache sync when an entity is saved.
     * If the entity exists (by primary key), it is replaced; otherwise it is added.
     *
     * Serializes async operations on the same cache fingerprint to prevent
     * lost-update races. When multiple entity events fire simultaneously
     * (e.g., 3 deletes from a TransactionGroup), each read-modify-write cycle
     * must complete before the next one starts for the same fingerprint.
     * Different fingerprints run concurrently with no contention.
     *
     * @param fingerprint - The cache fingerprint to update
     * @param entityData - The entity data as a plain object (use entity.GetAll())
     * @param key - The record's primary key
     * @param newMaxUpdatedAt - New maxUpdatedAt timestamp (from entity's __mj_UpdatedAt)
     * @returns true if cache was updated, false if cache not found or update failed
     */
    public async UpsertSingleEntity(
        fingerprint: string,
        entityData: Record<string, unknown>,
        key: CompositeKey,
        newMaxUpdatedAt: string
    ): Promise<boolean> {
        return this.ApplyRowChanges(fingerprint, [{ Key: key, Row: entityData }], newMaxUpdatedAt);
    }

    /**
     * Removes a single entity from a cached RunView result.
     * Supports composite primary keys via CompositeKey matching.
     *
     * @param fingerprint - The cache fingerprint to update
     * @param key - CompositeKey identifying the entity to remove
     * @param newMaxUpdatedAt - New maxUpdatedAt timestamp
     * @returns true if cache was updated, false if cache not found or update failed
     */
    public async RemoveSingleEntity(
        fingerprint: string,
        key: CompositeKey,
        newMaxUpdatedAt: string
    ): Promise<boolean> {
        return this.ApplyRowChanges(fingerprint, [{ Key: key, Row: null }], newMaxUpdatedAt);
    }

    /**
     * Applies several row changes to one cached RunView result in a single read-modify-write:
     * each change with a `Row` adds or replaces that row, each with `Row: null` removes it, in
     * order. The slot is written once, and not at all when only removals of absent rows were asked.
     * All keys must name the same primary-key fields.
     *
     * @returns true if the slot now reflects the changes, false if it was not cached or the update failed
     */
    public async ApplyRowChanges(
        fingerprint: string,
        changes: ReadonlyArray<CachedRowChange>,
        newMaxUpdatedAt: string
    ): Promise<boolean> {
        if (!this._storageProvider || !this._config.enabled || changes.length === 0) return false;

        return this.maintainSlotLocked(fingerprint, async () => {
            try {
                const cached = await this.readRunViewSlot(fingerprint, 'maintain');
                if (!cached) {
                    LogStatusVerbose(`LocalCacheManager.ApplyRowChanges: No cached data found for fingerprint "${fingerprint.substring(0, 60)}" — skipping (cache will be populated on next RunView)`);
                    return false;
                }
                const pkFieldNames = changes[0].Key.KeyValuePairs.map(kv => kv.FieldName);
                const pkSignature = pkFieldNames.join('\u001f');

                let pkIndex = cachedResultPkIndexes.get(cached.results);
                if (!pkIndex || pkIndex.PkSignature !== pkSignature) {
                    const indexByKey = new Map<string, number>();
                    const nullPkIndices: number[] = [];
                    for (let i = 0; i < cached.results.length; i++) {
                        const rowObj = cached.results[i] as Record<string, unknown>;
                        if (pkFieldNames.some(fn => rowObj[fn] == null)) {
                            nullPkIndices.push(i);
                            continue;
                        }
                        indexByKey.set(this.cheapRowKey(rowObj, pkFieldNames), i);
                    }
                    pkIndex = { PkSignature: pkSignature, IndexByKey: indexByKey, NullPkIndices: nullPkIndices };
                    cachedResultPkIndexes.set(cached.results, pkIndex);
                }

                let changed = false;
                let displacedMaxTimestamp = pkIndex.NullPkIndices.length > 0;
                const upsertsByKey = new Map<string, Record<string, CacheRowValue>>();
                const deletesByKey = new Map<string, Record<string, CachePrimaryKeyValue>>();
                const deletedOriginalIndices = new Set<number>(pkIndex.NullPkIndices);
                const updatedRowByIndex = new Map<number, Record<string, CacheRowValue>>();

                for (const change of changes) {
                    const keyStr = this.cheapKeyFromCompositeKey(change.Key);
                    const existingIdx = pkIndex.IndexByKey.get(keyStr);
                    const oldRow = existingIdx !== undefined ? (cached.results[existingIdx] as Record<string, unknown> | undefined) : undefined;

                    if (change.Row) {
                        const rowObj = change.Row as Record<string, CacheRowValue>;
                        if (oldRow && cached.maxUpdatedAt && oldRow.__mj_UpdatedAt === cached.maxUpdatedAt) {
                            displacedMaxTimestamp = true;
                        }
                        upsertsByKey.set(keyStr, rowObj);
                        deletesByKey.delete(keyStr);
                        if (existingIdx !== undefined && !deletedOriginalIndices.has(existingIdx)) {
                            updatedRowByIndex.set(existingIdx, rowObj);
                        }
                        changed = true;
                    } else {
                        // Deletion
                        let wasPresent = false;
                        if (upsertsByKey.has(keyStr)) {
                            upsertsByKey.delete(keyStr);
                            wasPresent = true;
                        }
                        if (existingIdx !== undefined && !deletedOriginalIndices.has(existingIdx)) {
                            deletedOriginalIndices.add(existingIdx);
                            updatedRowByIndex.delete(existingIdx);
                            wasPresent = true;
                        }
                        if (wasPresent) {
                            if (oldRow && cached.maxUpdatedAt && oldRow.__mj_UpdatedAt === cached.maxUpdatedAt) {
                                displacedMaxTimestamp = true;
                            }
                            if (existingIdx !== undefined) {
                                const pkRecord: Record<string, CachePrimaryKeyValue> = {};
                                for (const kv of change.Key.KeyValuePairs) {
                                    const v = kv.Value;
                                    pkRecord[kv.FieldName] =
                                        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null
                                            ? v
                                            : String(v);
                                }
                                deletesByKey.set(keyStr, pkRecord);
                            }
                            changed = true;
                        }
                    }
                }

                if (!changed) {
                    return true; // only removals of rows the slot does not hold
                }

                let nextResults: unknown[];
                let nextIndexByKey: Map<string, number>;

                if (deletedOriginalIndices.size === 0) {
                    // Fast path: pure updates and/or inserts (the 99% case)
                    nextResults = cached.results.slice();
                    nextIndexByKey = new Map(pkIndex.IndexByKey);

                    for (const [keyStr, rowObj] of upsertsByKey) {
                        const existingIdx = nextIndexByKey.get(keyStr);
                        if (existingIdx !== undefined) {
                            nextResults[existingIdx] = rowObj;
                        } else {
                            const newIdx = nextResults.length;
                            nextResults.push(rowObj);
                            nextIndexByKey.set(keyStr, newIdx);
                        }
                    }
                } else {
                    // Delete pass: compact array and re-index in a single pass
                    nextResults = [];
                    nextIndexByKey = new Map<string, number>();
                    const indexMap = new Int32Array(cached.results.length);

                    let nextIdx = 0;
                    for (let i = 0; i < cached.results.length; i++) {
                        if (deletedOriginalIndices.has(i)) {
                            indexMap[i] = -1;
                        } else {
                            indexMap[i] = nextIdx++;
                            const updated = updatedRowByIndex.get(i);
                            nextResults.push(updated ?? cached.results[i]);
                        }
                    }

                    for (const [k, oldIdx] of pkIndex.IndexByKey) {
                        const newIdx = indexMap[oldIdx];
                        if (newIdx !== -1) {
                            nextIndexByKey.set(k, newIdx);
                        }
                    }

                    for (const [keyStr, rowObj] of upsertsByKey) {
                        if (!nextIndexByKey.has(keyStr)) {
                            const newIdx = nextResults.length;
                            nextResults.push(rowObj);
                            nextIndexByKey.set(keyStr, newIdx);
                        }
                    }
                }

                cachedResultPkIndexes.set(nextResults, { PkSignature: pkSignature, IndexByKey: nextIndexByKey, NullPkIndices: [] });

                const upsertedRows = Array.from(upsertsByKey.values());
                const deletedPrimaryKeys = Array.from(deletesByKey.values());

                return await this.storeCachedResults(
                    fingerprint,
                    nextResults,
                    newMaxUpdatedAt,
                    {
                        totalRowCount: cached.totalRowCount,
                        rowCount: cached.results.length,
                        schemaHash: cached.schemaHash,
                        schemaStamp: cached.schemaStamp,
                        providerInternalScaffolding: cached.providerInternalScaffolding,
                        priorMaxUpdatedAt: cached.maxUpdatedAt,
                        displacedMaxTimestamp,
                    },
                    cached.providerInternalScaffolding
                        ? undefined
                        : {
                              upsertedRows,
                              deletedPrimaryKeys,
                              primaryKeyFields: pkFieldNames,
                          },
                    { priorResults: cached.results, changedRows: upsertedRows }
                );
            } catch (e) {
                LogError(`LocalCacheManager.ApplyRowChanges failed: ${e}`);
                return false;
            }
        });
    }

    /**
     * Freezes an in-place rewrite of a slot without re-walking the rows it carries forward.
     *
     * Applies only when the active provider shares references and `hint.priorResults` is in
     * {@link fullyFrozenResultArrays}. Every row of `data.results` other than `hint.changedRows`
     * then comes from that array and is already deeply frozen, so this freezes the new array,
     * deep-freezes the changed rows and the rest of the envelope, and marks the new array.
     *
     * @returns true when the entry is frozen; false when the caller must do the full walk.
     */
    private freezeChangedRowsOnly(data: CachedRunViewData, hint: InPlaceFreezeHint | undefined): boolean {
        if (!hint || !fullyFrozenResultArrays.has(hint.priorResults) || !this.activeProviderSharesReferences()) {
            return false;
        }
        try {
            for (const row of hint.changedRows) {
                deepFreezeCacheValue(row);
            }
            Object.freeze(data.results);
            deeplyFrozenCacheObjects.add(data.results);
            deepFreezeCacheValue(data);
        } catch {
            return false;
        }
        fullyFrozenResultArrays.add(data.results);
        return true;
    }

    /**
     * Stores updated results array back to the cache and updates the registry.
     * Shared by UpsertSingleEntity and RemoveSingleEntity to avoid duplication.
     *
     * `prior` carries the pre-mutation total + row count so `totalRowCount` (the DATABASE
     * total) is MAINTAINED across the in-place add/remove rather than dropped. Dropping it
     * made reads fall back to `results.length`, which for a paginated / MaxRows-limited slot
     * is only a SUBSET of the rows — so after the first save/delete event the slot's total
     * collapsed to the cached slice size, undercounting the true total. That is the RunView
     * TotalRowCount discrepancy where a fresh `count_only` reported a larger count than a
     * cached paginated read. We adjust the prior total by the net row delta (add/remove) so a
     * full-dataset slot is unchanged (prior total == prior length) while a subset slot keeps a
     * correct total.
     */
    private async storeCachedResults(
        fingerprint: string,
        updatedResults: unknown[],
        newMaxUpdatedAt: string,
        prior?: {
            totalRowCount?: number;
            rowCount: number;
            schemaHash?: string;
            schemaStamp?: string;
            providerInternalScaffolding?: boolean;
            priorMaxUpdatedAt?: string;
            displacedMaxTimestamp?: boolean;
        },
        rowDelta?: {
            upsertedRows: Array<Record<string, CacheRowValue>>;
            deletedPrimaryKeys: Array<Record<string, CachePrimaryKeyValue>>;
            primaryKeyFields: string[];
        },
        freezeHint?: InPlaceFreezeHint
    ): Promise<boolean> {
        // Stamp the slot the way the fill path does — the newest row's __mj_UpdatedAt — so the
        // stamp means the same thing whichever funnel wrote the slot and matches what the database
        // reports for the same rows (the client smart-cache check compares the two). The caller's
        // value (the event time) is used only when the rows carry no timestamp column.
        let maxUpdatedAt: string | undefined;
        if (rowDelta && prior?.priorMaxUpdatedAt && !prior.displacedMaxTimestamp) {
            const priorEpoch = Date.parse(prior.priorMaxUpdatedAt);
            if (!Number.isNaN(priorEpoch)) {
                const deltaMax = LocalCacheManager.MaxUpdatedAtOfRows(rowDelta.upsertedRows);
                if (deltaMax) {
                    const deltaEpoch = Date.parse(deltaMax);
                    if (!Number.isNaN(deltaEpoch)) {
                        maxUpdatedAt = deltaEpoch > priorEpoch ? deltaMax : prior.priorMaxUpdatedAt;
                    }
                } else {
                    maxUpdatedAt = prior.priorMaxUpdatedAt;
                }
            }
        }
        if (!maxUpdatedAt) {
            maxUpdatedAt = LocalCacheManager.MaxUpdatedAtOfRows(updatedResults) ?? newMaxUpdatedAt;
        }
        const now = Date.now();
        const existingEntry = this._registry.get(fingerprint);
        const data: CachedRunViewData = {
            results: updatedResults,
            maxUpdatedAt,
            cachedAt: existingEntry?.cachedAt ?? now,
            lastVerifiedAt: now
        };
        // Carry the schemaHash FORWARD — never recompute it here (B38).
        //
        // Omitting it silently disabled schema-drift protection for the slot: rewriting a slot
        // without a hash makes `isSchemaStaleCacheEntry` short-circuit (`if (!data.schemaHash)
        // return false`), so a single save left that slot permanently unable to detect a
        // post-migration column change. Same class of omission as the totalRowCount loss fixed
        // in #3195, on this same write path.
        //
        // CARRY, don't RECOMPUTE: these rows were fetched under the OLD schema. Stamping the
        // CURRENT hash onto them would assert they match today's field list — actively masking
        // the very drift the guard exists to catch.
        if (prior?.schemaHash) {
            data.schemaHash = prior.schemaHash;
        }
        if (prior?.schemaStamp) {
            data.schemaStamp = prior.schemaStamp;
        }
        // Carry the freeze exemption forward too — a scaffolding slot that gets maintained in
        // place must not silently become frozen, or the owner that mutates those rows breaks on
        // the next read (for the metadata dataset that means booting with no metadata).
        if (prior?.providerInternalScaffolding) {
            data.providerInternalScaffolding = true;
        }
        // Aggregates are deliberately NOT carried here — see hasAggregates(): an aggregate-bearing
        // slot is invalidated on mutation rather than maintained, so this path never runs for one.
        if (prior?.totalRowCount != null) {
            const delta = updatedResults.length - prior.rowCount;
            data.totalRowCount = Math.max(updatedResults.length, prior.totalRowCount + delta);
        }
        // Estimate size by sampling rows (eviction accounting only); the actual stored
        // value is the native object. This runs on every save/delete event per matching
        // unfiltered fingerprint, so avoiding a full serialization here matters most.
        const sizeBytes = this.estimateResultsSize(updatedResults);

        // Second write funnel — this path bypasses SetRunViewResult entirely, so it must
        // freeze too. When the prior array is marked fully frozen, only the new array, the
        // envelope and the changed rows are frozen; otherwise the whole entry is walked.
        // Scaffolding slots stay exempt (see above).
        if (!prior?.providerInternalScaffolding && !this.freezeChangedRowsOnly(data, freezeHint)) {
            this.freezeRowDataIfProviderSharesReferences(data);
        }

        let pubSubOverride: { pubSubAction: 'row_delta'; pubSubData: string } | undefined;
        if (rowDelta) {
            const deltaPayload: CacheRowDeltaPayload = {
                upsertedRows: rowDelta.upsertedRows,
                deletedPrimaryKeys: rowDelta.deletedPrimaryKeys,
                primaryKeyFields: rowDelta.primaryKeyFields,
                maxUpdatedAt,
                rowCount: updatedResults.length,
                totalRowCount: data.totalRowCount ?? updatedResults.length,
                schemaHash: data.schemaHash,
            };
            pubSubOverride = {
                pubSubAction: 'row_delta',
                pubSubData: JSON.stringify(deltaPayload),
            };
        }

        const writeOpts = this.runViewWriteOptions(fingerprint, existingEntry?.expiresAt, pubSubOverride, rowDelta?.primaryKeyFields);
        let appliedDelta = false;
        if (pubSubOverride && typeof this._storageProvider!.ApplyRunViewRowDelta === 'function') {
            appliedDelta = await this._storageProvider!.ApplyRunViewRowDelta<CachedRunViewData>(
                fingerprint,
                pubSubOverride.pubSubData,
                data,
                writeOpts
            );
        }
        if (!appliedDelta) {
            await this._storageProvider!.SetItem<CachedRunViewData>(fingerprint, data, CacheCategory.RunViewCache, writeOpts);
        }

        this._lastVerifiedAt.set(fingerprint, now);
        if (existingEntry) {
            existingEntry.maxUpdatedAt = maxUpdatedAt;
            existingEntry.rowCount = updatedResults.length;
            existingEntry.sizeBytes = sizeBytes;
            existingEntry.lastAccessedAt = now;
            existingEntry.lastVerifiedAt = now;
            this.debouncedPersistRegistry();
        }

        return true;
    }


    /**
     * Invalidates all cached RunView results for a specific entity.
     * Useful when an entity's data changes and all related caches should be cleared.
     *
     * @param entityName - The entity name to invalidate
     * @param provider - The metadata provider to resolve the entity against (multi-provider
     * correctness). Falls back to a default Metadata instance, as the cache-write gate does.
     */
    public async InvalidateEntityCaches(entityName: string, provider?: IMetadataProvider): Promise<void> {
        if (!this._storageProvider) return;

        // A non-cacheable entity never gets a cache write (see the cache-write gate in
        // SetRunViewResult), so there is nothing to find — skip the storage lookup and the
        // registry rewrite. Entries written before AllowCaching was turned off are still in the
        // local index, so they are still removed below.
        if (!this.hasLocalFingerprints(entityName) && this.isKnownNonCacheable(entityName, provider)) {
            return;
        }

        const resolved = await this.resolveFingerprintsForEntity(entityName);
        const toRemove = resolved ? Array.from(resolved) : [];

        if (toRemove.length > 0) {
            LogStatusEx({ message: `    🗑️ [Cache INVALIDATE-ENTITY] "${entityName}" — removing ${toRemove.length} entries: ${toRemove.map(k => `"${k}"`).join(', ')}`, verboseOnly: true });
        }

        let removed = 0;
        for (const key of toRemove) {
            await this.withLocalFingerprintLock(key, async () => {
                if (!this._storageProvider) return;
                try {
                    await this._storageProvider.Remove(key, CacheCategory.RunViewCache);
                    this._registry.delete(key);
                    this._lastVerifiedAt.delete(key);
                    this.removeFromEntityIndex(key);
                    removed++;
                } catch (e) {
                    LogError(`LocalCacheManager.InvalidateEntityCaches failed for key ${key}: ${e}`);
                }
            });
        }

        // Rewriting the registry when nothing changed costs a full storage write per call.
        if (removed > 0) {
            await this.persistRegistry();
        }
    }

    /** True when this process's entity index holds at least one fingerprint for the entity. */
    private hasLocalFingerprints(entityName: string): boolean {
        const local = this._entityFingerprintIndex.get(entityName);
        return local !== undefined && local.size > 0;
    }

    /**
     * True only when the entity resolves in metadata and has AllowCaching = false. An entity
     * that does not resolve (metadata not loaded yet, or unknown name) is treated as cacheable
     * so its invalidation still runs.
     */
    private isKnownNonCacheable(entityName: string, provider?: IMetadataProvider): boolean {
        try {
            const md = provider ?? new Metadata();
            const entity = md.EntityByName(entityName);
            return entity !== undefined && entity !== null && !this.IsCachingEnabledForEntity(entity);
        } catch {
            return false;
        }
    }

    // ========================================================================
    // RUNQUERY CACHING
    // ========================================================================

    /**
     * Generates a human-readable cache fingerprint for a RunQuery request.
     *
     * Format: QueryName|QueryID|params|connection
     * Example: GetActiveUsers|abc123|{"status":"active"}|localhost
     *
     * @param queryId - The query ID
     * @param queryName - The query name
     * @param parameters - Optional query parameters
     * @param connectionPrefix - Prefix identifying the connection (e.g., server URL) to differentiate caches across connections
     * @returns A unique, human-readable fingerprint string
     */
    public GenerateRunQueryFingerprint(
        queryId?: string,
        queryName?: string,
        parameters?: Record<string, unknown>,
        connectionPrefix?: string,
        categoryPath?: string,
        callerScope?: string
    ): string {
        const name = queryName?.trim() || 'Unknown';
        const id = queryId || '_';
        const params = parameters ? JSON.stringify(parameters) : '_';
        const connection = connectionPrefix || '';
        // Full CategoryPath is a DISTINGUISHING element (B46). Two queries can share a Name in
        // different categories; without this a name-only request collides their cache slots and
        // serves one query's rows for the other. The RESOLVED canonical path is passed by the
        // caller (see resolveQueryCacheContext), so a request by ID, by name, or by name+category
        // that all resolve to the same query produce the same category segment. Normalized to '_'
        // when absent/unresolvable, so uncategorized and runtime-created queries keep a stable key.
        const category = (categoryPath && categoryPath.trim()) ? categoryPath.trim().toLowerCase() : '_';

        // Format: QueryName|QueryID|Category|Params[|Connection][|rls:<hash>]
        const parts = [name, id, category, params];

        // Only include connection if provided
        if (connection) {
            parts.push(connection);
        }

        if (callerScope && callerScope.trim().length > 0) {
            parts.push(`rls:${this.HashSecuritySegment(callerScope.trim())}`);
        }

        return parts.join('|');
    }

    /**
     * Stores a RunQuery result in the cache.
     *
     * @param fingerprint - The cache fingerprint
     * @param queryName - The query name for display
     * @param results - The results to cache
     * @param maxUpdatedAt - The latest update timestamp (for smart cache validation)
     * @param rowCount - Optional row count (defaults to results.length if not provided)
     * @param queryId - Optional query ID for reference
     * @param ttlMs - Optional TTL in milliseconds (for cache expiry tracking)
     * @param warmedForUserID - The user whose authorized execution produced the rows
     * @param definition - The query definition the rows were computed under. Stored with the slot so
     *   a read under a different definition misses (see {@link GetRunQueryResult}), and used to index
     *   the slot by query ID (see {@link InvalidateRunQueryResultsForQuery}). On a shared store the
     *   write is skipped while the query's slots are under a write hold (see
     *   `handleSchemaMismatch`).
     */
    public async SetRunQueryResult(
        fingerprint: string,
        queryName: string,
        results: unknown[],
        maxUpdatedAt: string,
        rowCount?: number,
        queryId?: string,
        ttlMs?: number,
        warmedForUserID?: string,
        definition?: QueryDefinitionSignature,
        metadata?: CachedRunQueryMetadata
    ): Promise<void> {
        if (!this._storageProvider || !this._config.enabled) return;

        const actualRowCount = rowCount ?? results.length;
        // warmedForUserID records WHO ran the (fully authorized) miss that produced this slot.
        // The B43 permission gate uses it as the tie-breaker when the query is not resolvable
        // from cached metadata (runtime-created queries never are — the provider's Queries cache
        // does not refresh in-process): the warmer proved their permission by executing; anyone
        // ELSE falls through to an authorized execution rather than being served unchecked.
        const data: CachedRunQueryData = {
            results,
            maxUpdatedAt,
            rowCount: actualRowCount,
            queryId,
            queryName: queryName || undefined,
            ...(metadata?.appliedParameters !== undefined ? { appliedParameters: metadata.appliedParameters } : {}),
            ...(metadata?.fields !== undefined ? { fields: metadata.fields } : {}),
            ...(metadata?.pageNumber !== undefined ? { pageNumber: metadata.pageNumber } : {}),
            ...(metadata?.pageSize !== undefined ? { pageSize: metadata.pageSize } : {}),
            ...(metadata?.renderedSQL !== undefined ? { renderedSQL: metadata.renderedSQL } : {}),
            warmedForUserID,
        };
        if (definition) {
            if (!this.mayWriteUnderSchemaHold(LocalCacheManager.runQuerySubject(definition, queryName), definition.Hash)) {
                LogStatusEx({ message: `[CACHE-WRITE-GATE] Skipping cache write for query "${queryName}" — its shared slots were found under a different definition`, verboseOnly: true });
                return;
            }
            data.definitionHash = definition.Hash;
            if (definition.Stamp) {
                data.definitionStamp = definition.Stamp;
            }
        }
        // Estimate size by sampling rows (eviction accounting only).
        const sizeBytes = this.estimateResultsSize(results);

        // Oversized-entry gate — same rationale as SetRunViewResult: never wipe the
        // cache to make room for an entry that can't be retained within budget.
        if (this.exceedsMaxEntrySize(sizeBytes)) {
            LogWarning(this.describeOversizedEntry(`query ${queryName}`, sizeBytes), 'Cache');
            return;
        }

        // Same reference-sharing exposure as the RunView path (GetRunQueryResult hands
        // `results` straight back out) — closed here rather than waiting for a mutator to
        // find it. Placed immediately after the only declining gates and BEFORE the awaited
        // eviction below, for the same reason as SetRunViewResult: callers of this method do
        // not always await it, so any yield point before the freeze is a window in which the
        // caller can still mutate the rows the cache is about to store.
        this.freezeRowDataIfProviderSharesReferences(data);

        // Check if we need to evict entries. Evicts OTHER entries only — cannot cancel this write.
        await this.evictIfNeeded(sizeBytes);

        const now = Date.now();
        // Keep the expiry a rewrite found, exactly as the RunView path does: recomputing it from
        // `now` on every write pushes a bounded entry's expiry forward for as long as anything keeps
        // rewriting it, so it never expires at all.
        const existingExpiry = this._registry.get(fingerprint)?.expiresAt;
        const expiresAt = existingExpiry ?? (ttlMs ? now + ttlMs : undefined);

        try {
            // The expiry must reach the STORE, not just this process's registry: another server
            // reading this slot has no registry entry for it, so a store-side TTL is the only thing
            // that bounds it there. Without it an external-data-source query result was served
            // forever by every server except the one that wrote it.
            await this._storageProvider.SetItem(fingerprint, data, CacheCategory.RunQueryCache,
                LocalCacheManager.runQueryWriteOptions(expiresAt, now, definition?.QueryID ?? queryId));

            this.registerEntry({
                key: fingerprint,
                type: 'runquery',
                name: queryName,
                fingerprint,
                cachedAt: now,
                lastAccessedAt: now,
                accessCount: 1,
                sizeBytes,
                maxUpdatedAt,
                rowCount: actualRowCount,
                expiresAt
            });
        } catch (e) {
            LogError(`LocalCacheManager.SetRunQueryResult failed: ${e}`);
        }
    }

    /**
     * Store options for a RunQuery slot: its expiry, and the query ID as the index group, so a
     * shared store can list every slot of one query whichever process wrote it.
     */
    private static runQueryWriteOptions(expiresAt: number | undefined, now: number, queryId: string | undefined): LocalStorageWriteOptions | undefined {
        const options: LocalStorageWriteOptions = {};
        if (expiresAt) {
            options.TTLSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000));
        }
        if (queryId) {
            options.IndexGroup = queryId.trim().toLowerCase();
        }
        return options.TTLSeconds !== undefined || options.IndexGroup !== undefined ? options : undefined;
    }

    /**
     * Retrieves a cached RunQuery result.
     *
     * @param fingerprint - The cache fingerprint
     * @param expectedDefinition - The query definition the caller would execute on a miss. When
     *   given, a slot written under a different definition (or one that records none) is a miss.
     *   On a process-local store the slot is also deleted; on a shared store it is left in place and
     *   this process's writes of the query's slots are held (see `handleSchemaMismatch`). Omit it
     *   where the caller cannot compute a definition (a client, whose slots the server validates).
     * @returns The cached results, maxUpdatedAt, rowCount, queryId and definition hash, or null if
     *   not found, expired, or written under another definition
     */
    public async GetRunQueryResult(fingerprint: string, expectedDefinition?: QueryDefinitionSignature): Promise<CachedRunQuerySlot | null> {
        if (!this._storageProvider || !this._config.enabled) return null;

        // Check if entry has expired
        const entry = this._registry.get(fingerprint);
        if (entry?.expiresAt && Date.now() > entry.expiresAt) {
            // Entry has expired, invalidate it
            await this.InvalidateRunQueryResult(fingerprint);
            this._stats.misses++;
            return null;
        }

        try {
            // Native object read — no JSON.parse needed.
            const parsed = await this._storageProvider.GetItem<CachedRunQueryData>(fingerprint, CacheCategory.RunQueryCache);

            if (parsed) {
                const mismatch = expectedDefinition
                    ? LocalCacheManager.findDefinitionMismatch(parsed, expectedDefinition, entry?.name)
                    : null;
                if (mismatch) {
                    this.handleSchemaMismatch(mismatch, 'serve', () => this.InvalidateRunQueryResult(fingerprint));
                    this._stats.misses++;
                    return null;
                }
                this.recordAccess(fingerprint);
                this._stats.hits++;
                // Handle legacy entries that may not have rowCount
                return {
                    results: parsed.results,
                    maxUpdatedAt: parsed.maxUpdatedAt,
                    rowCount: parsed.rowCount ?? parsed.results?.length ?? 0,
                    queryId: parsed.queryId,
                    queryName: parsed.queryName,
                    appliedParameters: parsed.appliedParameters,
                    fields: parsed.fields,
                    pageNumber: parsed.pageNumber,
                    pageSize: parsed.pageSize,
                    renderedSQL: parsed.renderedSQL,
                    // Pass-through, not optional garnish: the B43 gate serves an unresolvable-
                    // metadata slot ONLY to its warmer. Rebuilding this object without the field
                    // (the B38 omission pattern, which this session exists to stamp out — and
                    // which the first version of this very fix repeated) silently disabled that
                    // tie-break and with it TTL caching for runtime-created queries.
                    warmedForUserID: parsed.warmedForUserID,
                    // Same pass-through rule: a client sends it back to the server, which answers
                    // `stale` when its own definition differs.
                    definitionHash: parsed.definitionHash
                };
            }
        } catch (e) {
            LogError(`LocalCacheManager.GetRunQueryResult failed: ${e}`);
        }

        this._stats.misses++;
        return null;
    }

    /**
     * Compares a RunQuery slot's definition hash with the definition the caller expects. A slot
     * that records no hash was written before slots carried one, so nothing says which SQL produced
     * its rows; it counts as a mismatch with an unknown order.
     */
    private static findDefinitionMismatch(data: CachedRunQueryData, expected: QueryDefinitionSignature, queryName: string | undefined): SignatureMismatch | null {
        if (data.definitionHash === expected.Hash) {
            return null;
        }
        return {
            Subject: LocalCacheManager.runQuerySubject(expected, queryName),
            CachedHash: data.definitionHash ?? '',
            Current: { Hash: expected.Hash, Stamp: expected.Stamp },
            EntryIsNewer: LocalCacheManager.isNewerSchemaStamp(data.definitionStamp, expected.Stamp),
        };
    }

    /**
     * Invalidates a cached RunQuery result.
     *
     * @param fingerprint - The cache fingerprint to invalidate
     */
    public async InvalidateRunQueryResult(fingerprint: string): Promise<void> {
        if (!this._storageProvider) return;

        try {
            await this._storageProvider.Remove(fingerprint, CacheCategory.RunQueryCache);
            this.unregisterEntry(fingerprint);
        } catch (e) {
            LogError(`LocalCacheManager.InvalidateRunQueryResult failed: ${e}`);
        }
    }

    /**
     * Invalidates all cached RunQuery results for a specific query.
     * Useful when a query's underlying data changes and all related caches should be cleared.
     *
     * Matches this process's registry by name only, so it misses slots written by other processes
     * on a shared store and slots written under a former name.
     *
     * @param queryName - The query name to invalidate
     * @deprecated Use {@link InvalidateRunQueryResultsForQuery}, which finds a query's slots by ID
     *   in every process that shares the store.
     */
    public async InvalidateQueryCaches(queryName: string): Promise<void> {
        if (!this._storageProvider) return;

        const normalizedName = queryName.toLowerCase().trim();
        const toRemove: string[] = [];

        for (const [key, entry] of this._registry.entries()) {
            if (entry.type === 'runquery' && entry.name.toLowerCase().trim() === normalizedName) {
                toRemove.push(key);
            }
        }

        for (const key of toRemove) {
            try {
                await this._storageProvider.Remove(key, CacheCategory.RunQueryCache);
                this._registry.delete(key);
            } catch (e) {
                LogError(`LocalCacheManager.InvalidateQueryCaches failed for key ${key}: ${e}`);
            }
        }

        await this.persistRegistry();
    }

    /**
     * Deletes every cached RunQuery result of one query: the slots this process wrote, and on a
     * shared store every slot any process wrote with the query's ID (see {@link SetRunQueryResult}).
     * Slots keyed by the query's name alone, or written before slots were indexed, are not found;
     * a definition check on read (see {@link GetRunQueryResult}) keeps them from being served.
     * Never throws.
     *
     * @param queryId - The query whose slots to delete
     * @returns The number of slots deleted
     */
    public async InvalidateRunQueryResultsForQuery(queryId: string): Promise<number> {
        if (!this._storageProvider || !queryId) return 0;

        const keys = await this.findRunQueryKeysForQuery(queryId);
        let removed = 0;
        for (const key of keys) {
            try {
                await this._storageProvider.Remove(key, CacheCategory.RunQueryCache);
                this._registry.delete(key);
                removed++;
            } catch (e) {
                LogError(`LocalCacheManager.InvalidateRunQueryResultsForQuery failed for key ${key}: ${e}`);
            }
        }
        if (removed > 0) {
            await this.persistRegistry();
        }
        return removed;
    }

    /** The keys of one query's RunQuery slots: this process's registry, plus the shared index. */
    private async findRunQueryKeysForQuery(queryId: string): Promise<Set<string>> {
        const id = queryId.trim().toLowerCase();
        const keys = new Set<string>();
        for (const [key, entry] of this._registry.entries()) {
            // A fingerprint is `Name|ID|Category|Params[|Connection]`; matching any segment keeps a
            // name that itself contains '|' from hiding the ID.
            if (entry.type === 'runquery' && key.toLowerCase().split('|').includes(id)) {
                keys.add(key);
            }
        }
        if (this._storageProvider?.GetIndexGroupKeys) {
            try {
                for (const key of await this._storageProvider.GetIndexGroupKeys(CacheCategory.RunQueryCache, id)) {
                    keys.add(key);
                }
            } catch (e) {
                LogError(`LocalCacheManager: listing RunQuery slots of query ${queryId} failed: ${e}`);
            }
        }
        return keys;
    }

    /**
     * Gets the cache status (fingerprint data) for a RunQuery result.
     * Used for smart cache validation with the server.
     *
     * @param fingerprint - The cache fingerprint
     * @returns The cache status with maxUpdatedAt, rowCount and the definition hash the slot was
     *   written under, or null if not found/expired
     */
    public async GetRunQueryCacheStatus(fingerprint: string): Promise<{
        maxUpdatedAt: string;
        rowCount: number;
        definitionHash?: string;
    } | null> {
        const cached = await this.GetRunQueryResult(fingerprint);
        if (!cached) return null;

        return {
            maxUpdatedAt: cached.maxUpdatedAt,
            rowCount: cached.rowCount,
            definitionHash: cached.definitionHash
        };
    }

    // ========================================================================
    // REGISTRY QUERIES (FOR DASHBOARD)
    // ========================================================================

    /**
     * Returns all cache entries for dashboard display.
     */
    public GetAllEntries(): CacheEntryInfo[] {
        return [...this._registry.values()];
    }

    /**
     * Returns cache entries filtered by type.
     *
     * @param type - The cache entry type to filter by
     */
    public GetEntriesByType(type: CacheEntryType): CacheEntryInfo[] {
        return this.GetAllEntries().filter(e => e.type === type);
    }

    /**
     * Returns comprehensive cache statistics.
     */
    public GetStats(): CacheStats {
        const entries = this.GetAllEntries();
        const byType: Record<CacheEntryType, { count: number; sizeBytes: number }> = {
            dataset: { count: 0, sizeBytes: 0 },
            runview: { count: 0, sizeBytes: 0 },
            runquery: { count: 0, sizeBytes: 0 }
        };

        let totalSizeBytes = 0;
        let oldestEntry = Infinity;
        let newestEntry = 0;

        for (const entry of entries) {
            byType[entry.type].count++;
            byType[entry.type].sizeBytes += entry.sizeBytes;
            totalSizeBytes += entry.sizeBytes;
            if (entry.cachedAt < oldestEntry) oldestEntry = entry.cachedAt;
            if (entry.cachedAt > newestEntry) newestEntry = entry.cachedAt;
        }

        return {
            totalEntries: entries.length,
            totalSizeBytes,
            byType,
            oldestEntry: entries.length > 0 ? oldestEntry : 0,
            newestEntry,
            hits: this._stats.hits,
            misses: this._stats.misses
        };
    }

    /**
     * Calculates the cache hit rate as a percentage.
     */
    public GetHitRate(): number {
        const total = this._stats.hits + this._stats.misses;
        return total > 0 ? (this._stats.hits / total) * 100 : 0;
    }

    // ========================================================================
    // BULK OPERATIONS
    // ========================================================================

    /**
     * Clears all cache entries of a specific type.
     *
     * @param type - The cache entry type to clear
     * @returns The number of entries cleared
     */
    public async ClearByType(type: CacheEntryType): Promise<number> {
        if (!this._storageProvider) return 0;

        const entries = this.GetEntriesByType(type);
        for (const entry of entries) {
            await this.clearSlot(entry, 'ClearByType');
        }

        await this.persistRegistry();
        return entries.length;
    }

    /**
     * Clears the slot of every cache entry registered when the call starts. A new slot stored while it runs is kept.
     *
     * @returns The number of entries cleared
     */
    public async ClearAll(): Promise<number> {
        if (!this._storageProvider) return 0;

        const entries = Array.from(this._registry.values());
        const count = entries.length;
        for (const entry of entries) {
            await this.clearSlot(entry, 'ClearAll');
        }

        this._stats = { hits: 0, misses: 0 };
        await this.persistRegistry();
        return count;
    }

    /** Removes the slot of `entry` for `caller`. A run-view slot that is being rewritten is removed after that. */
    private async clearSlot(entry: CacheEntryInfo, caller: string): Promise<void> {
        const remove = () => this.removeSlot(entry.key, entry.type);
        try {
            await (entry.type === 'runview' ? this.withLocalFingerprintLock(entry.key, remove) : remove());
        } catch (e) {
            LogError(`LocalCacheManager.${caller} failed for key ${entry.key}: ${e}`);
        }
    }

    /**
     * Resets the hit/miss statistics.
     */
    public ResetStats(): void {
        this._stats = { hits: 0, misses: 0 };
    }

    // ========================================================================
    // INTERNAL HELPERS
    // ========================================================================

    /**
     * Maps a cache entry type to its storage category.
     */
    private getCategoryForType(type: CacheEntryType): CacheCategory {
        switch (type) {
            case 'runview':
                return CacheCategory.RunViewCache;
            case 'runquery':
                return CacheCategory.RunQueryCache;
            case 'dataset':
                return CacheCategory.DatasetCache;
            default:
                return CacheCategory.Default;
        }
    }

    /**
     * Builds a cache key for a dataset.
     */
    private buildDatasetKey(
        name: string,
        itemFilters: DatasetItemFilterType[] | undefined,
        keyPrefix: string
    ): string {
        const filterKey = itemFilters
            ? '{' + itemFilters.map(f => `"${f.ItemCode}":"${f.Filter}"`).join(',') + '}'
            : '';
        return keyPrefix + '__DATASET__' + name + filterKey;
    }

    /**
     * Registers a cache entry in the registry.
     */
    private registerEntry(entry: CacheEntryInfo): void {
        this._registry.set(entry.key, entry);
        // Debounce registry persistence to avoid too many writes
        this.debouncedPersistRegistry();
    }

    /**
     * Unregisters a cache entry from the registry.
     */
    private unregisterEntry(key: string): void {
        this._registry.delete(key);
        this._lastVerifiedAt.delete(key);
        this.debouncedPersistRegistry();
    }

    /**
     * Records an access to a cache entry (updates lastAccessedAt and accessCount).
     */
    private recordAccess(key: string): void {
        const entry = this._registry.get(key);
        if (entry) {
            entry.lastAccessedAt = Date.now();
            entry.accessCount++;
            // Don't persist on every access - too expensive
        }
    }

    /**
     * True when the registry must stay in this process: either the storage is shared across a
     * multi-server fleet (`SharedAcrossProcesses`), or the provider explicitly requests a
     * process/tab-local registry (`ProcessLocalRegistry`, e.g. browser tabs sharing IndexedDB
     * through a SharedWorker without multi-server fleet semantics). Keeping the registry in
     * memory prevents peers/tabs from overwriting one shared registry key with their own
     * accounting. Entries written by other processes are found through the provider's
     * per-entity index instead ({@link resolveFingerprintsForEntity}).
     */
    private registryIsProcessLocalOnly(): boolean {
        return this._storageProvider?.SharedAcrossProcesses === true
            || this._storageProvider?.ProcessLocalRegistry === true;
    }

    /**
     * Loads the registry from storage.
     */
    private async loadRegistry(): Promise<void> {
        if (!this._storageProvider || this.registryIsProcessLocalOnly()) return;

        try {
            // Native object read — registry is a plain CacheEntryInfo[] array.
            const parsed = await this._storageProvider.GetItem<CacheEntryInfo[]>(this.REGISTRY_KEY, CacheCategory.Metadata);
            if (parsed && Array.isArray(parsed)) {
                this._registry = new Map(parsed.map(e => [e.key, e]));

                // Rebuild entity→fingerprint reverse index from persisted registry
                // so that BaseEntity events can find cached entries after a server restart
                for (const entry of this._registry.values()) {
                    if (entry.fingerprint) {
                        this.addToEntityIndex(entry.fingerprint);
                    }
                }
            }
        } catch (e) {
            this._registry.clear();
        }
    }

    private _persistTimeout: ReturnType<typeof setTimeout> | null = null;

    /**
     * Debounced registry persistence to avoid too many writes.
     */
    private debouncedPersistRegistry(): void {
        if (this._persistTimeout) {
            clearTimeout(this._persistTimeout);
        }
        this._persistTimeout = setTimeout(() => {
            this.persistRegistry();
        }, 1000); // 1 second debounce
    }

    /**
     * Persists the registry to storage.
     */
    private async persistRegistry(): Promise<void> {
        if (!this._storageProvider || this.registryIsProcessLocalOnly()) return;

        try {
            // Native object storage — store the entries array directly.
            await this._storageProvider.SetItem<CacheEntryInfo[]>(this.REGISTRY_KEY, this.GetAllEntries(), CacheCategory.Metadata);
        } catch (e) {
            // Ignore persistence errors - cache is still functional
        }
    }

    /**
     * Estimates the size of a string in bytes.
     */
    private estimateSize(value: string): number {
        // Approximate size: UTF-16 strings are ~2 bytes per character
        return value.length * 2;
    }

    /**
     * Estimates the byte size of a cached result-set WITHOUT fully serializing it.
     *
     * Eviction accounting is explicitly approximate, so instead of `JSON.stringify(entireArray)`
     * — which ran an O(rows × fields) serialization on every cache write, including the per-
     * save/delete `storeCachedResults` hot path — we average a small RANDOM sample of rows and
     * scale by row count. Random (not first-N) sampling avoids systematic skew when rows are
     * heterogeneous (e.g. a nullable large JSON/text column whose head rows happen to be null
     * or oversized).
     *
     * Sample size = clamp(ceil(rowCount × 10%), 3, 10); rows ≤ 3 are measured in full; 0 → 0.
     */
    private estimateResultsSize(results: unknown[] | null | undefined): number {
        const rowCount = results?.length ?? 0;
        if (rowCount === 0) return 0;

        // Per-row stringify guarded against circular references. Eviction sizing is explicitly
        // approximate and never affects correctness, so a circular (or otherwise non-serializable)
        // row must NOT throw — it would do so non-deterministically here because rows are sampled
        // at random. On failure we contribute 0 length for that row (a harmless under-estimate).
        const sumLen = (idx: number): number => {
            try {
                return JSON.stringify(results![idx])?.length ?? 0;
            } catch {
                return 0;
            }
        };

        const sampleCount = rowCount <= 3 ? rowCount : Math.min(10, Math.max(3, Math.ceil(rowCount * 0.10)));
        if (sampleCount >= rowCount) {
            // Small result set — measure every row (no point sampling).
            let total = 0;
            for (let i = 0; i < rowCount; i++) total += sumLen(i);
            return total * 2;
        }

        // Average a sample of distinct random row indexes, then scale by row count.
        const seen = new Set<number>();
        let total = 0;
        while (seen.size < sampleCount) {
            const idx = Math.floor(Math.random() * rowCount);
            if (seen.has(idx)) continue;
            seen.add(idx);
            total += sumLen(idx);
        }
        const avgLen = total / sampleCount;
        return Math.ceil(avgLen * rowCount) * 2;
    }

    /**
     * The largest single entry this cache will store, in bytes, or 0 when no ceiling
     * applies (`maxEntryPercentOfCache: 0`).
     *
     * `'auto'` derives it from the budget — the whole budget less
     * {@link SINGLE_ENTRY_RESERVE_PERCENT} — so the ceiling grows with the memory the
     * operator gave the cache instead of being a small fixed fraction that the biggest
     * entity can never fit under. An explicit percentage is honoured as a stricter
     * ceiling, clamped to {@link HARD_MAX_ENTRY_PERCENT} so no configuration can admit an
     * entry that leaves the cache with less free space than one eviction pass needs.
     */
    public get MaxEntrySizeBytes(): number {
        const pct = this.effectiveMaxEntryPercent;
        if (pct <= 0) return 0;
        return Math.floor(this._config.maxSizeBytes * pct / 100);
    }

    /**
     * The per-entry ceiling as a percentage of the budget, with `'auto'` resolved and an
     * explicit configuration clamped. 0 or below means "no ceiling".
     */
    private get effectiveMaxEntryPercent(): number {
        const pct = this._config.maxEntryPercentOfCache;
        if (pct === 'auto') {
            return 100 - Math.max(SINGLE_ENTRY_RESERVE_PERCENT, EVICTION_THRASH_FLOOR_PERCENT);
        }
        return Math.min(pct, HARD_MAX_ENTRY_PERCENT);
    }

    /**
     * Returns true when a single entry of the given estimated size exceeds
     * {@link MaxEntrySizeBytes} and must not be cached. See the config property's doc
     * comment for the rationale — in short, an entry that cannot be RETAINED within the
     * budget would be evicted again on the next store, so caching it is churn. An entry
     * that fits is cached however large it is: the cases that most need caching are the
     * large ones.
     */
    private exceedsMaxEntrySize(sizeBytes: number): boolean {
        const ceiling = this.MaxEntrySizeBytes;
        if (ceiling <= 0) return false;
        return sizeBytes > ceiling;
    }

    /**
     * Renders the decline of an oversized entry as something an operator can act on: what
     * the ceiling is, and the `cacheSettings.maxMemoryMB` that would admit this entry.
     * The old message reported raw byte counts and a percentage, which named the symptom
     * but not the lever — and the entries it declines are exactly the expensive queries
     * whose absence from the cache costs the most.
     */
    private describeOversizedEntry(label: string, sizeBytes: number): string {
        const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);
        const pct = this.effectiveMaxEntryPercent;
        const head = `[CACHE-WRITE-GATE] Not caching "${label}" — ${mb(sizeBytes)}MB exceeds the largest single entry this cache can retain (${mb(this.MaxEntrySizeBytes)}MB of a ${mb(this._config.maxSizeBytes)}MB budget). Every read of it goes to the database.`;
        // pct can only be <= 0 with the ceiling disabled, in which case nothing is declined
        // and this message is never produced — but the arithmetic below must not divide by it.
        if (pct <= 0) return head;
        const requiredBudgetMB = Math.ceil((sizeBytes * 100 / pct) / 1024 / 1024);
        return `${head} To cache it, raise cacheSettings.maxMemoryMB to ${requiredBudgetMB} or more.`;
    }

    /**
     * Evicts entries if needed to make room for new data.
     *
     * Frees the DEFICIT — how far over budget the cache would be with the incoming entry —
     * rounded up to {@link EVICTION_THRASH_FLOOR_PERCENT} of the budget so a run of stores
     * near the budget does not evict on every one. It deliberately does not free the
     * incoming entry's whole size: for a large entry arriving into a mostly empty cache the
     * deficit is small, and freeing the entry's full size instead emptied the cache to make
     * room that was already there. That over-eviction is what made a large entry look
     * inherently destructive, and it is why the per-entry ceiling used to be set low enough
     * to exclude every large entry.
     */
    private async evictIfNeeded(neededBytes: number): Promise<void> {
        if (!this._storageProvider) return;

        let currentSizeBytes = 0;
        for (const entry of this._registry.values()) {
            currentSizeBytes += entry.sizeBytes;
        }
        const deficitBytes = (currentSizeBytes + neededBytes) - this._config.maxSizeBytes;

        if (deficitBytes <= 0) return;

        const thrashFloorBytes = Math.floor(this._config.maxSizeBytes * EVICTION_THRASH_FLOOR_PERCENT / 100);
        const targetFreeBytes = Math.max(deficitBytes, thrashFloorBytes);

        await this.evict(targetFreeBytes);
    }

    /**
     * Removes one slot, unless its fingerprint lock is held: a slot that is being rewritten is left
     * alone. Never waits for that lock, because evictions run inside work that can hold one.
     *
     * @returns true when the slot was removed
     */
    private async tryEvictSlot(key: string): Promise<boolean> {
        if (this._fingerprintLocks.has(key)) return false;

        return this.withLocalFingerprintLock(key, async () => {
            const entry = this._registry.get(key);
            if (!entry) return false;
            try {
                await this.removeSlot(key, entry.type);
                return true;
            } catch {
                return false; // The caller continues with the next slot
            }
        });
    }

    /**
     * Removes one slot from the store and from the registry. A store that runs during the removal takes no
     * lock, so the entry it registers is kept: its data must stay reachable by invalidation.
     */
    private async removeSlot(key: string, type: CacheEntryType): Promise<void> {
        if (!this._storageProvider) return;
        const entry = this._registry.get(key);
        const category = this.getCategoryForType(type);
        await this._storageProvider.Remove(key, category);
        if (type === 'dataset') {
            await this._storageProvider.Remove(key + '_date', category);
        }
        if (this._registry.get(key) === entry) {
            this.forgetRegistryEntry(key);
        }
    }

    /**
     * Evicts entries based on the configured eviction policy.
     */
    private async evict(targetBytes: number): Promise<void> {
        if (!this._storageProvider) return;

        const entries = this.GetAllEntries().filter(e => !this._fingerprintLocks.has(e.key));

        // Sort by eviction policy
        switch (this._config.evictionPolicy) {
            case 'lru':
                entries.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
                break;
            case 'lfu':
                entries.sort((a, b) => a.accessCount - b.accessCount);
                break;
            case 'fifo':
                entries.sort((a, b) => a.cachedAt - b.cachedAt);
                break;
        }

        let freedBytes = 0;
        const toDelete: string[] = [];

        for (const entry of entries) {
            if (freedBytes >= targetBytes) break;
            toDelete.push(entry.key);
            freedBytes += entry.sizeBytes;
        }

        if (toDelete.length > 0) {
            LogStatusEx({ message: `    🗑️ [Cache EVICT] Evicting ${toDelete.length} entries to free ${freedBytes} bytes: ${toDelete.map(k => `"${k}"`).join(', ')}`, verboseOnly: true });
        }

        for (const key of toDelete) {
            await this.tryEvictSlot(key);
        }

        await this.persistRegistry();
    }

    /**
     * Returns the memory limit in bytes for a given entity based on
     * maxPercentOfCachePerEntity. Returns 0 if no limit applies.
     */
    private getEntityMemoryLimitBytes(): number {
        const pct = this._config.maxPercentOfCachePerEntity;
        if (pct <= 0) return 0;
        return Math.floor(this._config.maxSizeBytes * pct / 100);
    }

    /**
     * Enforces per-entity memory limits. When an entity's total cached bytes
     * (including the incoming entry) would exceed its limit, evicts the
     * least-recently-accessed entries for that entity until under the limit.
     * @param incomingSizeBytes - estimated size of the entry about to be stored
     */
    private async enforcePerEntityMemoryLimit(entityName: string, incomingSizeBytes: number): Promise<void> {
        const limitBytes = this.getEntityMemoryLimitBytes();
        if (limitBytes <= 0 || !this._storageProvider) return;

        const fingerprints = this._entityFingerprintIndex.get(entityName);
        if (!fingerprints || fingerprints.size === 0) return;

        // Sum up total bytes for this entity, including the incoming entry
        const entries = [...fingerprints]
            .map(fp => this._registry.get(fp))
            .filter((e): e is CacheEntryInfo => !!e);

        const totalBytes = entries.reduce((sum, e) => sum + e.sizeBytes, 0) + incomingSizeBytes;
        if (totalBytes <= limitBytes) return;

        // Sort by lastAccessedAt ascending (LRU first)
        entries.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

        let bytesToFree = totalBytes - limitBytes;
        if (this._config.verboseLogging) {
            LogStatusEx({ message: `    🗑️ [Cache PER-ENTITY EVICT] Entity "${entityName}" using ${(totalBytes / 1024 / 1024).toFixed(1)}MB (limit: ${(limitBytes / 1024 / 1024).toFixed(1)}MB), evicting LRU entries`, verboseOnly: true });
        }

        for (const entry of entries) {
            if (bytesToFree <= 0) break;
            if (await this.tryEvictSlot(entry.key)) {
                bytesToFree -= entry.sizeBytes;
            }
        }

        this.debouncedPersistRegistry();
    }

    /**
     * Handle for the periodic eviction sweep timer.
     */
    private _sweepTimer: ReturnType<typeof setInterval> | null = null;

    /**
     * Starts the periodic eviction sweep timer. Called during initialization.
     * The sweep catches entries that should have been evicted (TTL expired)
     * but weren't because no new stores triggered eviction.
     */
    private startEvictionSweep(): void {
        this.stopEvictionSweep(); // Clear any existing timer

        const intervalMs = this._config.evictionSweepIntervalMs;
        if (intervalMs <= 0) return; // Disabled

        this._sweepTimer = setInterval(() => {
            this.runEvictionSweep().catch(err => {
                LogError(`LocalCacheManager: eviction sweep failed: ${(err as Error).message}`);
            });
        }, intervalMs) as unknown as ReturnType<typeof setInterval>;

        // Don't prevent Node.js process from exiting
        if (typeof this._sweepTimer === 'object' && 'unref' in this._sweepTimer) {
            (this._sweepTimer as { unref(): void }).unref();
        }
    }

    /**
     * Stops the periodic eviction sweep timer.
     */
    private stopEvictionSweep(): void {
        if (this._sweepTimer) {
            clearInterval(this._sweepTimer);
            this._sweepTimer = null;
        }
    }

    /**
     * Runs a single eviction sweep: evicts entries that have exceeded their TTL
     * or entries for entities that are over their per-entity cap.
     */
    private async runEvictionSweep(): Promise<void> {
        if (!this._storageProvider || !this._config.enabled) return;

        const now = Date.now();
        // On a shared store this process must not age out entries by its OWN clock: every server
        // would delete the same keys on its own schedule and publish a `removed` for each, and the
        // peers would reload every affected engine — a fleet-wide deletion and reload storm for
        // entries the store already expires itself (the Redis provider sets a per-key TTL). The
        // local TTL stays in force for process-private stores, where nothing else can expire them.
        const sharedStore = this._storageProvider.SharedAcrossProcesses === true;
        const ttlMs = sharedStore ? 0 : this._config.defaultTTLMs;
        if (sharedStore && this._config.defaultTTLMs > 0 && !this._sharedTTLWarned) {
            this._sharedTTLWarned = true;
            LogWarning(`LocalCacheManager: defaultTTLSeconds is set but the cache store is shared across processes — expiry is left to the store itself (set the store's own TTL, e.g. REDIS_TTL_SECONDS / cacheSettings.sharedCacheTTLSeconds)`, 'Cache');
        }
        const toDelete: string[] = [];
        // Entries to drop from this process's bookkeeping WITHOUT touching the store. An entry that
        // carries its own `expiresAt` always handed the store the matching TTL when it was written,
        // so a shared store expires the key itself. Deleting it here as well means every server
        // removes the same key on its own clock and publishes a `removed` for it, and every peer
        // reloads the affected engine — the storm the TTL branch above already avoids, in miniature.
        // Forgetting it locally still matters: otherwise this registry records slots the store no
        // longer has.
        const toForget: string[] = [];

        for (const [key, entry] of this._registry) {
            // A slot that is being rewritten waits for the next sweep
            if (this._fingerprintLocks.has(key)) continue;
            // TTL expiry check
            if (ttlMs > 0 && entry.cachedAt + ttlMs < now) {
                toDelete.push(key);
                continue;
            }
            // expiresAt check (if set individually)
            if (entry.expiresAt && entry.expiresAt < now) {
                (sharedStore ? toForget : toDelete).push(key);
            }
        }

        if (toDelete.length > 0 || toForget.length > 0) {
            if (this._config.verboseLogging) {
                LogStatusEx({ message: `    🗑️ [Cache SWEEP] Evicting ${toDelete.length} TTL-expired entries` +
                    (toForget.length > 0 ? `, forgetting ${toForget.length} the shared store expires itself` : ''), verboseOnly: true });
            }

            for (const key of toDelete) {
                await this.tryEvictSlot(key);
            }
            for (const key of toForget) {
                this.forgetRegistryEntry(key);
            }

            await this.persistRegistry();
        }
    }

    /** Drops one entry from the registry and the fingerprint index, leaving the store alone. @internal */
    private forgetRegistryEntry(key: string): void {
        const entry = this._registry.get(key);
        if (entry?.fingerprint) {
            this.removeFromEntityIndex(entry.fingerprint);
        }
        this._registry.delete(key);
        this._lastVerifiedAt.delete(key);
    }
}
