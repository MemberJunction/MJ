/**
 * @fileoverview Two-tier caching provider (L1 in-process frozen CoW + L2 distributed Redis).
 *
 * Implements {@link ILocalStorageProvider} with:
 * - **L1 RAM**: in-process byte-bounded LRU cache with deep-frozen objects (0.001 ms hits, reference sharing)
 * - **L2 Redis**: persistent shared cache across all cluster nodes (via RedisLocalStorageProvider)
 * - **Differential Row Patching**: peer row_delta events update L1 via Copy-on-Write without re-fetching
 * - **Automatic Sync & Eviction**: pub/sub event integration and reconciliation flushes
 *
 * @module @memberjunction/redis-provider
 */

import type {
    CacheChangedEvent,
    CacheRowDeltaPayload,
    CachedRunViewData,
    ILocalStorageProvider,
} from '@memberjunction/core';
import { LocalCacheManager, LogError } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    RedisLocalStorageProvider,
    ExtendedWriteOptions,
    type ChannelMessageHandler,
} from './RedisLocalStorageProvider.js';

/**
 * Configuration options for {@link TwoTierCacheStorageProvider}.
 */
export interface TwoTierCacheConfig {
    /**
     * Maximum bytes for in-memory L1 cache.
     * @default 134217728 (128 MB)
     */
    MaxL1Bytes?: number;

    /**
     * Categories allowed to be cached in L1 RAM.
     * Categories not listed (such as 'default' or 'Metadata') bypass L1 and delegate directly to Redis.
     * @default ['RunViewCache', 'DatasetCache', 'RunQueryCache']
     */
    CategoriesInL1?: ReadonlyArray<string>;
}

/**
 * Metadata tracked for each L1 cache slot.
 */
interface L1Entry {
    Value: unknown;
    SizeBytes: number;
    ExpiresAt: number | null;
    Category: string;
    Key: string;
}

/** Shared only by overlapping misses for the same key, until a write or invalidation supersedes them. */
interface PendingPromotion {
    l1Key: string;
    category: string;
    readers: number;
    /** Completion only. A raw Redis value may be mutable or have no verified lifetime. */
    ready?: Promise<void>;
    finish?: () => void;
    needsOwnRead: boolean;
    /** Only a frozen, admitted entry can outlive LRU eviction for these readers. */
    admitted?: L1Entry;
}

/**
 * Deep-freezes an object tree recursively using a WeakSet to guard against cycles.
 * When an object or row is already frozen, it returns immediately in O(1).
 */
export function DeepFreeze<T>(obj: T, visited: WeakSet<object> = new WeakSet()): T {
    if (obj === null || typeof obj !== 'object') {
        return obj;
    }
    if (Object.isFrozen(obj) || visited.has(obj as object)) {
        return obj;
    }
    visited.add(obj as object);

    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
            DeepFreeze(obj[i], visited);
        }
    } else {
        const record = obj as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            DeepFreeze(record[key], visited);
        }
    }
    try {
        return Object.freeze(obj);
    } catch {
        return obj;
    }
}

// Eight equal intervals include both ends and the midpoint. The fixed sample
// bounds work on large slots and avoids extrapolating from a sparse first row.
const ROW_SAMPLE_INTERVALS = 8;

/**
 * Fast approximate byte size estimator for L1 heap budget management.
 */
function estimateSizeBytes(value: unknown): number {
    if (value === null || value === undefined) return 8;
    if (typeof value === 'string') return value.length * 2;
    if (typeof value === 'number') return 8;
    if (typeof value === 'boolean') return 4;
    if (Array.isArray(value)) {
        if (value.length === 0) return 32;
        const intervals = Math.min(ROW_SAMPLE_INTERVALS, value.length - 1);
        let bytes = estimateSizeBytes(value[0]);
        for (let i = 1; i <= intervals; ++i) {
            bytes += estimateSizeBytes(value[Math.floor(i * (value.length - 1) / intervals)]);
        }
        return 32 + Math.ceil(bytes * value.length / (intervals + 1));
    }
    if (typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (Array.isArray(obj.results)) {
            const resultsSize = estimateSizeBytes(obj.results);
            return 256 + resultsSize;
        }
        let size = 64;
        for (const [k, v] of Object.entries(obj)) {
            size += k.length * 2 + (typeof v === 'string' ? v.length * 2 : 16);
        }
        return size;
    }
    return 64;
}

/**
 * ProviderBase stores a dataset as Results[] of tables, each with its own
 * Results[] of rows. Tables have unrelated sizes, so sample only within each
 * table. Keep the flat scalar estimate for the timestamp companion entry.
 */
function estimateDatasetBytes(value: unknown): number {
    let bytes = estimateSizeBytes(value);
    if (!value || typeof value !== 'object' || !('Results' in value) || !Array.isArray(value.Results)) {
        return bytes;
    }
    for (const table of value.Results) {
        bytes += estimateSizeBytes(table);
        if (table && Array.isArray(table.Results)) bytes += estimateSizeBytes(table.Results);
    }
    return bytes;
}

/**
 * Matches two record rows by primary key fields using NormalizeUUID / UUIDsEqual.
 */
function rowsMatch(
    rowA: Record<string, unknown>,
    rowB: Record<string, unknown>,
    pkFields: string[]
): boolean {
    for (const pk of pkFields) {
        const valA = rowA[pk];
        const valB = rowB[pk];
        if (valA === undefined || valB === undefined || valA === null || valB === null) {
            return false;
        }
        if (!UUIDsEqual(String(valA), String(valB))) {
            return false;
        }
    }
    return true;
}

/** Return null when a delta cannot identify a single normalized key safely. */
function uniqueRowIndex(
    rows: Array<Record<string, unknown>>,
    key: Record<string, unknown>,
    fields: string[]
): number | null {
    // The legacy composite field format does not escape its separator.
    if (fields.some(field => key[field] == null || (fields.length > 1 && String(key[field]).includes('\u001f')))) {
        return null;
    }
    let match = -1;
    for (let i = 0; i < rows.length; ++i) {
        if (!rowsMatch(rows[i], key, fields)) continue;
        if (match !== -1) return null;
        match = i;
    }
    return match;
}

type DeltaRow = CacheRowDeltaPayload['upsertedRows'][number];

/** Use the same identity as the single-row comparison and the Redis hash fields. */
function normalizedDeltaKey(row: DeltaRow, fields: string[]): string | null {
    if (fields.length === 1) {
        const value = row[fields[0]];
        return value == null ? null : NormalizeUUID(String(value));
    }
    let result = '';
    for (let i = 0; i < fields.length; i++) {
        const value = row[fields[i]];
        if (value == null) return null;
        const part = String(value);
        if (part.includes('\u001f')) return null;
        if (i) result += '\u001f';
        result += NormalizeUUID(part);
    }
    return result;
}

/**
 * Reject obvious misses before allocating a composite or lowercased key.
 * Four trailing ASCII bytes fit in one integer. ASCII letter case is ignored.
 * Non-ASCII suffixes disable the shortcut, and every hit still checks the full key.
 */
function deltaSuffix(value: DeltaRow[string]): number | null {
    if (value == null) return null;
    const text = String(value).trim();
    let suffix = 0;
    for (let i = Math.max(0, text.length - 4); i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code > 127) return null;
        suffix = (suffix << 8) | (code | 32);
    }
    return suffix;
}

function indexPeerChanges(
    fields: string[], writes: CacheRowDeltaPayload['upsertedRows'], removes: CacheRowDeltaPayload['deletedPrimaryKeys']
) {
    // Insert writes first so the map retains their first occurrence, including
    // when a key is removed and inserted again in the same transaction.
    const changes = new Map<string, { replacement?: DeltaRow; deleted: boolean; matched: boolean }>();
    const suffixes = new Set<number | null>();
    const last = fields[fields.length - 1];
    for (const row of writes) {
        const key = normalizedDeltaKey(row, fields);
        if (key === null) return null;
        suffixes.add(deltaSuffix(row[last]));
        changes.set(key, { replacement: row, deleted: false, matched: false });
    }
    for (const row of removes) {
        const key = normalizedDeltaKey(row, fields);
        if (key === null) return null;
        suffixes.add(deltaSuffix(row[last]));
        const change = changes.get(key);
        if (change) change.deleted = true;
        else changes.set(key, { deleted: true, matched: false });
    }

    return { changes, suffixes, last };
}

/** Index only the changes. Leave unrelated duplicate identities untouched. */
function mergePeerDelta(rows: DeltaRow[], delta: CacheRowDeltaPayload): DeltaRow[] | null {
    const fields = delta.primaryKeyFields;
    const removes = Array.isArray(delta.deletedPrimaryKeys) ? delta.deletedPrimaryKeys : [];
    const writes = Array.isArray(delta.upsertedRows) ? delta.upsertedRows : [];
    if (removes.length + writes.length <= 1) {
        const result = rows.slice();
        if (!removes.length && !writes.length) return result;
        const index = uniqueRowIndex(rows, removes.length ? removes[0] : writes[0], fields);
        if (index === null) return null;
        if (removes.length) {
            if (index >= 0) result.splice(index, 1);
        } else if (index >= 0) result[index] = writes[0];
        else result.push(writes[0]);
        return result;
    }

    const pending = indexPeerChanges(fields, writes, removes);
    if (!pending) return null;
    const { changes, suffixes, last } = pending;
    const filterSuffixes = !suffixes.has(null);
    const result = rows.slice();
    let destination = 0;
    for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        const suffix = filterSuffixes ? deltaSuffix(row[last]) : null;
        const key = suffix === null || suffixes.has(suffix) ? normalizedDeltaKey(row, fields) : null;
        const change = key === null ? undefined : changes.get(key);
        if (!change) {
            if (destination !== index) result[destination] = row;
            destination++;
            continue;
        }
        if (change.matched) return null;
        change.matched = true;
        if (!change.deleted && change.replacement) result[destination++] = change.replacement;
    }
    result.length = destination;
    for (const change of changes.values()) {
        if (change.replacement && (!change.matched || change.deleted)) result.push(change.replacement);
    }
    return result;
}

/**
 * Two-tier cache storage provider combining an in-process deep-frozen L1 LRU heap cache
 * with a cluster-shared L2 Redis backend.
 */
export class TwoTierCacheStorageProvider implements ILocalStorageProvider {
    /**
     * `true` — L1 stores and returns deep-frozen live object references for 0.001 ms hits.
     */
    public readonly SharesReferences = true;

    /**
     * `true` — backed by distributed Redis for persistence across process restarts.
     */
    public readonly SupportsCrossProcessPersistence = true;

    /**
     * `true` — L2 Redis is shared across processes and replicas.
     */
    public readonly SharedAcrossProcesses = true;

    private readonly _redis: RedisLocalStorageProvider;
    private readonly _maxL1Bytes: number;
    private readonly _categoriesInL1: Set<string>;
    private readonly _l1Map = new Map<string, L1Entry>();
    private readonly _pendingPromotions = new Map<string, PendingPromotion>();
    private _currentL1Bytes: number = 0;
    // An active reader may reuse an evicted snapshot only across ordinary LRU
    // churn. Any mutation makes it consult current L1 exclusively.
    private _invalidationSerial = 0;
    private readonly _unsubs: Array<() => void> = [];

    public constructor(redisProvider: RedisLocalStorageProvider, config?: TwoTierCacheConfig) {
        this._redis = redisProvider;
        this._maxL1Bytes = config?.MaxL1Bytes ?? 128 * 1024 * 1024;
        const categories = config?.CategoriesInL1 ?? ['RunViewCache', 'DatasetCache', 'RunQueryCache'];
        this._categoriesInL1 = new Set(categories);

        // Subscribe to Redis cache events for automatic peer synchronization
        this._unsubs.push(
            this._redis.OnCacheChanged(event => this.handleRedisCacheChanged(event))
        );
        this._unsubs.push(
            this._redis.OnReconciliationRequired(() => this.ClearL1())
        );
    }

    /**
     * Exposes the underlying L2 Redis provider.
     */
    public get RedisProvider(): RedisLocalStorageProvider {
        return this._redis;
    }

    /**
     * Current total bytes occupied by entries in the L1 RAM cache.
     */
    public get CurrentL1Bytes(): number {
        return this._currentL1Bytes;
    }

    /**
     * Total count of slots currently stored in L1.
     */
    public get L1EntryCount(): number {
        return this._l1Map.size;
    }

    /**
     * Retrieves an item from L1 if eligible and cached, otherwise reads from Redis L2 and populates L1.
     */
    public async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
        const cat = category ?? 'default';
        if (!this._categoriesInL1.has(cat)) {
            return this._redis.GetItem<T>(key, cat);
        }

        const l1Key = this.buildL1Key(key, cat);
        const entry = this.readL1Entry(l1Key);
        if (entry) return entry.Value as T;

        const pending = this.beginPromotion(l1Key, cat);
        const owner = pending.readers === 1;
        try {
            if (!owner) {
                const serial = this._invalidationSerial;
                await pending.ready;
                if (!this.needsOwnRead(pending)) {
                    return this.currentValue<T>(l1Key, serial, pending.admitted?.Value as T, pending.admitted?.ExpiresAt);
                }
            }
            const deadlines = new Map<string, number | null>();
            const value = await this._redis.GetItem<T>(key, cat, deadlines);
            return this.promote(key, value, pending, deadlines.get(key));
        } finally {
            if (owner) this.finishPromotion(pending);
            this.endPromotion(pending);
        }
    }

    /**
     * Batched retrieval across L1 and L2.
     */
    public async GetItems<T = unknown>(keys: string[], category?: string): Promise<Map<string, T | null>> {
        const cat = category ?? 'default';
        if (!this._categoriesInL1.has(cat) || keys.length === 0) {
            return this._redis.GetItems<T>(keys, cat);
        }

        const serial = this._invalidationSerial;
        const deadlines = new Map<string, number | null>();
        const result = new Map<string, T | null>();
        const pending = new Map<string, PendingPromotion>();
        const owned: string[] = [];
        const following: string[] = [];
        const unique = new Set(keys);
        for (const key of unique) {
            const l1Key = this.buildL1Key(key, cat);
            const entry = this.readL1Entry(l1Key);
            if (entry) {
                result.set(key, entry.Value as T);
                deadlines.set(key, entry.ExpiresAt);
            } else {
                result.set(key, null); // preserve request order regardless of which reads finish first
                const read = this.beginPromotion(l1Key, cat);
                pending.set(key, read);
                if (read.readers === 1) owned.push(key);
                else following.push(key);
            }
        }
        if (pending.size === 0) return result;

        try {
            // Dispatch and settle our own keys first. A follower of one of those
            // keys must not wait on unrelated reads from another batch.
            if (owned.length) {
                try {
                    const values = await this._redis.GetItems<T>(owned, cat, deadlines);
                    for (const key of owned) {
                        result.set(key, this.promote(key, values.get(key) ?? null, pending.get(key)!, deadlines.get(key)));
                    }
                } finally {
                    for (const key of owned) this.finishPromotion(pending.get(key)!);
                }
            }

            if (following.length) {
                await Promise.all(following.map(key => pending.get(key)!.ready));
                const independent = following.filter(key => this.needsOwnRead(pending.get(key)!));
                if (independent.length) {
                    const values = await this._redis.GetItems<T>(independent, cat, deadlines);
                    for (const key of independent) {
                        result.set(key, this.promote(key, values.get(key) ?? null, pending.get(key)!, deadlines.get(key)));
                    }
                }
            }

            // Invalidation, replacement or expiry can race any of the waits above.
            // Keep a frozen snapshot through ordinary eviction, never through a mutation.
            for (const key of unique) {
                const read = pending.get(key);
                // Freezing another owned slot can outlast an earlier lease, even
                // when the entire batch was ours and there were no other waits.
                if (read && this.needsOwnRead(read)) {
                    const deadline = deadlines.get(key);
                    if (deadline != null && Date.now() >= deadline) result.set(key, null);
                } else {
                    const snapshot = read ? read.admitted?.Value as T : result.get(key);
                    const deadline = read ? read.admitted?.ExpiresAt : deadlines.get(key);
                    result.set(key, this.currentValue<T>(read?.l1Key ?? this.buildL1Key(key, cat), serial, snapshot, deadline));
                }
            }
            return result;
        } finally {
            for (const read of pending.values()) this.endPromotion(read);
        }
    }

    /**
     * Stores a value in L1 (if eligible, deep-frozen) and writes through to L2 Redis.
     */
    public async SetItem<T>(
        key: string,
        value: T,
        category?: string,
        options?: number | ExtendedWriteOptions
    ): Promise<void> {
        const cat = category ?? 'default';
        this.setL1Entry(key, value, cat, this.writeDeadline(cat, options), 'write');
        await this._redis.SetItem(key, value, cat, options);
    }

    /**
     * Removes an item from L1 and L2 Redis.
     */
    public async Remove(key: string, category?: string): Promise<void> {
        const cat = category ?? 'default';
        const l1Key = this.buildL1Key(key, cat);
        this.deleteL1Entry(l1Key);
        await this._redis.Remove(key, cat);
    }

    /**
     * Clears all items in a category from L1 and L2 Redis.
     */
    public async ClearCategory(category: string): Promise<void> {
        return this.clearSharedCategory(category, cat => this._redis.ClearCategory(cat));
    }

    /**
     * Clears all items in a category from L1 and L2 Redis, returning detailed status.
     */
    public async ClearCategoryChecked(category: string): Promise<{ Ok: boolean; Error?: string }> {
        return this.clearSharedCategory(category, cat => this._redis.ClearCategoryChecked(cat));
    }

    private async clearSharedCategory<T>(category: string, clear: (cat: string) => Promise<T>): Promise<T> {
        const cat = category || 'default';
        this.clearCategoryInL1(cat);
        try {
            return await clear(cat);
        } finally {
            // GET can observe a slot between SCAN and DEL. Redis filters our own
            // invalidation event, so retire both resident and pending snapshots here.
            // Even a partial clear can delete a racing write. Redis decides which survived.
            this.clearCategoryInL1(cat);
        }
    }

    /**
     * Applies a differential row update to L1 RAM and delegates to L2 Redis.
     */
    public async ApplyRunViewRowDelta<T = unknown>(
        fingerprint: string,
        deltaPayloadJson: string,
        updatedSlotValue: T,
        options?: ExtendedWriteOptions
    ): Promise<boolean> {
        // Immediately store deep-frozen updated value into L1
        this.setL1Entry(fingerprint, updatedSlotValue, 'RunViewCache', this.writeDeadline('RunViewCache', options), 'write');

        // Delegate to L2 Redis
        const applied = await this._redis.ApplyRunViewRowDelta(
            fingerprint,
            deltaPayloadJson,
            updatedSlotValue,
            options
        );

        if (!applied) {
            // A cold or incompatible slot gives no proof that a peer can patch
            // its old copy. Preserve the storage options and invalidate it in full.
            const fullWrite = options && { ...options };
            if (fullWrite) {
                delete fullWrite.pubSubAction;
                delete fullWrite.pubSubData;
            }
            await this._redis.SetItem(fingerprint, updatedSlotValue, 'RunViewCache', fullWrite);
        }
        return true;
    }

    /**
     * Checks if a key exists in L1 or L2 Redis.
     */
    public async Exists(key: string, category?: string): Promise<boolean> {
        const cat = category ?? 'default';
        if (this.HasL1Key(key, cat)) {
            return true;
        }
        return this._redis.Exists(key, cat);
    }

    /**
     * Checks if a live, unexpired key exists in L1 RAM.
     */
    public HasL1Key(key: string, category?: string): boolean {
        const cat = category ?? 'default';
        const l1Key = this.buildL1Key(key, cat);
        const entry = this._l1Map.get(l1Key);
        if (!entry) return false;
        if (entry.ExpiresAt !== null && Date.now() >= entry.ExpiresAt) {
            this.deleteL1Entry(l1Key);
            return false;
        }
        return true;
    }

    /**
     * Drops all entries currently in L1 RAM.
     */
    public ClearL1(): void {
        this._invalidationSerial++;
        for (const pending of this._pendingPromotions.values()) pending.finish?.();
        this._pendingPromotions.clear();
        this._l1Map.clear();
        this._currentL1Bytes = 0;
    }

    /**
     * Cleans up all event listeners and frees L1 memory.
     */
    public Dispose(): void {
        for (const unsub of this._unsubs) {
            unsub();
        }
        this._unsubs.length = 0;
        this.ClearL1();
    }

    // ========================================================================
    // Delegated ILocalStorageProvider Distributed Primitives
    // ========================================================================

    public async GetCategoryKeys(category: string): Promise<string[]> {
        return this._redis.GetCategoryKeys(category);
    }

    public async GetIndexGroupKeys(category: string, group: string): Promise<string[]> {
        return this._redis.GetIndexGroupKeys(category, group);
    }

    public async WithKeyLock<T>(key: string, category: string, work: () => Promise<T>): Promise<T> {
        return this._redis.WithKeyLock(key, category, work);
    }

    public async TryAcquireLease(name: string, ttlMs: number): Promise<boolean> {
        return this._redis.TryAcquireLease(name, ttlMs);
    }

    public async ReleaseLease(name: string): Promise<void> {
        return this._redis.ReleaseLease(name);
    }

    public async GetTTL(key: string, category?: string): Promise<number | null> {
        return this._redis.GetTTL(key, category);
    }

    public async Ping(): Promise<boolean> {
        return this._redis.Ping();
    }

    public async Disconnect(): Promise<void> {
        this.Dispose();
        await this._redis.Disconnect();
    }

    public OnCacheChanged(callback: (event: CacheChangedEvent) => void): () => void {
        return this._redis.OnCacheChanged(callback);
    }

    public OnReconciliationRequired(callback: () => void): () => void {
        return this._redis.OnReconciliationRequired(callback);
    }

    // ========================================================================
    // Delegated message channel (no L1 involvement)
    // ========================================================================

    /**
     * Whether the wrapped Redis provider was created with `enablePubSub`, so the channel methods
     * below carry messages between processes. Fixed at the Redis provider's construction.
     */
    public get IsPubSubEnabled(): boolean {
        return this._redis.IsPubSubEnabled;
    }

    /**
     * Forwards to {@link RedisLocalStorageProvider.PublishMessageAndWait} unchanged: the result is
     * the Redis receiver count (`0` while Redis is unreachable), and a rejection is passed through.
     */
    public async PublishMessageAndWait(channel: string, payload: string): Promise<number> {
        return this._redis.PublishMessageAndWait(channel, payload);
    }

    /**
     * Forwards to {@link RedisLocalStorageProvider.SubscribeToChannel} unchanged, including its
     * rejection while Redis is unreachable. The returned function removes the Redis handler.
     */
    public async SubscribeToChannel(channel: string, handler: ChannelMessageHandler): Promise<() => void> {
        return this._redis.SubscribeToChannel(channel, handler);
    }

    // ========================================================================
    // Internal L1 Management & Peer Sync
    // ========================================================================

    private buildL1Key(key: string, category: string): string {
        return `${category}::${key}`;
    }

    private readL1Entry(l1Key: string): L1Entry | undefined {
        const entry = this._l1Map.get(l1Key);
        if (!entry) return undefined;
        if (entry.ExpiresAt !== null && Date.now() >= entry.ExpiresAt) {
            this.deleteL1Entry(l1Key);
            return undefined;
        }
        // Refresh LRU order.
        this._l1Map.delete(l1Key);
        this._l1Map.set(l1Key, entry);
        return entry;
    }

    // A pub/sub event can run while GET or MGET is awaiting a snapshot taken before
    // that event. Removing the pending object invalidates every outstanding read of
    // that generation, even when the slot has never been resident in L1.
    private beginPromotion(l1Key: string, category: string): PendingPromotion {
        let pending = this._pendingPromotions.get(l1Key);
        if (!pending) {
            pending = { l1Key, category, readers: 0, needsOwnRead: false };
            this._pendingPromotions.set(l1Key, pending);
        } else if (!pending.ready && !pending.needsOwnRead) {
            // A solo miss pays no cost for a second promise.
            const shared = pending;
            shared.ready = new Promise<void>(resolve => { shared.finish = resolve; });
        }
        pending.readers++;
        return pending;
    }

    private finishPromotion(pending: PendingPromotion): void {
        if (this._pendingPromotions.get(pending.l1Key) !== pending) return;
        // A miss must be retryable even when the owner is still waiting for other
        // keys in a batch. Only a private fallback still needs the generation fence.
        if (!pending.needsOwnRead) this._pendingPromotions.delete(pending.l1Key);
        pending.finish?.();
        pending.finish = undefined;
    }

    private endPromotion(pending: PendingPromotion): void {
        if (--pending.readers === 0 && this._pendingPromotions.get(pending.l1Key) === pending) {
            this._pendingPromotions.delete(pending.l1Key);
        }
    }

    private invalidatePromotion(l1Key: string, mutation = true): void {
        if (mutation) this._invalidationSerial++;
        const pending = this._pendingPromotions.get(l1Key);
        if (pending) {
            this._pendingPromotions.delete(l1Key);
            pending.finish?.();
        }
    }

    private currentValue<T>(l1Key: string, serial?: number, snapshot?: T | null, expiresAt?: number | null): T | null {
        const entry = this.readL1Entry(l1Key);
        if (entry) return entry.Value as T;
        if (serial !== this._invalidationSerial || expiresAt === undefined) return null;
        if (expiresAt !== null && Date.now() >= expiresAt) return null;
        return snapshot ?? null;
    }

    private needsOwnRead(pending: PendingPromotion): boolean {
        return pending.needsOwnRead && this._pendingPromotions.get(pending.l1Key) === pending;
    }

    private writeDeadline(category: string, options?: number | ExtendedWriteOptions): number | null {
        const seconds = this._redis.ResolveWriteTTLSeconds?.(category, options)
            ?? (typeof options === 'number' ? options : options?.TTLSeconds ?? 0);
        return seconds > 0 ? Date.now() + seconds * 1000 : null;
    }

    private promote<T>(key: string, value: T | null, pending: PendingPromotion, expiresAt: number | null | undefined): T | null {
        if (this._pendingPromotions.get(pending.l1Key) !== pending) {
            return this.currentValue<T>(pending.l1Key);
        }
        if (value === null) return null;
        if (expiresAt !== undefined) {
            if (expiresAt !== null && Date.now() >= expiresAt) return null;
            pending.admitted = this.setL1Entry(key, value, pending.category, expiresAt);
        }
        // Oversized entries and reads without an atomic lifetime never entered
        // L1. Other callers must fetch their own copy, guarded by this generation.
        pending.needsOwnRead = this._pendingPromotions.get(pending.l1Key) === pending;
        return expiresAt != null && Date.now() >= expiresAt ? null : value;
    }

    private setL1Entry(
        key: string,
        value: unknown,
        category: string,
        expiresAt: number | null,
        source: 'write' | 'promotion' = 'promotion'
    ): L1Entry | undefined {
        if (!this._categoriesInL1.has(category)) {
            return;
        }

        const l1Key = this.buildL1Key(key, category);
        // Provider-owned scaffolding stays mutable and private to its caller.
        if (value && typeof value === 'object' && 'providerInternalScaffolding' in value &&
            value.providerInternalScaffolding === true) {
            if (source === 'write') this.deleteL1Entry(l1Key);
            return;
        }
        const frozen = LocalCacheManager.FreezeSharedCachePayload(value);
        const sizeBytes = category === 'DatasetCache' ? estimateDatasetBytes(frozen) : estimateSizeBytes(frozen);

        // Freezing and sizing large values may consume the last part of a lease.
        // Never displace a live entry with an already expired promotion.
        if (source === 'promotion' && expiresAt !== null && Date.now() >= expiresAt) return;
        if (sizeBytes > this._maxL1Bytes) {
            // An oversized write still supersedes the prior value. An oversized read
            // leaves L1 empty and must not turn other concurrent reads into misses.
            if (source === 'write') this.deleteL1Entry(l1Key);
            return;
        }

        // Admitting a read can evict another entry without invalidating its contents.
        this.invalidatePromotion(l1Key, source === 'write');
        const existing = this._l1Map.get(l1Key);
        if (existing) {
            this._currentL1Bytes -= existing.SizeBytes;
            this._l1Map.delete(l1Key);
        }

        this._currentL1Bytes += sizeBytes;
        const admitted: L1Entry = {
            Value: frozen,
            SizeBytes: sizeBytes,
            ExpiresAt: expiresAt,
            Category: category,
            Key: key,
        };
        this._l1Map.set(l1Key, admitted);
        this.evictIfNeeded();
        return admitted;
    }

    private deleteL1Entry(l1Key: string): void {
        this.invalidatePromotion(l1Key);
        const entry = this._l1Map.get(l1Key);
        if (entry) {
            this._l1Map.delete(l1Key);
            this._currentL1Bytes -= entry.SizeBytes;
            if (this._currentL1Bytes < 0) {
                this._currentL1Bytes = 0;
            }
        }
    }

    private clearCategoryInL1(category: string): void {
        this._invalidationSerial++;
        for (const [l1Key, pending] of this._pendingPromotions) {
            if (pending.category === category) this.invalidatePromotion(l1Key);
        }
        for (const [l1Key, entry] of Array.from(this._l1Map.entries())) {
            if (entry.Category === category) {
                this.deleteL1Entry(l1Key);
            }
        }
    }

    private evictIfNeeded(): void {
        if (this._currentL1Bytes <= this._maxL1Bytes) {
            return;
        }
        for (const [k, entry] of this._l1Map.entries()) {
            this._l1Map.delete(k);
            this._currentL1Bytes -= entry.SizeBytes;
            if (this._currentL1Bytes <= this._maxL1Bytes) {
                break;
            }
        }
        if (this._currentL1Bytes < 0) {
            this._currentL1Bytes = 0;
        }
    }

    private handleRedisCacheChanged(event: CacheChangedEvent): void {
        if (event.Action === 'category_cleared') {
            this.clearCategoryInL1(event.Category);
            return;
        }

        if (event.Action === 'removed' || event.Action === 'set') {
            const l1Key = this.buildL1Key(event.CacheKey, event.Category);
            this.deleteL1Entry(l1Key);
            return;
        }

        if (event.Action === 'row_delta' && event.Category === 'RunViewCache' && event.Data) {
            this.applyRowDeltaToL1(event.CacheKey, event.Data);
            return;
        }
    }

    private applyRowDeltaToL1(cacheKey: string, deltaJson: string): void {
        const l1Key = this.buildL1Key(cacheKey, 'RunViewCache');
        this.invalidatePromotion(l1Key);
        const entry = this._l1Map.get(l1Key);
        if (!entry) {
            return;
        }

        try {
            const delta = JSON.parse(deltaJson) as CacheRowDeltaPayload;
            const currentData = entry.Value as CachedRunViewData;

            if (typeof currentData !== 'object' || currentData === null || !Array.isArray(currentData.results)) {
                this.deleteL1Entry(l1Key);
                return;
            }

            // Schema hash verification: if both provide a schemaHash and they differ, evict
            if (delta.schemaHash && currentData.schemaHash && delta.schemaHash !== currentData.schemaHash) {
                this.deleteL1Entry(l1Key);
                return;
            }

            const pkFields = delta.primaryKeyFields;
            if (!Array.isArray(pkFields) || pkFields.length === 0) {
                this.deleteL1Entry(l1Key);
                return;
            }

            const nextResults = mergePeerDelta(currentData.results as DeltaRow[], delta);
            if (!nextResults || nextResults.length !== delta.rowCount) {
                // Drift detected; evict slot so next read re-hydrates from Redis L2
                this.deleteL1Entry(l1Key);
                return;
            }

            // A new array needs its own proof. The Core walk skips previously verified rows.
            const updatedData: Record<string, unknown> = {
                ...currentData,
                results: nextResults,
                maxUpdatedAt: delta.maxUpdatedAt,
                totalRowCount: delta.totalRowCount,
            };
            if (delta.schemaHash !== undefined) {
                updatedData.schemaHash = delta.schemaHash;
            }
            const frozenUpdated = LocalCacheManager.FreezeSharedCachePayload(updatedData);

            // Update in-place in L1
            const oldSize = entry.SizeBytes;
            const newSize = estimateSizeBytes(frozenUpdated);
            entry.Value = frozenUpdated;
            entry.SizeBytes = newSize;
            this._currentL1Bytes = this._currentL1Bytes - oldSize + newSize;
            this.evictIfNeeded();
        } catch (err) {
            LogError(`Failed to apply row delta to L1 for key "${cacheKey}": ${(err as Error).message}`);
            this.deleteL1Entry(l1Key);
        }
    }
}
