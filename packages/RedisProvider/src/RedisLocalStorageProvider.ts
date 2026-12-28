/**
 * @fileoverview Redis-backed implementation of {@link ILocalStorageProvider}.
 *
 * This module provides a drop-in replacement for `InMemoryLocalStorageProvider`
 * that persists data in Redis, enabling:
 *
 * - **Shared caching** across multiple MJAPI server instances (horizontal scaling)
 * - **Persistence** across process restarts
 * - **Native TTL** via Redis `EXPIRE` — expired keys are automatically reclaimed
 *
 * Compatible with any Redis-protocol service: self-hosted Redis, Azure Managed Redis,
 * AWS ElastiCache, Redis Cloud, Upstash, etc.
 *
 * @module @memberjunction/redis-provider
 */

import Redis from 'ioredis';
import type { ChainableCommander, RedisOptions } from 'ioredis';
import { EventEmitter } from 'events';
import { createHash, randomUUID } from 'crypto';
import { ILocalStorageProvider, LogStatus, LogError } from '@memberjunction/core';
import type { CacheChangedEvent, CacheRowDeltaPayload, CachedRunViewData, LocalStorageWriteOptions } from '@memberjunction/core';
import { MJGlobal, NormalizeUUID } from '@memberjunction/global';

/**
 * Configuration options for the Redis local storage provider.
 *
 * Accepts either a Redis connection URL string or an `ioredis` options object,
 * plus optional MemberJunction-specific settings.
 *
 * @example
 * ```typescript
 * // Simple URL connection (works with Azure, AWS, self-hosted)
 * const config: RedisProviderConfig = {
 *     url: 'rediss://default:password@my-redis.example.com:6380'
 * };
 *
 * // Full options object with MJ settings
 * const config: RedisProviderConfig = {
 *     options: {
 *         host: 'localhost',
 *         port: 6379,
 *         password: 'secret',
 *         tls: {},
 *         db: 0,
 *     },
 *     keyPrefix: 'myapp',
 *     defaultTTLSeconds: 600,
 * };
 * ```
 */
export interface RedisProviderConfig {
    /**
     * Redis connection URL (e.g., `redis://localhost:6379`, `rediss://user:pass@host:6380`).
     * When `options` is also given, its values are applied on top of what the URL sets.
     * The `rediss://` scheme enables TLS, which is required for most cloud-hosted Redis services.
     */
    url?: string;

    /**
     * Full `ioredis` options object for fine-grained connection control. Applied after the
     * provider's defaults, with or without a `url`, so any ioredis option can be set.
     *
     * @see https://github.com/redis/ioredis?tab=readme-ov-file#connect-to-redis
     */
    options?: RedisOptions;

    /**
     * Optional prefix prepended to all Redis keys. Useful for isolating
     * MemberJunction data in a shared Redis instance.
     *
     * Keys are stored as `{keyPrefix}:{category}:{key}`.
     *
     * @default 'mj'
     */
    keyPrefix?: string;

    /**
     * Default time-to-live in seconds applied to every `SetItem` call
     * unless the call passes its own TTL.
     *
     * Event-driven invalidation stays the primary freshness mechanism; the TTL bounds how long
     * an entry written by a process that never publishes (a direct SQL change, another
     * application) can be served, and gives a `volatile-*` eviction policy something to evict —
     * Redis never evicts a key without an expiry under those policies.
     *
     * Set to `0` to store keys without expiration (persistent).
     *
     * @default 3600 (one hour)
     */
    defaultTTLSeconds?: number;

    /**
     * Expiry per category, overriding {@link defaultTTLSeconds} (0 = no expiry). **Merged over**
     * the built-in `{ default: 0 }` rather than replacing it, so setting one category never
     * changes another; name `default` here to override even that.
     *
     * The `default` category holds **proxy keys**: entries that vouch for other entries. The
     * metadata snapshot's timestamps key is written after the payload it describes, and a dataset's
     * `_date` key after its blob — so under one blanket TTL the proxy outlives what it vouches for,
     * and a reader finds a freshness claim with nothing behind it. A server booting into that
     * window adopted the timestamps and served empty metadata as current; the dataset check threw.
     */
    categoryTTLSeconds?: Readonly<Record<string, number>>;

    /**
     * Caps reconnection attempts. Past the cap ioredis stops reconnecting for the life of the
     * client, leaving the process cache-blind until it restarts.
     *
     * Omit it on a long-running process. Set it only for a short-lived script that should fail
     * rather than wait out an outage.
     *
     * @default undefined — retry indefinitely, with each wait capped by {@link maxRetryDelayMs}
     */
    maxRetries?: number;

    /**
     * Ceiling on the wait between reconnection attempts, in milliseconds. The backoff doubles from
     * 200ms up to this value and then holds there, so a long outage costs one attempt per ceiling.
     *
     * @default 30000
     */
    maxRetryDelayMs?: number;

    /**
     * Longest a cache read waits for Redis, in milliseconds. A read that takes longer is answered
     * as a cache miss, so the caller reads the database instead of waiting.
     *
     * Applies to `GetItem`, `GetItems`, `GetIndexGroupKeys` and `GetCategoryKeys`. Writes,
     * removals and invalidations have no timeout. `GetIndexGroupKeys` runs on the save path, so
     * when it times out the slots it returns are removed once Redis answers: a stall delays the
     * invalidation rather than dropping it. A command that fails outright still answers "none"
     * and leaves peer slots to the TTL. A Redis
     * that is connected but saturated otherwise leaves every cached read waiting with no bound;
     * a lost connection is already answered as a miss without this setting.
     *
     * Set to `0` to wait without a limit.
     *
     * @default 2000
     */
    readTimeoutMs?: number;

    /**
     * Whether to log connection events (connect, disconnect, error) via
     * MemberJunction's `LogStatus` / `LogError` functions.
     *
     * @default true
     */
    enableLogging?: boolean;

    /**
     * Whether to enable Redis pub/sub for cross-server cache invalidation.
     * When enabled, the provider will:
     * - **Publish** a {@link CacheChangedEvent} on every `SetItem`, `Remove`, and `ClearCategory` call
     * - **Subscribe** (via a dedicated second Redis connection) for events from other servers
     * - **Emit** local events so consumers (like `LocalCacheManager`) can dispatch to registered callbacks
     *
     * Pub/sub is **not** started automatically — call {@link RedisLocalStorageProvider.StartListening}
     * after construction to begin subscribing.
     *
     * @default false
     */
    enablePubSub?: boolean;

    /**
     * What a `set` or `removed` publishes, per category (the category `default` covers writes
     * without one). `category_cleared` is always published in full.
     *
     * - `'full'` — the event carries the stored value in `Data`, so a subscriber can apply it
     *   without reading Redis. Right for categories whose values subscribers adopt (the RunView
     *   cache: engines apply the rows).
     * - `'notice'` — the event names the key but carries no value. Right for large values that
     *   subscribers only need to know changed (the metadata snapshot: a server that hears about it
     *   re-checks its metadata against the database).
     * - `'none'` — nothing is published.
     *
     * Categories not listed use {@link defaultPublishMode}.
     */
    publishModes?: Readonly<Record<string, CachePublishMode>>;

    /**
     * Publish mode for categories not named in {@link publishModes}.
     * @default 'full' (every change carries its value — the behaviour before modes existed)
     */
    defaultPublishMode?: CachePublishMode;

    /**
     * When true, stores RunViewCache entries as per-row Redis HASH structures rather than monolithic strings.
     * This enables differential row updates and low network overhead.
     * @default false
     */
    useHashForRunViewSlots?: boolean;

    /**
     * Maximum distinct dirty keys tracked while Redis is unreachable before escalating
     * that category to a full category clear on reconnect.
     * @default 1000
     */
    maxPendingInvalidationKeys?: number;

    /**
     * Maximum distinct dirty index groups tracked while Redis is unreachable before escalating
     * that category to a full category clear on reconnect.
     * @default 256
     */
    maxPendingInvalidationGroups?: number;

    /**
     * Maximum distinct dirty categories tracked while Redis is unreachable before escalating
     * to a full cache-namespace clear on reconnect.
     * @default 64
     */
    maxPendingInvalidationCategories?: number;
}

/**
 * Extended write options supporting primary key fields metadata.
 */
export type ExtendedWriteOptions = LocalStorageWriteOptions & { PrimaryKeyFields?: string[] };

/** How much a cache write publishes. See {@link RedisProviderConfig.publishModes}. */
export type CachePublishMode = 'full' | 'notice' | 'none';

/**
 * Receives a message published on a named channel. May be async; a thrown error or rejected
 * promise is logged and does not stop the other handlers on the channel.
 */
export type ChannelMessageHandler = (message: string) => void | Promise<void>;

/**
 * Default category used when none is specified in storage operations.
 * @internal
 */
const DEFAULT_CATEGORY = 'default';

/**
 * The categories a reconnect-flush clears.
 *
 * Mirrors `CacheCategory` from `@memberjunction/core` as literals rather than importing it, so the
 * provider takes no value dependency on that module and a category added there cannot change
 * recovery behaviour here without an edit to this list.
 */
const RECONCILED_CATEGORIES: readonly string[] = ['RunViewCache', 'RunQueryCache', 'DatasetCache', 'Metadata', 'default'];

/**
 * Categories whose expiry differs from the default. The `default` category never expires on its
 * own: it holds keys that vouch for other keys, and a proxy that outlives its subject is worse
 * than one that never expires. See {@link RedisProviderConfig.categoryTTLSeconds}.
 * @internal
 */
const DEFAULT_CATEGORY_TTL_SECONDS: Readonly<Record<string, number>> = { default: 0 };

/** Expiry applied when the configuration does not set `defaultTTLSeconds`. @internal */
const DEFAULT_TTL_SECONDS = 3600;

/** Read timeout applied when the configuration does not set `readTimeoutMs`. @internal */
const DEFAULT_READ_TIMEOUT_MS = 2000;

/** Max dirty keys tracked per category during a Redis outage before escalating to a category clear. @internal */
const DEFAULT_MAX_PENDING_INVALIDATION_KEYS = 1000;
/** Max dirty index groups tracked during a Redis outage before escalating to a category clear. @internal */
const DEFAULT_MAX_PENDING_INVALIDATION_GROUPS = 256;
/** Max dirty categories tracked during a Redis outage before escalating to a namespace-wide flush. @internal */
const DEFAULT_MAX_PENDING_INVALIDATION_CATEGORIES = 64;

/** Initial backoff delay when a pending invalidation replay fails while connected. @internal */
const REPLAY_RETRY_INITIAL_MS = 1000;
/** Maximum backoff ceiling for repeated replay retries while Redis rejects writes. @internal */
const REPLAY_RETRY_MAX_MS = 30000;

/** Snapshot of offline mutations drained for a single reconnect replay pass. @internal */
interface PendingInvalidationBatch {
    fullFlush: boolean;
    categories: string[];
    groups: Array<{ category: string; group: string }>;
    keys: Array<{ category: string; key: string }>;
}

/** Peer broadcast plan produced after applying a pending batch to Redis. @internal */
interface ReplayedBroadcastPlan {
    clearedCategories: Set<string>;
    removedKeys: Array<{ category: string; key: string }>;
}

/** At most one read-timeout log line per this window; the rest are counted into the next line. @internal */
const READ_TIMEOUT_LOG_WINDOW_MS = 10000;

/**
 * A cache read that did not finish within {@link RedisProviderConfig.readTimeoutMs}.
 * Caught inside the provider and answered as a miss; never thrown to callers.
 * @internal
 */
class RedisReadTimeoutError extends Error {
    constructor(operation: string, timeoutMs: number) {
        super(`Redis ${operation} did not finish within ${timeoutMs} ms`);
        this.name = 'RedisReadTimeoutError';
    }
}

/** Keys requested per `SCAN` step. @internal */
const SCAN_BATCH = 500;

/**
 * Prunes one index group and returns its live members, atomically.
 *
 * Every step — reading the set, testing each member, removing the dead ones, dropping a set that
 * ends up empty — has to happen without another process's `SADD` landing in between. Done as
 * separate round trips (SMEMBERS, a pipeline of EXISTS, then SREM/DEL), a peer adding a key after
 * the read was removed by a DEL that had never seen it, and that slot lost its invalidation hook
 * permanently: no later save could find it through the index, so every server served it stale until
 * it expired.
 *
 * KEYS[1] = the group set, ARGV[1] = the `{prefix}:{category}:` prefix of a member's own key.
 * @internal
 */
const PRUNE_GROUP_SCRIPT = `
local members = redis.call('SMEMBERS', KEYS[1])
if #members == 0 then
  return {}
end
local alive = {}
local dead = {}
for i = 1, #members do
  if redis.call('EXISTS', ARGV[1] .. members[i]) == 1 then
    alive[#alive + 1] = members[i]
  else
    dead[#dead + 1] = members[i]
  end
end
if #dead > 0 then
  if #alive == 0 then
    -- Deleting beats emptying: a set made persistent by a member without expiry stays persistent
    -- once that member goes, and a volatile-* maxmemory policy can never evict it.
    redis.call('DEL', KEYS[1])
  else
    redis.call('SREM', KEYS[1], unpack(dead))
  end
end
return alive
`;

/**
 * Adds a key to an index-group set and keeps the set alive at least as long as its longest-lived
 * member, atomically.
 *
 * KEYS[1] = the group set, ARGV[1] = the member key, ARGV[2] = the member's TTL in seconds (0 = none).
 *
 * - A member stored without expiry makes the set persistent.
 * - A member with a TTL extends the set's expiry when the set would otherwise expire first.
 * - A set that is persistent and already holds other members keeps no expiry: every TTL write
 *   gives the set an expiry, so a persistent set with more than one member holds a persistent
 *   member.
 *
 * Only `SADD`/`TTL`/`SCARD`/`EXPIRE`/`PERSIST` — no Redis 7-only flags, so it runs on the 6.x
 * tiers that hosted Redis services still offer.
 * @internal
 */
const ADD_TO_GROUP_SCRIPT = `
redis.call('SADD', KEYS[1], ARGV[1])
local ttl = tonumber(ARGV[2])
if ttl <= 0 then
  redis.call('PERSIST', KEYS[1])
  return 0
end
local current = redis.call('TTL', KEYS[1])
if current == -1 and redis.call('SCARD', KEYS[1]) > 1 then
  return 0
end
if current < ttl then
  redis.call('EXPIRE', KEYS[1], ttl)
end
return 1
`;

/** Deletes a lock key only if it still holds the caller's token. @internal */
const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** How long a key lock lives if its holder dies, and how long a caller waits for one. @internal */
const KEY_LOCK_TTL_MS = 10000;
const KEY_LOCK_WAIT_MS = 5000;
const KEY_LOCK_RETRY_MS = 20;
/** How often a held lock is extended while its work runs. Must be well under the TTL. @internal */
const KEY_LOCK_RENEW_MS = 3000;
/**
 * The longest a lock is renewed for. Renewal keeps a slow read-modify-write safe; without a cap it
 * also keeps a HUNG one holding the key forever, which is worse than the expiry it replaced — no
 * other process could ever take that slot again. Past this, renewal stops and the lock expires on
 * its own TTL, as it did before renewal existed.
 * @internal
 */
const KEY_LOCK_MAX_HOLD_MS = 60000;

/** Extends a lock's expiry only if the caller still holds it. @internal */
const RENEW_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

/**
 * Thrown by {@link RedisLocalStorageProvider.WithKeyLock} when the lock could not be taken in
 * time — distinct from anything `work` itself throws, so a caller can tell "another process is
 * holding this slot" (fall back to invalidating it) from "my own read-modify-write is broken"
 * (a bug, which must not be silently downgraded to an invalidation).
 */
export class KeyLockTimeoutError extends Error {
    /**
     * @param LockKey The lock that could not be taken.
     * @param waitedMs How long the attempt waited.
     * @param reason Why, when it was not contention — e.g. Redis being unreachable. Defaults to the
     *   contention message. The class (and so its `name`) is kept either way, because the caller's
     *   correct response is the same: do not write, invalidate instead.
     */
    public constructor(public readonly LockKey: string, waitedMs: number, reason?: string) {
        super(reason ?? `timed out after ${waitedMs} ms waiting for another process's lock`);
        this.name = 'KeyLockTimeoutError';
    }
}

/**
 * Thrown when a held lock expired before its work finished — the work may have raced another
 * writer, so its result must not be trusted.
 */
export class KeyLockLostError extends Error {
    public constructor(public readonly LockKey: string) {
        super(`the lock expired before the work completed; another process may have written the same key`);
        this.name = 'KeyLockLostError';
    }
}

/**
 * Ensures a cluster-wide epoch UUID exists, returning the stored or newly created UUID.
 * @internal
 */
const ENSURE_CLUSTER_EPOCH_SCRIPT = `
local v = redis.call('GET', KEYS[1])
if not v then
  redis.call('SET', KEYS[1], ARGV[1])
  return ARGV[1]
end
return v
`;

/**
 * Atomically increments sequence key and appends an entry to a Redis stream with sequence ID.
 * @internal
 */
const APPEND_SEQUENCED_STREAM_SCRIPT = `
local seq = redis.call('INCR', KEYS[1])
redis.call('XADD', KEYS[2], 'MAXLEN', '~', ARGV[1], tostring(seq) .. '-0', 'seq', tostring(seq), 'payload', ARGV[2])
return seq
`;

/**
 * Read one value and its remaining lifetime from the same Redis snapshot. A separate
 * PTTL could observe a replacement's longer lifetime and keep the older rows alive.
 * @internal
 */
const READ_SLOT_SCRIPT = `
local t = redis.call('TYPE', KEYS[1])
local typeStr = type(t) == 'table' and t.ok or t
if typeStr == 'string' then
  local val = redis.call('GET', KEYS[1])
  return { 's', val, redis.call('PTTL', KEYS[1]) }
elseif typeStr == 'hash' then
  local val = redis.call('HGETALL', KEYS[1])
  return { 'h', val, redis.call('PTTL', KEYS[1]) }
else
  return nil
end
`;

// Redis names cached scripts by the SHA-1 of their exact source.
const READ_SLOT_SHA = createHash('sha1').update(READ_SLOT_SCRIPT).digest('hex');
interface DecodedSlot<T> {
    Value: T | null;
    Deadline?: number | null;
}

type SlotReply = Awaited<ReturnType<Redis['eval']>>;
/** Local clock deadline in milliseconds. Null means persistent. An absent key must not enter L1. */
type SlotDeadlines = Map<string, number | null>;

/**
 * Atomically applies row delta (upserts and deletes) to a RunView HASH cache slot.
 * @internal
 */
const APPLY_RUNVIEW_ROW_DELTA_SCRIPT = `
local fullKey = KEYS[1]
local slotType = redis.call('TYPE', fullKey)
if (type(slotType) == 'table' and slotType.ok or slotType) ~= 'hash' then return 0 end
local metaRaw = redis.call('HGET', fullKey, '__meta__')
if not metaRaw then
  return 0
end
local meta = cjson.decode(metaRaw)
local p = cjson.decode(ARGV[1])
local ttl = tonumber(ARGV[2])

if p.metaUpdates then
  if p.metaUpdates.maxUpdatedAt then meta.maxUpdatedAt = p.metaUpdates.maxUpdatedAt end
  if p.metaUpdates.lastVerifiedAt then meta.lastVerifiedAt = p.metaUpdates.lastVerifiedAt end
  if p.metaUpdates.totalRowCount then meta.totalRowCount = p.metaUpdates.totalRowCount end
  if p.metaUpdates.schemaHash then meta.schemaHash = p.metaUpdates.schemaHash end
end

-- Plan the final order before mutating the hash. A normalized key can
-- represent two distinct text keys, in which case a full snapshot is needed.
if type(meta.rowOrder) ~= 'table' then return 0 end
local removed = {}
if #p.delKeys > 0 then
  for _, k in ipairs(p.delKeys) do removed[k] = true end
  local newOrder = {}
  for _, k in ipairs(meta.rowOrder) do
    if not removed[k] then newOrder[#newOrder + 1] = k end
  end
  meta.rowOrder = newOrder
end

local added = {}
for _, item in ipairs(p.upserts) do
  local k = item.k
  if not added[k] and (removed[k] or redis.call('HEXISTS', fullKey, k) == 0) then
    meta.rowOrder[#meta.rowOrder + 1] = k
    added[k] = true
  end
end
if #meta.rowOrder ~= p.rowCount then return 0 end

-- Compare durations on Redis's clock. A peer can keep its earlier local
-- deadline only if this mutation does not shorten the authoritative one.
local previous = redis.call('PTTL', fullKey)
if ttl == 0 and previous >= 0 then redis.call('PERSIST', fullKey) end

for _, k in ipairs(p.delKeys) do redis.call('HDEL', fullKey, k) end
for _, item in ipairs(p.upserts) do redis.call('HSET', fullKey, item.k, item.v) end

redis.call('HSET', fullKey, '__meta__', cjson.encode(meta))

if ttl > 0 then
  redis.call('EXPIRE', fullKey, ttl)
  if previous == -1 or previous > ttl * 1000 then return 2 end
end

return 1
`;

/**
 * Escapes the glob metacharacters Redis `MATCH` understands, so a literal prefix or category can
 * be embedded in a pattern.
 * @internal
 */
function escapeGlob(literal: string): string {
    return literal.replace(/[*?[\]\\]/g, ch => `\\${ch}`);
}

/**
 * Redis-backed implementation of the MemberJunction {@link ILocalStorageProvider} interface.
 *
 * Provides persistent, shared caching for server-side environments using Redis.
 * This is a drop-in replacement for `InMemoryLocalStorageProvider` — all consumers
 * (like `LocalCacheManager`, `ProviderBase` metadata caching, etc.) work without
 * any code changes.
 *
 * ### Key Structure
 *
 * All keys follow the pattern: `{prefix}:{category}:{key}`
 *
 * - **prefix** — configurable, defaults to `"mj"` to isolate MJ data in shared Redis instances
 * - **category** — maps to the MJ cache category (`RunViewCache`, `Metadata`, `DatasetCache`, etc.)
 * - **key** — the original key from the caller
 *
 * Keys written with an `IndexGroup` are also recorded in a Redis Set at
 * `{prefix}:__group__:{category}:{group}` (the RunView cache uses the entity name), which
 * `GetIndexGroupKeys()` reads and prunes. `ClearCategory()` and `GetCategoryKeys()` walk the
 * keyspace with `SCAN`; no category-wide set is kept, because expiry never removes set members
 * and such a set grows without bound once keys carry a TTL.
 *
 * ### TTL Support
 *
 * Redis has native key expiration. The provider supports TTL at two levels:
 * 1. **`defaultTTLSeconds`** in config — applied to all `SetItem` calls
 * 2. **`ttlSeconds` parameter** on `SetItem` — overrides the default per-call
 *
 * ### Error Handling
 *
 * Redis operations are wrapped in try/catch blocks. Connection errors are logged
 * via `LogError()` but do not throw — the provider gracefully returns `null` for
 * reads and silently skips writes. This prevents a Redis outage from crashing the
 * application. The `ioredis` client handles automatic reconnection.
 *
 * @example
 * ```typescript
 * import { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
 *
 * const provider = new RedisLocalStorageProvider({
 *     url: 'redis://localhost:6379',
 *     defaultTTLSeconds: 300  // 5-minute default TTL
 * });
 *
 * await provider.SetItem('user:123', JSON.stringify(userData), 'UserCache');
 * const cached = await provider.GetItem('user:123', 'UserCache');
 * ```
 */
export class RedisLocalStorageProvider implements ILocalStorageProvider {
    /**
     * `false` — values are JSON-serialized onto the wire and parsed back on read, so a
     * Redis-backed cache never hands out a live reference to a caller's object.
     * See {@link ILocalStorageProvider.SharesReferences}.
     */
    public readonly SharesReferences = false;

    /**
     * `true` — that is the whole point of this provider: every server in the fleet reads what any
     * other wrote. See {@link ILocalStorageProvider.SupportsCrossProcessPersistence}.
     */
    public readonly SupportsCrossProcessPersistence = true;

    /**
     * `true` — every process configured with the same URL and key prefix shares this keyspace.
     * See {@link ILocalStorageProvider.SharedAcrossProcesses}.
     */
    public readonly SharedAcrossProcesses = true;

    private _client: Redis;
    private _keyPrefix: string;
    private _defaultTTLSeconds: number;
    private _leaseProbeDenied = false;
    private _categoryTTLSeconds: Readonly<Record<string, number>>;
    /** A restricted Redis deployment can still serve ordinary reads without populating L1. */
    private _slotScriptsUnavailable = false;
    private _slotDigestUnavailable = false;
    private _enableLogging: boolean;
    /** Tokens of the leases this provider holds, so it releases only its own. */
    private readonly _leaseTokens = new Map<string, string>();
    private _connected: boolean = false;

    /** Ceiling on the reconnect delay. See {@link RedisProviderConfig.maxRetryDelayMs}. */
    private _maxRetryDelayMs: number;

    /**
     * Whether this client has ever been connected. Distinguishes a startup that has not reached
     * Redis yet, where queueing a command is useful, from a connection that was lost, where
     * {@link shouldFailFast} applies.
     */
    private _hasEverConnected: boolean = false;

    /** The highest shared epoch this process has seen, from its own mutations and from events received. */
    private _lastSeenEpoch: number = 0;

    /**
     * The shared epoch up to which this process has missed nothing. It trails {@link _lastSeenEpoch}
     * when an own write lands on top of a change that never arrived. {@link reconcileAfterReconnect}
     * compares it against the value in Redis to decide whether anything was missed during a gap.
     */
    private _caughtUpEpoch: number = 0;

    /**
     * Whether peer events are arriving. `resubscribed` means they arrive again, but the gap before
     * them has not been reconciled yet.
     */
    private _peerEvents: 'live' | 'down' | 'resubscribed' = 'live';

    /** Categories whose entire Redis keyspace must be cleared on reconnect. */
    private readonly _pendingDirtyCategories = new Set<string>();

    /** Per-category index groups whose Redis members must be deleted on reconnect. */
    private readonly _pendingDirtyGroups = new Map<string, Set<string>>();

    /** Per-category individual keys to delete from Redis on reconnect. */
    private readonly _pendingDirtyKeys = new Map<string, Set<string>>();

    /** Total count of tracked keys across `_pendingDirtyKeys`. */
    private _pendingDirtyKeyCount: number = 0;

    /** Total count of tracked groups across `_pendingDirtyGroups`. */
    private _pendingDirtyGroupCount: number = 0;

    /** True when category tracking overflowed and all cache categories under the prefix must be cleared. */
    private _pendingFullFlush: boolean = false;

    /** Batch currently being replayed to Redis; kept non-null until Redis confirms deletes and publish. */
    private _activeReplayBatch: PendingInvalidationBatch | null = null;

    /** Retry timer armed when a replay attempt fails while the client remains connected. */
    private _replayRetryTimer: ReturnType<typeof setTimeout> | null = null;

    /** Current exponential backoff delay in ms for consecutive failed replay attempts. */
    private _replayRetryDelayMs: number = REPLAY_RETRY_INITIAL_MS;

    /** True once a connection drop occurs until post-disconnect reconciliation completes cleanly. */
    private _hadDisconnectSinceLastReconcile: boolean = false;

    /** Guards against repeating full local cache flushes on every failed retry during one outage. */
    private _localFlushSentForOutage: boolean = false;

    /** Cache categories observed by this provider, used to scope namespace-wide flushes safely. */
    private readonly _seenCategories = new Set<string>(RECONCILED_CATEGORIES);

    private _maxPendingInvalidationKeys: number;
    private _maxPendingInvalidationGroups: number;
    private _maxPendingInvalidationCategories: number;

    /** Guards against two overlapping reconciliations (client and subscriber both recover). */
    private _reconciling: boolean = false;

    /** Set when another reconciliation trigger arrives while one is already running. */
    private _reconcilePending: boolean = false;

    /** Set on subscriber close and cleared once post-ready subscribe confirmation reconciles. */
    private _subscriberNeedsReconcile: boolean = false;

    /**
     * Whether the loss of this connection has already been reported to consumers. Reports the loss
     * once per outage — `close` fires on every failed reconnection attempt — and tells the `ready`
     * handler that a recovery, rather than a first connection, is what it is seeing.
     */
    private _connectionLostEmitted: boolean = false;

    /** As {@link _hasEverConnected}, for the subscriber connection. */
    private _subscriberHasEverConnected: boolean = false;

    // Pub/sub fields
    private _enablePubSub: boolean;
    private _subscriber: Redis | null = null;
    private _pubSubChannel: string;
    private _eventEmitter: EventEmitter = new EventEmitter();
    private _subscriberConnected: boolean = false;
    /** Fully-qualified channel name -> handlers registered via {@link SubscribeToChannel}. */
    private _channelHandlers: Map<string, Set<ChannelMessageHandler>> = new Map();
    /** Fully-qualified channel name -> the subscribe still in flight, shared by concurrent callers. */
    private _pendingChannelSubscribes: Map<string, Promise<Set<ChannelMessageHandler>>> = new Map();
    /** The subscriber start-up in flight or completed, shared by every caller of {@link StartListening}. */
    private _listening: Promise<void> | null = null;
    private _config: RedisProviderConfig;
    private _readTimeoutMs: number;
    /** When the last read-timeout line was logged, and how many timeouts since then went unlogged. */
    private _readTimeoutLoggedAt: number = 0;
    private _readTimeoutsSuppressed: number = 0;

    /**
     * Creates a new Redis local storage provider and establishes a connection.
     *
     * The constructor sets up the `ioredis` client with automatic reconnection,
     * error handling, and optional logging. The client connects lazily on the
     * first command, so construction itself does not block.
     *
     * @param config - Redis connection and behavior configuration.
     *                 At minimum, provide either `url` or `options`.
     *                 If neither is provided, connects to `localhost:6379`.
     *
     * @example
     * ```typescript
     * // Connect to local Redis
     * const provider = new RedisLocalStorageProvider({});
     *
     * // Connect to Azure Managed Redis with TLS
     * const provider = new RedisLocalStorageProvider({
     *     url: 'rediss://default:ACCESS_KEY@myredis.redis.cache.windows.net:6380',
     *     defaultTTLSeconds: 600
     * });
     *
     * // Connect to AWS ElastiCache
     * const provider = new RedisLocalStorageProvider({
     *     options: {
     *         host: 'my-cluster.abc123.use1.cache.amazonaws.com',
     *         port: 6379,
     *         tls: {}
     *     }
     * });
     * ```
     */
    constructor(config: RedisProviderConfig = {}) {
        this._config = config;
        this._keyPrefix = config.keyPrefix ?? 'mj';
        this._defaultTTLSeconds = config.defaultTTLSeconds ?? DEFAULT_TTL_SECONDS;
        // Merged over the built-in map, never replacing it: the `default` category's "no expiry"
        // is an invariant of what that category HOLDS (proxy keys), so a host that only wants, say,
        // a dataset TTL must not silently reinstate the bug fixed. Naming `default`
        // explicitly still overrides it, which is the only way that should be possible.
        this._categoryTTLSeconds = { ...DEFAULT_CATEGORY_TTL_SECONDS, ...(config.categoryTTLSeconds ?? {}) };
        this._enableLogging = config.enableLogging ?? true;
        this._maxRetryDelayMs = config.maxRetryDelayMs ?? 30000;
        this._readTimeoutMs = config.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
        this._maxPendingInvalidationKeys = config.maxPendingInvalidationKeys ?? DEFAULT_MAX_PENDING_INVALIDATION_KEYS;
        this._maxPendingInvalidationGroups = config.maxPendingInvalidationGroups ?? DEFAULT_MAX_PENDING_INVALIDATION_GROUPS;
        this._maxPendingInvalidationCategories = config.maxPendingInvalidationCategories ?? DEFAULT_MAX_PENDING_INVALIDATION_CATEGORIES;
        this._enablePubSub = config.enablePubSub ?? false;
        this._pubSubChannel = `${this._keyPrefix}:__pubsub__`;

        const maxRetries = config.maxRetries; // undefined = retry forever, with a capped delay

        if (config.url) {
            this._client = new Redis(config.url, {
                maxRetriesPerRequest: null,
                retryStrategy: (times: number) => this.retryStrategy(times, maxRetries),
                lazyConnect: false,
                ...config.options,
            });
        } else {
            this._client = new Redis({
                host: 'localhost',
                port: 6379,
                maxRetriesPerRequest: null,
                retryStrategy: (times: number) => this.retryStrategy(times, maxRetries),
                lazyConnect: false,
                ...config.options,
            });
        }

        this.setupEventHandlers();
    }

    /**
     * Exponential backoff retry strategy for Redis connections.
     * Doubles the delay on each attempt (capped at 30 seconds) and gives up
     * after `maxRetries` attempts.
     *
     * @param times - Current retry attempt number (1-based)
     * @param maxRetries - Maximum number of retries before giving up
     * @returns Delay in milliseconds, or `null` to stop retrying
     * @internal
     */
    private retryStrategy(times: number, maxRetries: number | undefined): number | null {
        // Returning null stops ioredis reconnecting for the life of the client, recoverable only by
        // restarting the process, so only an explicit maxRetries gets that.
        if (maxRetries !== undefined && times > maxRetries) {
            // Error channel: status output is suppressed in production, and this is the one message
            // that must reach a deployed log.
            LogError(
                `Redis: max retries (${maxRetries}) exceeded after ${times} attempts — giving up permanently. ` +
                `This process is now cache-blind until it restarts. Omit maxRetries to retry forever with a capped delay.`
            );
            this.noteConnectionLost('retries exhausted');
            return null;
        }

        // 200, 400, 800, 1600 … then held at maxRetryDelayMs.
        const delay = Math.min(200 * Math.pow(2, times - 1), this._maxRetryDelayMs);
        if (this._enableLogging) {
            const ceiling = maxRetries === undefined ? 'no limit' : `${maxRetries}`;
            LogStatus(`Redis: reconnecting in ${delay}ms (attempt ${times}, limit ${ceiling})`);
        }
        return delay;
    }

    /**
     * Registers event handlers on the ioredis client for logging connection
     * lifecycle events (connect, ready, close, error, reconnecting).
     * @internal
     */
    private handleClientConnect(): void {
        this._connected = true;
        if (this._enableLogging) {
            LogStatus('Redis: connected');
        }
    }

    /**
     * On `ready` the client can serve commands again. A recovery is identified by
     * {@link _connectionLostEmitted} rather than by inspecting `_connected`: ioredis emits `connect`
     * before `ready`, so by this point `_connected` has already been set back to true and cannot
     * distinguish a reconnect from a first connection.
     *
     * @internal
     */
    private handleClientReady(): void {
        this._connected = true;
        this._hasEverConnected = true;
        this._replayRetryDelayMs = REPLAY_RETRY_INITIAL_MS;
        if (this._enableLogging) {
            LogStatus('Redis: ready to accept commands');
        }
        if (this._connectionLostEmitted) {
            this._connectionLostEmitted = false;
            this.emitConnectionRestored();
        }
        if (this.hasPendingDirtyInvalidations || this._reconcilePending) {
            this._reconcilePending = false;
            void this.reconcileAfterReconnect();
        }
    }

    /**
     * `close` fires once per failed reconnection attempt, not only on the first drop, so the loss is
     * announced through {@link noteConnectionLost} and reported once per outage.
     *
     * @internal
     */
    private handleClientClose(): void {
        this._connected = false;
        if (this._enableLogging) {
            LogStatus('Redis: connection closed');
        }
        if (this._hasEverConnected) {
            if (!this._hadDisconnectSinceLastReconcile) {
                this._localFlushSentForOutage = false;
            }
            this._hadDisconnectSinceLastReconcile = true;
            this.noteConnectionLost('connection closed');
        }
    }

    /**
     * Registers event handlers on the ioredis client for logging connection
     * lifecycle events (connect, ready, close, error, reconnecting).
     * @internal
     */
    private setupEventHandlers(): void {
        this._client.on('connect', () => this.handleClientConnect());
        this._client.on('ready', () => this.handleClientReady());
        this._client.on('close', () => this.handleClientClose());

        this._client.on('error', (err: Error) => {
            if (this._enableLogging) {
                LogError(`Redis: ${err.message}`);
            }
        });

        this._client.on('reconnecting', () => {
            if (this._enableLogging) {
                LogStatus('Redis: reconnecting...');
            }
        });
    }

    /**
     * Whether a command should fail immediately instead of being handed to ioredis.
     *
     * True once a connection has been established and then lost. The clients set
     * `maxRetriesPerRequest: null` and leave ioredis's offline queue enabled, so a command issued
     * while disconnected is queued and its promise never settles — over a long outage that is
     * unbounded memory and indefinitely hanging awaits. Callers instead get a miss from a read and
     * a no-op from a write, both of which are correct and only slower.
     *
     * False before the first connection, so a brief queue can still warm the cache at startup.
     * Nothing is stale at that point because nothing is cached.
     *
     * @internal
     */
    private get shouldFailFast(): boolean {
        return this._hasEverConnected && !this._connected;
    }

    /** True when offline mutations or an active replay batch have not yet been confirmed by Redis. @internal */
    private get hasPendingDirtyInvalidations(): boolean {
        return this._activeReplayBatch !== null
            || this._pendingFullFlush
            || this._pendingDirtyCategories.size > 0
            || this._pendingDirtyGroups.size > 0
            || this._pendingDirtyKeys.size > 0;
    }

    /**
     * True when reads for `category` (and optional `key`) must miss rather than consult Redis,
     * preventing pre-outage persisted entries from being served before pending invalidations replay.
     * @internal
     */
    private isReadBlocked(category: string, key?: string): boolean {
        if (this.shouldFailFast || this._pendingFullFlush || this.isCoveredByActiveReplay(category, key)) {
            return true;
        }
        if (this._pendingDirtyCategories.has(category) || this._pendingDirtyGroups.has(category)) {
            return true;
        }
        if (key === undefined) {
            const catKeys = this._pendingDirtyKeys.get(category);
            return catKeys !== undefined && catKeys.size > 0;
        }
        return this._pendingDirtyKeys.get(category)?.has(key) === true;
    }

    /** True when the batch being replayed may still delete `key`, or anything in `category` without a key. @internal */
    private isCoveredByActiveReplay(category: string, key?: string): boolean {
        const batch = this._activeReplayBatch;
        if (batch === null) {
            return false;
        }
        return batch.fullFlush
            || batch.categories.includes(category)
            || batch.groups.some(g => g.category === category)
            || batch.keys.some(k => k.category === category && (key === undefined || k.key === key));
    }

    /**
     * Races a read command against {@link RedisProviderConfig.readTimeoutMs}. On timeout it rejects
     * with {@link RedisReadTimeoutError}; the command itself is left to finish or fail on its own.
     * @internal
     */
    private async withReadTimeout<T>(operation: string, command: Promise<T>): Promise<T> {
        const timeoutMs = this._readTimeoutMs;
        if (!(timeoutMs > 0)) {
            return command;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new RedisReadTimeoutError(operation, timeoutMs)), timeoutMs);
        });
        // A command that fails after losing the race has nobody awaiting it.
        command.catch(() => undefined);
        try {
            return await Promise.race([command, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Logs a read timeout at most once per {@link READ_TIMEOUT_LOG_WINDOW_MS}, counting the ones in
     * between, so a saturated Redis does not also flood the log.
     * @internal
     */
    private noteReadTimeout(err: RedisReadTimeoutError): void {
        const now = Date.now();
        if (now - this._readTimeoutLoggedAt < READ_TIMEOUT_LOG_WINDOW_MS) {
            this._readTimeoutsSuppressed++;
            return;
        }
        const suppressed = this._readTimeoutsSuppressed;
        this._readTimeoutLoggedAt = now;
        this._readTimeoutsSuppressed = 0;
        if (this._enableLogging) {
            const more = suppressed > 0 ? ` (${suppressed} more since the last report)` : '';
            LogError(`${err.message}; answered as a cache miss${more}. Redis is connected but slow to answer.`);
        }
    }

    /**
     * Records an epoch this process has observed, from either direction — a mutation it published, or
     * an event it received. Monotonic: a late-arriving lower value is ignored.
     *
     * An event received on a live subscription proves this process is caught up to it. An own write
     * does not, and neither does an event received before the last gap is reconciled: a change this
     * process never heard about may sit below either one. Those count only when they are the very next
     * epoch.
     * @internal
     */
    private noteEpochSeen(epoch: number | undefined, source: 'ownWrite' | 'received'): void {
        if (typeof epoch !== 'number') {
            return;
        }
        this._lastSeenEpoch = Math.max(this._lastSeenEpoch, epoch);
        if (source === 'received' && this._peerEvents === 'live') {
            this._caughtUpEpoch = Math.max(this._caughtUpEpoch, epoch);
        } else if (epoch === this._caughtUpEpoch + 1) {
            this._caughtUpEpoch = epoch;
        }
    }

    /**
     * Ends the gap in peer events, if the subscription was already back when the reconciliation that
     * settled it began. Otherwise more can still be missed, and the next reconciliation decides.
     * @internal
     */
    private endPeerEventGap(peerEventsAtStart: 'live' | 'down' | 'resubscribed'): void {
        if (peerEventsAtStart === 'resubscribed' && this._peerEvents === 'resubscribed') {
            this._peerEvents = 'live';
        }
    }

    /** True when the ACL denies a command. Retrying cannot succeed. @internal */
    private isPermissionError(error: unknown): boolean {
        return error instanceof Error && /NOPERM|no permissions/i.test(error.message);
    }

    /** True when Redis rejected `EVAL` because the ACL or server disables scripting. @internal */
    private isEvalPermissionError(error: unknown): boolean {
        return error instanceof Error && /NOPERM|no permissions|unknown command.*eval/i.test(error.message);
    }

    /** Clears a single key's pending dirty mark after a subsequent write or delete succeeds. @internal */
    private clearDirtyKey(category: string, key: string): void {
        const cat = category || DEFAULT_CATEGORY;
        const keys = this._pendingDirtyKeys.get(cat);
        if (!keys || !keys.delete(key)) {
            return;
        }
        this._pendingDirtyKeyCount--;
        if (keys.size === 0) {
            this._pendingDirtyKeys.delete(cat);
        }
        this.resetDirtyFlagsIfEmpty();
    }

    /** Clears pending dirty markers for a category after a full category clear succeeds. @internal */
    private clearDirtyCategory(category: string): void {
        const cat = category || DEFAULT_CATEGORY;
        this._pendingDirtyCategories.delete(cat);
        const keys = this._pendingDirtyKeys.get(cat);
        if (keys) {
            this._pendingDirtyKeyCount -= keys.size;
            this._pendingDirtyKeys.delete(cat);
        }
        const groups = this._pendingDirtyGroups.get(cat);
        if (groups) {
            this._pendingDirtyGroupCount -= groups.size;
            this._pendingDirtyGroups.delete(cat);
        }
        this.resetDirtyFlagsIfEmpty();
    }

    /** Resets the retry timer and backoff once nothing is left to replay. @internal */
    private resetDirtyFlagsIfEmpty(): void {
        if (
            !this._pendingFullFlush
            && this._pendingDirtyCategories.size === 0
            && this._pendingDirtyGroups.size === 0
            && this._pendingDirtyKeys.size === 0
            && this._activeReplayBatch === null
            && !this._hadDisconnectSinceLastReconcile
        ) {
            this.clearReplayRetryTimer();
            this._replayRetryDelayMs = REPLAY_RETRY_INITIAL_MS;
        }
    }

    /** Arms retry replay when dirty state is recorded while connected so transient errors self-heal. @internal */
    private armRetryIfConnected(): void {
        if (this._connected && !this.shouldFailFast && !this._reconciling) {
            this.scheduleReplayRetry();
        }
    }

    /** Escalates pending tracking to a full cache-namespace clear under the configured key prefix. @internal */
    private escalateToFullFlush(): void {
        this._pendingFullFlush = true;
        this._pendingDirtyCategories.clear();
        this._pendingDirtyGroups.clear();
        this._pendingDirtyKeys.clear();
        this._pendingDirtyKeyCount = 0;
        this._pendingDirtyGroupCount = 0;
        this.armRetryIfConnected();
    }

    /** Records a category to clear in Redis upon reconnect, subsuming its tracked keys and groups. @internal */
    private recordDirtyCategory(category: string): void {
        const cat = category || DEFAULT_CATEGORY;
        this._seenCategories.add(cat);
        if (this._pendingFullFlush) {
            this.armRetryIfConnected();
            return;
        }
        const existingKeys = this._pendingDirtyKeys.get(cat);
        if (existingKeys) {
            this._pendingDirtyKeyCount -= existingKeys.size;
            this._pendingDirtyKeys.delete(cat);
        }
        const existingGroups = this._pendingDirtyGroups.get(cat);
        if (existingGroups) {
            this._pendingDirtyGroupCount -= existingGroups.size;
            this._pendingDirtyGroups.delete(cat);
        }
        if (this._pendingDirtyCategories.has(cat)) {
            this.armRetryIfConnected();
            return;
        }
        if (this._pendingDirtyCategories.size >= this._maxPendingInvalidationCategories) {
            this.escalateToFullFlush();
            return;
        }
        this._pendingDirtyCategories.add(cat);
        this.armRetryIfConnected();
    }

    /** Records an index group whose members must be deleted from Redis upon reconnect. @internal */
    private recordDirtyGroup(category: string, group: string): void {
        const cat = category || DEFAULT_CATEGORY;
        this._seenCategories.add(cat);
        if (this._pendingFullFlush || this._pendingDirtyCategories.has(cat)) {
            this.armRetryIfConnected();
            return;
        }
        let groups = this._pendingDirtyGroups.get(cat);
        if (groups?.has(group)) {
            this.armRetryIfConnected();
            return;
        }
        if (this._pendingDirtyGroupCount >= this._maxPendingInvalidationGroups) {
            this.recordDirtyCategory(cat);
            return;
        }
        if (!groups) {
            groups = new Set<string>();
            this._pendingDirtyGroups.set(cat, groups);
        }
        groups.add(group);
        this._pendingDirtyGroupCount++;
        this.armRetryIfConnected();
    }

    /** Records a specific key to delete from Redis upon reconnect. @internal */
    private recordDirtyKey(category: string, key: string): void {
        const cat = category || DEFAULT_CATEGORY;
        this._seenCategories.add(cat);
        if (this._pendingFullFlush || this._pendingDirtyCategories.has(cat)) {
            this.armRetryIfConnected();
            return;
        }
        let keys = this._pendingDirtyKeys.get(cat);
        if (keys?.has(key)) {
            this.armRetryIfConnected();
            return;
        }
        if (this._pendingDirtyKeyCount >= this._maxPendingInvalidationKeys) {
            this.recordDirtyCategory(cat);
            return;
        }
        if (!keys) {
            keys = new Set<string>();
            this._pendingDirtyKeys.set(cat, keys);
        }
        keys.add(key);
        this._pendingDirtyKeyCount++;
        this.armRetryIfConnected();
    }

    /** Atomically drains current pending invalidations into a replay batch. @internal */
    private drainPendingInvalidations(): PendingInvalidationBatch {
        const categories = [...this._pendingDirtyCategories];
        const groups: Array<{ category: string; group: string }> = [];
        for (const [category, groupSet] of this._pendingDirtyGroups) {
            for (const group of groupSet) {
                groups.push({ category, group });
            }
        }
        const keys: Array<{ category: string; key: string }> = [];
        for (const [category, keySet] of this._pendingDirtyKeys) {
            for (const key of keySet) {
                keys.push({ category, key });
            }
        }
        const fullFlush = this._pendingFullFlush;

        this._pendingFullFlush = false;
        this._pendingDirtyCategories.clear();
        this._pendingDirtyGroups.clear();
        this._pendingDirtyKeys.clear();
        this._pendingDirtyKeyCount = 0;
        this._pendingDirtyGroupCount = 0;

        return { fullFlush, categories, groups, keys };
    }

    /** Restores an unconfirmed replay batch back into the pending invalidation buffers. @internal */
    private restorePendingBatch(batch: PendingInvalidationBatch): void {
        if (batch.fullFlush) {
            this.escalateToFullFlush();
            return;
        }
        for (const cat of batch.categories) {
            this.recordDirtyCategory(cat);
        }
        for (const { category, group } of batch.groups) {
            this.recordDirtyGroup(category, group);
        }
        for (const { category, key } of batch.keys) {
            this.recordDirtyKey(category, key);
        }
    }

    /** Clears any scheduled retry timer for failed reconnect replay. @internal */
    private clearReplayRetryTimer(): void {
        if (this._replayRetryTimer !== null) {
            clearTimeout(this._replayRetryTimer);
            this._replayRetryTimer = null;
        }
    }

    /** Schedules a retry pass with exponential backoff after a transient replay error. @internal */
    private scheduleReplayRetry(advanceBackoff: boolean = false): void {
        if (this._replayRetryTimer !== null) {
            return;
        }
        const delayMs = this._replayRetryDelayMs;
        if (advanceBackoff) {
            this._replayRetryDelayMs = Math.min(this._replayRetryDelayMs * 2, REPLAY_RETRY_MAX_MS);
        }
        const timer = setTimeout(() => {
            this._replayRetryTimer = null;
            if (this._connected && this.hasPendingDirtyInvalidations) {
                void this.reconcileAfterReconnect();
            }
        }, delayMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref(): void }).unref();
        }
        this._replayRetryTimer = timer;
    }

    /**
     * Deletes all keys, index-group sets, and legacy category sets for one category in Redis.
     * Index groups are deleted before entry keys so racing writes cannot leave unindexed slots.
     * @internal
     */
    private async clearCategoryKeysInRedis(category: string): Promise<void> {
        const cat = category || DEFAULT_CATEGORY;
        const prefix = escapeGlob(this._keyPrefix);
        const escapedCat = escapeGlob(cat);
        const groupKeys = await this.scanKeys(`${prefix}:__group__:${escapedCat}:*`);
        await this.deleteKeys([...groupKeys, this.buildCategorySetKey(cat)]);
        const entryKeys = await this.scanKeys(`${prefix}:${escapedCat}:*`);
        await this.deleteKeys(entryKeys);
    }

    /**
     * Clears every known cache category and index group under this provider's key prefix while
     * leaving coordination keys and unrelated sibling/sub-prefix keys untouched.
     * @internal
     */
    private async clearAllCacheKeysInRedis(): Promise<Set<string>> {
        const prefix = escapeGlob(this._keyPrefix);
        const groupPrefix = `${this._keyPrefix}:__group__:`;
        const legacyCatPrefix = `${this._keyPrefix}:__categories__:`;
        const groupKeys = await this.scanKeys(`${prefix}:__group__:*`);
        const legacyCatKeys = await this.scanKeys(`${prefix}:__categories__:*`);
        await this.deleteKeys([...groupKeys, ...legacyCatKeys]);

        const categoriesToClear = new Set<string>(this._seenCategories);
        for (const groupKey of groupKeys) {
            if (!groupKey.startsWith(groupPrefix)) continue;
            const rest = groupKey.substring(groupPrefix.length);
            const sep = rest.indexOf(':');
            if (sep > 0) {
                categoriesToClear.add(rest.substring(0, sep));
            }
        }
        for (const legacyKey of legacyCatKeys) {
            if (!legacyKey.startsWith(legacyCatPrefix)) continue;
            const cat = legacyKey.substring(legacyCatPrefix.length);
            if (cat.length > 0) {
                categoriesToClear.add(cat);
            }
        }

        const perCategoryKeys = await Promise.all(
            [...categoriesToClear].map(cat => this.scanKeys(`${prefix}:${escapeGlob(cat)}:*`))
        );
        const allEntryKeys = perCategoryKeys.flat();
        if (allEntryKeys.length > 0) {
            await this.deleteKeys(allEntryKeys);
        }

        return categoriesToClear;
    }

    /**
     * Applies a drained offline invalidation batch directly to Redis and returns the peer
     * broadcast plan to publish once the deletes have completed.
     * @internal
     */
    private async applyPendingInvalidationsToRedis(batch: PendingInvalidationBatch): Promise<ReplayedBroadcastPlan> {
        const clearedCategories = new Set<string>();
        const removedKeys: Array<{ category: string; key: string }> = [];

        if (batch.fullFlush) {
            const touched = await this.clearAllCacheKeysInRedis();
            for (const cat of touched) {
                clearedCategories.add(cat);
            }
            return { clearedCategories, removedKeys };
        }

        const redisClearedCategories = new Set<string>();
        for (const cat of batch.categories) {
            await this.clearCategoryKeysInRedis(cat);
            redisClearedCategories.add(cat);
            clearedCategories.add(cat);
        }

        for (const { category, group } of batch.groups) {
            if (redisClearedCategories.has(category)) {
                continue;
            }
            const groupSetKey = this.buildGroupSetKey(category, group);
            const members = await this._client.smembers(groupSetKey);
            if (members.length > 0) {
                await this.deleteKeys(members.map(m => this.buildKey(m, category)));
                for (const member of members) {
                    if (!clearedCategories.has(category)) {
                        removedKeys.push({ category, key: member });
                    }
                }
            }
        }

        const redisKeysToDelete = new Set<string>();
        for (const { category, key } of batch.keys) {
            if (redisClearedCategories.has(category)) {
                continue;
            }
            redisKeysToDelete.add(this.buildKey(key, category));
            if (!clearedCategories.has(category)) {
                removedKeys.push({ category, key });
            }
        }
        if (redisKeysToDelete.size > 0) {
            await this.deleteKeys([...redisKeysToDelete]);
        }

        return { clearedCategories, removedKeys };
    }

    /**
     * Publishes invalidations carrying the new epoch so peers that already reconnected drop
     * any stale L1 entries they kept or loaded before this process replayed its offline writes.
     * @internal
     */
    private async publishReplayedInvalidations(plan: ReplayedBroadcastPlan, epoch: number): Promise<void> {
        const now = Date.now();
        const sourceId = MJGlobal.Instance.ProcessUUID;
        const events: CacheChangedEvent[] = [];

        for (const category of plan.clearedCategories) {
            events.push({
                CacheKey: category,
                Category: category,
                Action: 'category_cleared',
                Timestamp: now,
                SourceServerId: sourceId,
                Epoch: epoch,
            });
        }
        for (const { category, key } of plan.removedKeys) {
            if (plan.clearedCategories.has(category)) {
                continue;
            }
            events.push({
                CacheKey: key,
                Category: category,
                Action: 'removed',
                Timestamp: now,
                SourceServerId: sourceId,
                Epoch: epoch,
            });
        }

        const BATCH_SIZE = 100;
        for (let i = 0; i < events.length; i += BATCH_SIZE) {
            const slice = events.slice(i, i + BATCH_SIZE);
            if (slice.length === 1) {
                await this._client.publish(this._pubSubChannel, JSON.stringify(slice[0]));
            } else {
                await Promise.all(slice.map(event => this._client.publish(this._pubSubChannel, JSON.stringify(event))));
            }
        }
    }

    /**
     * Dispatches surgical local invalidation events for a connected-failure replay without
     * flushing unrelated categories or forcing full engine reloads.
     * @internal
     */
    private dispatchTargetedLocalInvalidations(plan: ReplayedBroadcastPlan): void {
        const now = Date.now();
        const sourceId = MJGlobal.Instance.ProcessUUID;
        for (const category of plan.clearedCategories) {
            this.safeEmit('cacheChanged', {
                CacheKey: category,
                Category: category,
                Action: 'category_cleared',
                Timestamp: now,
                SourceServerId: sourceId,
                Epoch: this._lastSeenEpoch,
            });
        }
        for (const { category, key } of plan.removedKeys) {
            if (plan.clearedCategories.has(category)) {
                continue;
            }
            this.safeEmit('cacheChanged', {
                CacheKey: key,
                Category: category,
                Action: 'removed',
                Timestamp: now,
                SourceServerId: sourceId,
                Epoch: this._lastSeenEpoch,
            });
        }
    }

    /**
     * Replays all pending invalidations to Redis, advances the shared epoch, notifies peers
     * over pub/sub, and updates local caches (full flush after disconnect; surgical invalidation
     * after a connected transient error). Preserves pending items on failure.
     * @internal
     */
    private async replayPendingInvalidationsAndNotify(): Promise<void> {
        while (this.hasPendingDirtyInvalidations) {
            const batch = this.drainPendingInvalidations();
            this._activeReplayBatch = batch;
            try {
                const broadcastPlan = await this.applyPendingInvalidationsToRedis(batch);

                const prevEpoch = this._lastSeenEpoch;
                let nextEpoch = prevEpoch;
                if (this._enablePubSub) {
                    nextEpoch = await this._client.incr(this.buildEpochKey());
                    this.noteEpochSeen(nextEpoch, 'ownWrite');
                    await this.publishReplayedInvalidations(broadcastPlan, nextEpoch);
                }

                // Read after the awaits: the subscription can return while the replay is in flight.
                const isDisconnectReplay = this._hadDisconnectSinceLastReconcile || this._peerEvents !== 'live';
                this._activeReplayBatch = null;
                this._replayRetryDelayMs = REPLAY_RETRY_INITIAL_MS;
                this._hadDisconnectSinceLastReconcile = false;

                if (isDisconnectReplay) {
                    this._localFlushSentForOutage = false;
                    LogError(
                        `[Redis] reconciled after reconnect: epoch ${prevEpoch} → ${this._lastSeenEpoch}` +
                        ` (this process also mutated while disconnected, replayed Redis invalidations, and notified siblings)` +
                        ` — dropping local cache`
                    );
                    // Flush even if a failed attempt already did. Entries cached since then may have missed
                    // peer events. Everything up to the epoch advanced above is dropped here.
                    // A counter that did not move past what was seen before has restarted, so it replaces ours.
                    this._caughtUpEpoch = nextEpoch > prevEpoch ? Math.max(this._caughtUpEpoch, nextEpoch) : nextEpoch;
                    this.requestLocalFlush();
                } else {
                    this.dispatchTargetedLocalInvalidations(broadcastPlan);
                }
            } catch (err) {
                this.restorePendingBatch(batch);
                this._activeReplayBatch = null;
                throw err;
            }
        }
    }

    /**
     * Reconciles shared Redis state and local caches after a reconnect or connected error retry.
     *
     * When this process recorded mutations while unreachable, it deletes those stale entries
     * from Redis, advances the shared epoch, broadcasts invalidations to already-reconnected
     * peers, and drops local caches. A refused replay drops them once, however often it is retried,
     * and the successful one drops them again. With nothing to replay, it compares the shared epoch
     * counter against `_caughtUpEpoch` and drops local caches on any mismatch or read failure, or
     * if a refused replay already dropped them during this outage.
     *
     * @internal
     */
    private async reconcileAfterReconnect(): Promise<void> {
        const hasDirty = this.hasPendingDirtyInvalidations;
        if (!this._enablePubSub && !hasDirty) {
            return;
        }
        if (this._reconciling) {
            this._reconcilePending = true;
            return;
        }
        if (this.shouldFailFast) {
            this._reconcilePending = true;
            return;
        }

        this._reconciling = true;
        this.clearReplayRetryTimer();
        const peerEventsAtStart = this._peerEvents;
        try {
            if (hasDirty) {
                await this.replayPendingInvalidationsAndNotify();
                this.endPeerEventGap(peerEventsAtStart);
                return;
            }

            const raw = await this._client.get(this.buildEpochKey());
            const current = raw === null ? 0 : Number(raw);
            if (!Number.isFinite(current)) {
                throw new Error(`epoch key held a non-numeric value: ${JSON.stringify(raw)}`);
            }

            // A flush earlier in this outage means entries were cached before the subscription was confirmed,
            // while Redis was refusing writes. Drop them even if the epochs match.
            const flushedEarlierInOutage = this._localFlushSentForOutage;
            this._hadDisconnectSinceLastReconcile = false;
            this._localFlushSentForOutage = false;
            this._replayRetryDelayMs = REPLAY_RETRY_INITIAL_MS;
            this.endPeerEventGap(peerEventsAtStart);

            if (current === this._caughtUpEpoch && !flushedEarlierInOutage) {
                if (this._enableLogging) {
                    LogStatus(
                        `[Redis] reconciled after reconnect: epoch unchanged at ${current} — nothing was ` +
                        `invalidated while this process was away, so the local cache is kept`
                    );
                }
                return;
            }

            const reason = current === this._caughtUpEpoch
                ? `epoch unchanged at ${current}, but a refused replay already dropped the cache during this outage`
                : `epoch ${this._caughtUpEpoch} → ${current}`;
            LogError(`[Redis] reconciled after reconnect: ${reason} — dropping local cache`);
            this._lastSeenEpoch = current;
            this._caughtUpEpoch = current;
            this.requestLocalFlush();
        } catch (err) {
            if (!this.hasPendingDirtyInvalidations) {
                // The epoch is unreadable and nothing retries, so flush every time.
                this._hadDisconnectSinceLastReconcile = false;
                this._localFlushSentForOutage = false;
                this.endPeerEventGap(peerEventsAtStart);
                LogError(`[Redis] reconciliation could not read the epoch (${(err as Error).message}) — flushing local cache to be safe`);
                this.requestLocalFlush();
            } else if (this._hadDisconnectSinceLastReconcile || this._peerEvents !== 'live') {
                if (!this._localFlushSentForOutage) {
                    this._localFlushSentForOutage = true;
                    this.endPeerEventGap(peerEventsAtStart);
                    LogError(`[Redis] reconciliation failed (${(err as Error).message}) — flushing local cache to be safe`);
                    this.requestLocalFlush();
                } else if (this._enableLogging) {
                    LogError(`[Redis] reconciliation retry failed (${(err as Error).message}) — backing off`);
                }
            } else if (this._enableLogging) {
                LogError(`[Redis] connected invalidation replay failed (${(err as Error).message}) — backing off`);
            }
            if (this.hasPendingDirtyInvalidations && this._connected) {
                this.scheduleReplayRetry(true);
            }
        } finally {
            this._reconciling = false;
            const pending = this._reconcilePending;
            this._reconcilePending = false;
            const shouldRerun = this._replayRetryTimer === null
                && (pending || (this.hasPendingDirtyInvalidations && this._connected));
            if (shouldRerun && !this.shouldFailFast) {
                void this.reconcileAfterReconnect();
            }
        }
    }

    /**
     * Confirms the pub/sub subscription is active on Redis before running reconciliation, closing
     * any window between TCP connect and SUBSCRIBE completion.
     * @internal
     */
    private async confirmSubscriptionAndReconcile(): Promise<void> {
        const sub = this._subscriber;
        if (!sub) {
            return;
        }
        try {
            await sub.subscribe(this._pubSubChannel);
            if (this._subscriber === sub && this._subscriberConnected) {
                this._peerEvents = 'resubscribed';
            }
        } catch {
            // Reconcile anyway; if Redis is unavailable, reconciliation flushes locally.
        }
        if (this.hasPendingDirtyInvalidations || this._activeReplayBatch !== null) {
            // A replay advances the epoch, which hides events missed before this point. Entries
            // cached since an earlier flush can be stale, so the next replay must flush again.
            // An epoch read in flight is not a replay: it still needs to know about the earlier flush.
            this._hadDisconnectSinceLastReconcile = true;
            this._localFlushSentForOutage = false;
        }
        await this.reconcileAfterReconnect();
    }

    /**
     * Tells local consumers to drop everything they hold.
     *
     * Expressed as a `category_cleared` event per shared category rather than a new event type,
     * because that action already means "assume nothing in this category is valid" and
     * `LocalCacheManager.DispatchCacheChange` already fans it out to EVERY registered callback. A
     * bespoke event would need every consumer taught about it; this one is understood today.
     *
     * `SourceServerId` is this process deliberately — the flush is local, and a sibling receiving it
     * would filter it out as self-originated anyway since it is never published.
     * @internal
     */
    private requestLocalFlush(): void {
        for (const category of RECONCILED_CATEGORIES) {
            const event: CacheChangedEvent = {
                CacheKey: category,
                Category: category,
                Action: 'category_cleared',
                Timestamp: Date.now(),
                SourceServerId: MJGlobal.Instance.ProcessUUID,
                Epoch: this._lastSeenEpoch,
            };
            this.safeEmit('cacheChanged', event);
        }
        this.safeEmit('reconciliationRequired');
    }

    /** The Redis key holding the fleet-wide invalidation counter. @internal */
    private buildEpochKey(): string {
        return `${this._keyPrefix}:__epoch__`;
    }

    /**
     * Builds the full Redis key from a category and key name.
     *
     * Format: `{prefix}:{category}:{key}`
     *
     * @param key - The storage key
     * @param category - The category for key isolation
     * @returns The fully-qualified Redis key string
     * @internal
     */
    private buildKey(key: string, category: string): string {
        return `${this._keyPrefix}:${category}:${key}`;
    }

    /**
     * Builds the Redis Set key used to track all keys in a category.
     *
     * Format: `{prefix}:__categories__:{category}`
     *
     * @param category - The category name
     * @returns The Redis key for the category's membership set
     * @internal
     */
    private buildCategorySetKey(category: string): string {
        return `${this._keyPrefix}:__categories__:${category}`;
    }

    /**
     * Builds the Redis Set key that indexes the keys written with one
     * {@link LocalStorageWriteOptions.IndexGroup} in a category.
     *
     * Format: `{prefix}:__group__:{category}:{group}`
     * @internal
     */
    private buildGroupSetKey(category: string, group: string): string {
        return `${this._keyPrefix}:__group__:${category}:${group}`;
    }

    /**
     * Resolves the TTL for one write: the per-call value when given (a bare number is the legacy
     * `ttlSeconds` argument), then the category's own expiry, then the configured default. `0`
     * means no expiry.
     * @internal
     */
    public ResolveWriteTTLSeconds(category: string, options?: number | LocalStorageWriteOptions): number {
        const explicit = typeof options === 'number' ? options : options?.TTLSeconds;
        const ttlSeconds = explicit ?? this._categoryTTLSeconds[category] ?? this._defaultTTLSeconds;
        return ttlSeconds > 0 ? Math.ceil(ttlSeconds) : 0;
    }

    private resolveWriteOptions(options: number | LocalStorageWriteOptions | undefined, category: string): { ttlSeconds: number; group?: string } {
        const group = typeof options === 'object' ? options.IndexGroup : undefined;
        return { ttlSeconds: this.ResolveWriteTTLSeconds(category, options), group };
    }

    /**
     * Lists every Redis key matching a glob pattern with `SCAN`, which never blocks the server
     * the way `KEYS` does. Used only for category-wide operations, not on the per-save path.
     * @internal
     */
    private async scanKeys(pattern: string): Promise<string[]> {
        const found: string[] = [];
        let cursor = '0';
        do {
            const [next, batch] = await this._client.scan(cursor, 'MATCH', pattern, 'COUNT', SCAN_BATCH);
            found.push(...batch);
            cursor = next;
        } while (cursor !== '0');
        return found;
    }

    /**
     * Deletes Redis keys in fixed-size batches so one call never sends an unbounded argument list.
     * @internal
     */
    private async deleteKeys(redisKeys: string[]): Promise<void> {
        for (let i = 0; i < redisKeys.length; i += SCAN_BATCH) {
            await this._client.del(...redisKeys.slice(i, i + SCAN_BATCH));
        }
    }

    /**
     * Retrieves a value from Redis by key and optional category.
     *
     * Redis stores values as strings — this method JSON-deserializes the stored value
     * internally so callers see a typed object back. Returns `null` for missing keys,
     * Redis unavailability, or corrupt JSON.
     *
     * @typeParam T - Expected type of the stored value. Caller-controlled.
     * @param key - The key to look up
     * @param category - Optional category for key isolation (defaults to `"default"`)
     *
     * @example
     * ```typescript
     * interface CachedEntity { ID: string; Name: string; }
     * const value = await provider.GetItem<CachedEntity>('entity-metadata', 'Metadata');
     * if (value) {
     *     console.log(value.Name);  // already typed
     * }
     * ```
     */
    public async GetItem<T = unknown>(key: string, category?: string, deadlines?: SlotDeadlines): Promise<T | null> {
        const cat = category ?? DEFAULT_CATEGORY;
        if (this.isReadBlocked(cat, key)) {
            return null;
        }
        try {
            if (deadlines || this.readsRunViewHashes(cat)) {
                return (await this.readSlots<T>([key], cat, deadlines)).get(key) ?? null;
            }
            const redisKey = this.buildKey(key, cat);
            const raw = await this.withReadTimeout('GET', this._client.get(redisKey));
            if (raw === null) return null;
            try {
                return JSON.parse(raw) as T;
            } catch {
                // Corrupt entry — treat as cache miss so the caller refetches.
                if (this._enableLogging) {
                    LogError(`Redis GetItem: failed to JSON.parse value at "${redisKey}" — treating as cache miss`);
                }
                return null;
            }
        } catch (err) {
            if (err instanceof RedisReadTimeoutError) {
                this.noteReadTimeout(err);
                return null;
            }
            if (this._enableLogging) {
                LogError(`Redis GetItem failed for key "${key}": ${(err as Error).message}`);
            }
            return null;
        }
    }

    /**
     * Batched read using Redis MGET for ordinary strings. Mixed RunView slots
     * and reads for L1 promotion use concurrent single-key snapshots instead.
     *
     * Inputs are deduplicated (same key requested twice → one Redis fetch, one
     * map entry). Missing keys, corrupt JSON entries, and Redis errors all map
     * to `null` for the affected key — callers see them as cache misses.
     *
     * @typeParam T - Expected type of all stored values. Caller-controlled.
     * @param keys - The keys to retrieve.
     * @param category - Optional category for key isolation.
     */
    public async GetItems<T = unknown>(keys: string[], category?: string, deadlines?: SlotDeadlines): Promise<Map<string, T | null>> {
        const out = new Map<string, T | null>();
        if (keys.length === 0) return out;

        const cat = category ?? DEFAULT_CATEGORY;
        const uniqueKeys = Array.from(new Set(keys));
        const readableKeys: string[] = [];
        for (const k of uniqueKeys) {
            if (this.isReadBlocked(cat, k)) {
                out.set(k, null);
            } else {
                readableKeys.push(k);
            }
        }
        if (readableKeys.length === 0) {
            return out;
        }

        try {
            if (deadlines || this.readsRunViewHashes(cat)) {
                const fetched = await this.readSlots<T>(readableKeys, cat, deadlines);
                for (const k of readableKeys) {
                    out.set(k, fetched.get(k) ?? null);
                }
                return out;
            }
            const redisKeys = readableKeys.map(k => this.buildKey(k, cat));

            // MGET returns an array of strings/nulls in the same order as the inputs.
            // ioredis variadic call: pass keys as separate args.
            const raws = await this.withReadTimeout('MGET', this._client.mget(...redisKeys));

            for (let i = 0; i < readableKeys.length; i++) {
                const raw = raws[i];
                if (raw === null) {
                    out.set(readableKeys[i], null);
                    continue;
                }
                try {
                    out.set(readableKeys[i], JSON.parse(raw) as T);
                } catch {
                    if (this._enableLogging) {
                        LogError(`Redis GetItems: failed to JSON.parse value at "${redisKeys[i]}" — treating as cache miss`);
                    }
                    out.set(readableKeys[i], null);
                }
            }
            return out;
        } catch (err) {
            if (err instanceof RedisReadTimeoutError) {
                this.noteReadTimeout(err);
            } else if (this._enableLogging) {
                LogError(`Redis GetItems failed for ${keys.length} keys: ${(err as Error).message}`);
            }
            // On error, return null entries for every requested key — callers see them as cache misses.
            for (const key of new Set(keys)) {
                out.set(key, null);
            }
            return out;
        }
    }

    /**
     * Stores a value in Redis under the given key and optional category.
     *
     * Redis stores values as strings — this method JSON-serializes the value internally.
     * Callers should pass plain data (objects/arrays/primitives). Class instances will
     * lose their prototype on retrieval; functions, Maps, Sets, and Dates have JSON's
     * usual limitations.
     *
     * The key expires after the per-call TTL when one is given, otherwise after the configured
     * `defaultTTLSeconds`. If neither is set (or the value is `0`), the key persists indefinitely.
     *
     * When the options carry an `IndexGroup`, the key is also added to that group's Redis Set so
     * {@link GetIndexGroupKeys} can find it. The set is kept alive at least as long as its
     * longest-lived member. There is no category-wide set: one would grow for ever once keys
     * expire, because expiry never removes set members. Category-wide operations use `SCAN`.
     *
     * @typeParam T - Type of the value being stored. Caller-controlled.
     * @param key - The key to store under
     * @param value - The value to store (will be JSON-serialized internally)
     * @param category - Optional category for key isolation (defaults to `"default"`)
     * @param options - Expiry and index group. A bare number is accepted as the TTL in seconds.
     *
     * @example
     * ```typescript
     * // Store with default TTL
     * await provider.SetItem('view:users', { results, maxUpdatedAt }, 'RunViewCache');
     *
     * // Store with explicit 10-minute TTL, indexed under the entity name
     * await provider.SetItem('Users|…', { results }, 'RunViewCache', { TTLSeconds: 600, IndexGroup: 'Users' });
     * ```
     */
    public async SetItem<T>(key: string, value: T, category?: string, options?: number | ExtendedWriteOptions): Promise<void> {
        const cat = category ?? DEFAULT_CATEGORY;
        if (this.shouldFailFast) {
            this.recordDirtyKey(cat, key);
            return;
        }
        if (
            this._config.useHashForRunViewSlots === true &&
            cat === 'RunViewCache' &&
            typeof (this._client as unknown as { hset?: unknown }).hset === 'function' &&
            this.canStoreAsRunViewHash(value, options)
        ) {
            await this.setRunViewHashItem(key, value, options);
            return;
        }
        await this.setStringItem(key, value, cat, options);
    }

    private async setStringItem<T>(key: string, value: T, cat: string, options?: number | ExtendedWriteOptions): Promise<void> {
        try {
            const redisKey = this.buildKey(key, cat);

            // Serialize once. We need the string for both the Redis SET and (optionally)
            // the pub/sub publishChange payload, so build it up front.
            let serialized: string;
            try {
                serialized = JSON.stringify(value);
            } catch (err) {
                if (this._enableLogging) {
                    LogError(`Redis SetItem: failed to JSON.stringify value for "${redisKey}": ${(err as Error).message}`);
                }
                return;
            }

            const { ttlSeconds, group } = this.resolveWriteOptions(options, cat);
            const writeOpts = typeof options === 'object' ? options : undefined;
            let rowDeltaPayload = writeOpts?.pubSubAction === 'row_delta' && typeof writeOpts.pubSubData === 'string' ? writeOpts.pubSubData : null;
            let writeFailed = false;
            if (cat === 'RunViewCache' && rowDeltaPayload !== null && ttlSeconds > 0) {
                rowDeltaPayload = await this.writeRunViewSnapshot(key, ttlSeconds, group, rowDeltaPayload, 'string',
                    tx => tx.setex(redisKey, ttlSeconds, serialized));
            } else {
                const pipeline = this._client.pipeline();
                if (ttlSeconds > 0) pipeline.setex(redisKey, ttlSeconds, serialized);
                else pipeline.set(redisKey, serialized);
                if (group) {
                    pipeline.eval(ADD_TO_GROUP_SCRIPT, 1, this.buildGroupSetKey(cat, group), key, ttlSeconds);
                }
                const results = await pipeline.exec();
                this.logPipelineErrors(results, `SetItem "${key}"`);
                // The first reply is the write. A failed group registration leaves the entry valid.
                writeFailed = Boolean(results?.[0]?.[0]);
            }
            if (writeFailed) {
                this.recordDirtyKey(cat, key);
            } else {
                this._seenCategories.add(cat);
                this.clearDirtyKey(cat, key);
            }
            const pubAction: CacheChangedEvent['Action'] = rowDeltaPayload !== null ? 'row_delta' : 'set';
            const pubPayload = rowDeltaPayload ?? serialized;
            this.publishChange(key, cat, pubAction, pubPayload);
        } catch (err) {
            this.recordDirtyKey(cat, key);
            if (this._enableLogging) {
                LogError(`Redis SetItem failed for key "${key}": ${(err as Error).message}`);
            }
        }
    }

    /**
     * Removes a key from Redis and from its category tracking set.
     *
     * @param key - The key to remove
     * @param category - Optional category for key isolation (defaults to `"default"`)
     *
     * @example
     * ```typescript
     * await provider.Remove('view:users', 'RunViewCache');
     * ```
     */
    public async Remove(key: string, category?: string): Promise<void> {
        const cat = category ?? DEFAULT_CATEGORY;
        if (this.shouldFailFast) {
            this.recordDirtyKey(cat, key);
            return;
        }
        try {
            await this._client.del(this.buildKey(key, cat));
            this._seenCategories.add(cat);
            this.clearDirtyKey(cat, key);

            // Publish cache change event for cross-server invalidation
            this.publishChange(key, cat, 'removed');
        } catch (err) {
            this.recordDirtyKey(cat, key);
            if (this._enableLogging) {
                LogError(`Redis Remove failed for key "${key}": ${(err as Error).message}`);
            }
        }
    }

    /**
     * Clears all keys belonging to a specific category, together with the category's index-group
     * sets and the category set older versions of this provider maintained.
     *
     * Keys are found with `SCAN`, so the operation also removes keys a peer wrote and keys whose
     * index entry was lost.
     *
     * @param category - The category to clear. If empty, clears the `"default"` category.
     *
     * @example
     * ```typescript
     * // Clear all cached RunView results
     * await provider.ClearCategory('RunViewCache');
     * ```
     */
    public async ClearCategory(category: string): Promise<void> {
        await this.ClearCategoryChecked(category);
    }

    /**
     * {@link ClearCategory}, but reporting what happened instead of swallowing it. An administrator
     * running `mj cache clear` needs to know a category did NOT go: the old path logged (with
     * logging off, by default, in the CLI) and returned normally, so the command printed a key
     * count and "servers will reload" for a clear that never happened.
     *
     * While Redis is unreachable the clear is recorded for the reconnect flush and reported as not
     * done — the flush will clear it, but reporting success now would be exactly the lie this
     * method exists to stop.
     *
     * @returns Ok, plus the error when it failed.
     */
    public async ClearCategoryChecked(category: string): Promise<{ Ok: boolean; Error?: string }> {
        const cat = category || DEFAULT_CATEGORY;
        if (this.shouldFailFast) {
            this.recordDirtyCategory(cat);
            return { Ok: false, Error: 'Redis is unreachable; the clear is deferred to the reconnect flush' };
        }
        try {
            await this.clearCategoryKeysInRedis(cat);
            this._seenCategories.add(cat);
            this.clearDirtyCategory(cat);

            // Publish category-level change event
            this.publishChange(cat, cat, 'category_cleared');
            return { Ok: true };
        } catch (err) {
            this.recordDirtyCategory(cat);
            const message = (err as Error).message;
            if (this._enableLogging) {
                LogError(`Redis ClearCategory failed for "${category}": ${message}`);
            }
            return { Ok: false, Error: message };
        }
    }

    /**
     * Returns all live keys belonging to a specific category.
     *
     * Walks the keyspace with `SCAN`, so the cost grows with the whole keyspace. Meant for
     * administration and diagnostics; per-entity lookups on the save path use
     * {@link GetIndexGroupKeys}.
     *
     * @param category - The category to list keys from
     * @returns Array of original key names (without the Redis prefix/category prefix)
     *
     * @example
     * ```typescript
     * const keys = await provider.GetCategoryKeys('RunViewCache');
     * console.log(`${keys.length} cached views`);
     * ```
     */
    public async GetCategoryKeys(category: string): Promise<string[]> {
        const cat = category || DEFAULT_CATEGORY;
        if (this.isReadBlocked(cat)) {
            return [];
        }
        try {
            const redisPrefix = this.buildKey('', cat);
            const redisKeys = await this.withReadTimeout('SCAN', this.scanKeys(`${escapeGlob(redisPrefix)}*`));
            return redisKeys.map(k => k.substring(redisPrefix.length));
        } catch (err) {
            if (err instanceof RedisReadTimeoutError) {
                this.noteReadTimeout(err);
                return [];
            }
            if (this._enableLogging) {
                LogError(`Redis GetCategoryKeys failed for "${category}": ${(err as Error).message}`);
            }
            return [];
        }
    }

    /**
     * Returns the keys written to `category` with `IndexGroup = group` that still exist.
     *
     * Members whose key has expired or been removed are dropped from the group set as a side
     * effect, so the set shrinks back to the live keys whenever it is read. The read and the prune
     * are one Lua script: a peer's `SADD` cannot land between them and be pruned unseen.
     *
     * @param category - The category the keys were written to
     * @param group - The index group (for the RunView cache, the entity name)
     * @returns The live keys, without the Redis prefix/category prefix
     */
    public async GetIndexGroupKeys(category: string, group: string): Promise<string[]> {
        const cat = category || DEFAULT_CATEGORY;
        if (this.shouldFailFast) {
            this.recordDirtyGroup(cat, group);
            return [];
        }
        let command: Promise<unknown> | undefined;
        const groupSetKey = this.buildGroupSetKey(cat, group);
        try {
            command = this._client.eval(PRUNE_GROUP_SCRIPT, 1, groupSetKey, this.buildKey('', cat));
            const alive = await this.withReadTimeout('index group read', command);
            return Array.isArray(alive) ? alive.map(m => String(m)) : [];
        } catch (err) {
            if (err instanceof RedisReadTimeoutError) {
                this.noteReadTimeout(err);
                command?.then(
                    (alive) => {
                        if (Array.isArray(alive)) {
                            for (const key of alive) {
                                void this.Remove(String(key), cat);
                            }
                        }
                    },
                    () => this.recordDirtyGroup(cat, group),
                );
                return [];
            }
            if (this.isEvalPermissionError(err)) {
                try {
                    const members = await this.withReadTimeout('index group smembers', this._client.smembers(groupSetKey));
                    return Array.isArray(members) ? members.map(m => String(m)) : [];
                } catch (fallbackErr) {
                    if (!this.isPermissionError(fallbackErr)) {
                        this.recordDirtyGroup(cat, group);
                    }
                    if (this._enableLogging) {
                        LogError(`Redis GetIndexGroupKeys fallback failed for "${category}"/"${group}": ${(fallbackErr as Error).message}`);
                    }
                    return [];
                }
            }
            this.recordDirtyGroup(cat, group);
            if (this._enableLogging) {
                LogError(`Redis GetIndexGroupKeys failed for "${category}"/"${group}": ${(err as Error).message}`);
            }
            return [];
        }
    }

    /**
     * Runs `work` holding an exclusive lock on `key` across every process sharing this keyspace.
     *
     * The lock is `SET {prefix}:__lock__:{category}:{key} <token> NX PX 10000`, retried every 20 ms
     * for up to 5 s, and released only by its holder (compare-and-delete). The 10 s expiry frees a
     * lock whose holder died; `work` is expected to be a short read-modify-write.
     *
     * @throws when the lock is not acquired in time; `work` has not run
     */
    public async WithKeyLock<T>(key: string, category: string, work: () => Promise<T>): Promise<T> {
        const lockKey = `${this._keyPrefix}:__lock__:${category || DEFAULT_CATEGORY}:${key}`;
        if (this.shouldFailFast) {
            // The SET NX would queue and never settle (see shouldFailFast). The caller's answer to a
            // lock it cannot take is to invalidate rather than write, which is right here too.
            throw new KeyLockTimeoutError(lockKey, 0, 'Redis is unreachable, so the lock was not attempted');
        }
        const token = randomUUID();
        let confirmedAt = await this.acquireLock(lockKey, token);
        let lockLost = false;
        const renewUntil = Date.now() + KEY_LOCK_MAX_HOLD_MS;
        const renewal = setInterval(() => {
            if (lockLost) {
                clearInterval(renewal);
                return;
            }
            if (Date.now() >= renewUntil) {
                clearInterval(renewal);
                LogError(`Redis key lock "${lockKey}" has been held for ${KEY_LOCK_MAX_HOLD_MS} ms; no longer renewing it, so it expires on its own and other processes can proceed. The work holding it is hung.`);
                return;
            }
            const sentAt = Date.now();
            this.renewLock(lockKey, token)
                .then((renewed) => {
                    if (renewed) {
                        if (!lockLost && sentAt > confirmedAt) {
                            confirmedAt = sentAt;
                        }
                    } else {
                        lockLost = true;
                        clearInterval(renewal);
                    }
                })
                .catch(() => undefined);
        }, KEY_LOCK_RENEW_MS);
        if (typeof renewal === 'object' && renewal !== null && 'unref' in renewal) {
            (renewal as { unref(): void }).unref();
        }
        try {
            const result = await work();
            if (lockLost || !(await this.stillHoldsLock(lockKey, token, confirmedAt))) {
                throw new KeyLockLostError(lockKey);
            }
            return result;
        } finally {
            clearInterval(renewal);
            await this.releaseLock(lockKey, token);
        }
    }

    /** Extends this holder's lock and returns whether the lock is still owned by this token. @internal */
    private async renewLock(lockKey: string, token: string): Promise<boolean> {
        const extended = await this._client.eval(RENEW_LOCK_SCRIPT, 1, lockKey, token, String(KEY_LOCK_TTL_MS));
        return Number(extended) === 1;
    }

    /**
     * Whether this holder's token is still the one in the lock.
     *
     * @param confirmedAt when the lock was last known to be ours (acquisition, or the most recent
     * renewal that actually landed)
     *
     * This used to answer `true` when the read failed, on the reasoning that an unreadable check
     * should not fail a write. But the failures are correlated: this read and the renewals share
     * one connection, so a read that throws means the renewals have been throwing too, and the
     * lock is most likely expired — the one case where "still mine" is both unverifiable and
     * probably false. The clock is the evidence that remains: a lock cannot outlive its TTL
     * measured from the last time we know it was ours.
     * @internal
     */
    private async stillHoldsLock(lockKey: string, token: string, confirmedAt: number): Promise<boolean> {
        try {
            return (await this._client.get(lockKey)) === token;
        } catch {
            return Date.now() - confirmedAt < KEY_LOCK_TTL_MS;
        }
    }

    /**
     * Claims `{prefix}:__lease__:{name}` for `ttlMs` with `SET NX PX`, so one process in the fleet
     * runs a periodic job per period. The lease is not released; it expires.
     */
    public async TryAcquireLease(name: string, ttlMs: number): Promise<boolean> {
        if (this.shouldFailFast) {
            return false; // not acquired: this tick's sweep or warm-up simply does not run here
        }
        const token = randomUUID();
        const claimed = (await this._client.set(this.leaseKey(name), token, 'PX', Math.max(1, Math.floor(ttlMs)), 'NX')) === 'OK';
        if (claimed) {
            this._leaseTokens.set(name, token);
        }
        return claimed;
    }

    /**
     * Extends a lease this provider holds, without being able to extend anyone else's: the script
     * only acts when the stored token is this provider's. A lease that has already expired and been
     * taken by another process is NOT stolen back — the caller learns it lost its turn.
     *
     * @returns true when this process still holds the lease afterwards.
     */
    public async RenewLease(name: string, ttlMs: number): Promise<boolean> {
        const token = this._leaseTokens.get(name);
        if (!token) {
            return false;
        }
        if (this.shouldFailFast) {
            return false; // a lease that cannot be renewed must not be assumed held
        }
        const extended = await this._client.eval(RENEW_LOCK_SCRIPT, 1, this.leaseKey(name), token, String(Math.max(1, Math.floor(ttlMs))));
        return Number(extended) === 1;
    }

    /** Ends a lease this provider claimed, if it still holds it (compare-and-delete). */
    public async ReleaseLease(name: string): Promise<void> {
        const token = this._leaseTokens.get(name);
        if (!token) {
            return;
        }
        this._leaseTokens.delete(name);
        if (this.shouldFailFast) {
            return; // the lease expires on its own TTL; nothing is lost by not deleting it now
        }
        await this.releaseLock(this.leaseKey(name), token);
    }

    private leaseKey(name: string): string {
        return `${this._keyPrefix}:__lease__:${name}`;
    }

    /** Acquires the lock and returns the pre-RTT timestamp of the successful SET command. @internal */
    private async acquireLock(lockKey: string, token: string): Promise<number> {
        const deadline = Date.now() + KEY_LOCK_WAIT_MS;
        for (;;) {
            const sentAt = Date.now();
            if ((await this._client.set(lockKey, token, 'PX', KEY_LOCK_TTL_MS, 'NX')) === 'OK') {
                return sentAt;
            }
            if (Date.now() >= deadline) {
                throw new KeyLockTimeoutError(lockKey, KEY_LOCK_WAIT_MS);
            }
            await new Promise(resolve => setTimeout(resolve, KEY_LOCK_RETRY_MS));
        }
    }

    /** @internal */
    private async releaseLock(lockKey: string, token: string): Promise<void> {
        try {
            await this._client.eval(RELEASE_LOCK_SCRIPT, 1, lockKey, token);
        } catch (err) {
            // The lock expires on its own; a failed release only delays the next writer.
            if (this._enableLogging) {
                LogError(`Redis lock release failed for "${lockKey}": ${(err as Error).message}`);
            }
        }
    }

    /** Logs any per-command failure a pipeline reported; `exec()` itself does not throw for them. @internal */
    private logPipelineErrors(results: [Error | null, unknown][] | null, context: string): void {
        if (!this._enableLogging || !results) {
            return;
        }
        for (const [err] of results) {
            if (err) {
                LogError(`Redis ${context}: ${err.message}`);
            }
        }
    }

    /**
     * Whether the Redis client currently has an active connection.
     *
     * Note: `ioredis` automatically reconnects on failure, so a `false` value
     * here is usually transient. The provider continues to accept commands
     * (they queue until reconnection succeeds or retry limit is hit).
     */
    public get IsConnected(): boolean {
        return this._connected;
    }

    /**
     * Returns the underlying `ioredis` client instance for advanced operations.
     *
     * Use with caution — direct client access bypasses key prefixing and
     * category tracking. Prefer the `ILocalStorageProvider` methods for
     * standard operations.
     *
     * For pub/sub, use {@link PublishMessage}, {@link PublishMessageAndWait} and
     * {@link SubscribeToChannel} instead: they share the provider's subscriber connection and
     * namespace channels with the key prefix.
     *
     * @example
     * ```typescript
     * // Use for Redis-specific commands the provider does not wrap, such as streams
     * const client = provider.Client;
     * await client.xadd('audit-events', '*', 'type', 'login');
     * ```
     */
    public get Client(): Redis {
        return this._client;
    }

    /**
     * Gracefully disconnects from Redis.
     *
     * Sends a `QUIT` command and waits for pending replies. After calling this
     * method, the provider should not be used for further operations.
     *
     * Call this during application shutdown to ensure clean disconnection.
     *
     * @example
     * ```typescript
     * // During application shutdown
     * process.on('SIGTERM', async () => {
     *     await redisProvider.Disconnect();
     *     process.exit(0);
     * });
     * ```
     */
    public async Disconnect(): Promise<void> {
        this.clearReplayRetryTimer();
        // Disconnect subscriber first if active
        if (this._subscriber) {
            try {
                await this._subscriber.quit();
            } catch {
                this._subscriber.disconnect();
            }
            this._subscriber = null;
            this._subscriberConnected = false;
        }
        this._listening = null;

        // Remove all event listeners
        this._eventEmitter.removeAllListeners();
        this._channelHandlers.clear();
        this._pendingChannelSubscribes.clear();

        try {
            await this._client.quit();
            this._connected = false;
            if (this._enableLogging) {
                LogStatus('Redis: disconnected gracefully');
            }
        } catch (err) {
            if (this._enableLogging) {
                LogError(`Redis disconnect error: ${(err as Error).message}`);
            }
            // Force disconnect if graceful quit fails
            this._client.disconnect();
            this._connected = false;
        }
    }

    /**
     * Checks if a key exists in the specified category.
     *
     * This is more efficient than `GetItem()` when you only need to check
     * existence without retrieving the value (avoids transferring the value
     * over the network).
     *
     * @param key - The key to check
     * @param category - Optional category for key isolation (defaults to `"default"`)
     * @returns `true` if the key exists and has not expired
     *
     * @example
     * ```typescript
     * if (await provider.Exists('view:users', 'RunViewCache')) {
     *     // Use cached value
     * }
     * ```
     */
    public async Exists(key: string, category?: string): Promise<boolean> {
        const cat = category ?? DEFAULT_CATEGORY;
        if (this.isReadBlocked(cat, key)) {
            return false;
        }
        try {
            const redisKey = this.buildKey(key, cat);
            const result = await this._client.exists(redisKey);
            return result === 1;
        } catch (err) {
            if (this._enableLogging) {
                LogError(`Redis Exists failed for key "${key}": ${(err as Error).message}`);
            }
            return false;
        }
    }

    /**
     * Returns the remaining time-to-live (in seconds) for a key.
     *
     * @param key - The key to check
     * @param category - Optional category for key isolation (defaults to `"default"`)
     * @returns TTL in seconds, `-1` if no expiration is set, `-2` if the key doesn't exist,
     *          or `null` if Redis is unavailable
     *
     * @example
     * ```typescript
     * const ttl = await provider.GetTTL('view:users', 'RunViewCache');
     * if (ttl !== null && ttl > 0) {
     *     console.log(`Key expires in ${ttl} seconds`);
     * }
     * ```
     */
    public async GetTTL(key: string, category?: string): Promise<number | null> {
        const cat = category ?? DEFAULT_CATEGORY;
        if (this.isReadBlocked(cat, key)) {
            return null;
        }
        try {
            const redisKey = this.buildKey(key, cat);
            return await this._client.ttl(redisKey);
        } catch (err) {
            if (this._enableLogging) {
                LogError(`Redis GetTTL failed for key "${key}": ${(err as Error).message}`);
            }
            return null;
        }
    }

    /**
     * Pings the Redis server to verify connectivity.
     *
     * Useful for health checks and connection validation.
     *
     * @returns `true` if the server responds with `PONG`, `false` otherwise
     *
     * @example
     * ```typescript
     * const healthy = await provider.Ping();
     * if (!healthy) {
     *     console.error('Redis is unreachable');
     * }
     * ```
     */
    public async Ping(): Promise<boolean> {
        try {
            const result = await this._client.ping();
            return result === 'PONG';
        } catch {
            return false;
        }
    }

    /**
     * Gets the key prefix used for this Redis keyspace (without trailing colon).
     */
    public get KeyPrefix(): string {
        return this._keyPrefix;
    }

    /**
     * Exposes the underlying Redis client for direct command execution.
     */
    public get RawClient(): Redis {
        return this._client;
    }

    /**
     * Ensures a cluster-wide epoch UUID exists in Redis across all replicas sharing this keyspace.
     */
    public async EnsureClusterEpochId(epochKeySuffix?: string): Promise<string> {
        const epochKey = `${this._keyPrefix}:${epochKeySuffix ?? '__invalidation_epoch__'}`;
        if (this.shouldFailFast) {
            return randomUUID();
        }
        const newUuid = randomUUID();
        try {
            const res = await this._client.eval(ENSURE_CLUSTER_EPOCH_SCRIPT, 1, epochKey, newUuid);
            if (typeof res === 'string' && res.length > 0) {
                return res;
            }
        } catch {
            // Graceful fallback to SET NX + GET if eval fails or is not supported
            try {
                await this._client.set(epochKey, newUuid, 'NX');
                const existing = await this._client.get(epochKey);
                if (existing) return existing;
            } catch {
                // ignore
            }
        }
        return newUuid;
    }

    /**
     * Atomically increments sequence key and appends an entry to a Redis stream with sequence ID.
     */
    public async AppendSequencedStreamEntry(
        seqKeySuffix: string,
        streamKeySuffix: string,
        maxLen: number,
        payloadJson: string
    ): Promise<number> {
        const seqKey = `${this._keyPrefix}:${seqKeySuffix}`;
        const streamKey = `${this._keyPrefix}:${streamKeySuffix}`;

        try {
            const res = await this._client.eval(
                APPEND_SEQUENCED_STREAM_SCRIPT,
                2,
                seqKey,
                streamKey,
                String(maxLen),
                payloadJson
            );
            if (typeof res === 'number') {
                return res;
            }
            if (typeof res === 'string') {
                const parsed = parseInt(res, 10);
                if (!isNaN(parsed)) return parsed;
            }
        } catch {
            // Fallback if eval fails
        }

        const seq = await this._client.incr(seqKey);
        const clientWithStreams = this._client as unknown as {
            xadd?: (key: string, ...args: (string | number)[]) => Promise<string>;
        };
        if (typeof clientWithStreams.xadd === 'function') {
            await clientWithStreams.xadd(streamKey, 'MAXLEN', '~', maxLen, `${seq}-0`, 'seq', String(seq), 'payload', payloadJson);
        }
        return Number(seq);
    }

    /**
     * Reads sequenced stream entries since a given sequence ID.
     */
    public async ReadSequencedStreamSince(
        streamKeySuffix: string,
        sinceSequence: number,
        maxCount?: number
    ): Promise<{ CurrentSequence: number; Entries: Array<{ Sequence: number; PayloadJson: string }> }> {
        const streamKey = `${this._keyPrefix}:${streamKeySuffix}`;
        const count = maxCount ?? 5000;
        const clientWithStreams = this._client as unknown as {
            xrange?: (key: string, start: string, end: string, countFlag?: string, countVal?: number) => Promise<unknown[]>;
            xrevrange?: (key: string, end: string, start: string, countFlag?: string, countVal?: number) => Promise<unknown[]>;
        };

        if (typeof clientWithStreams.xrange !== 'function') {
            return { CurrentSequence: sinceSequence, Entries: [] };
        }

        try {
            let currentSequence = sinceSequence;
            if (typeof clientWithStreams.xrevrange === 'function') {
                const tail = await clientWithStreams.xrevrange(streamKey, '+', '-', 'COUNT', 1);
                if (Array.isArray(tail) && tail.length > 0) {
                    const tailTuple = tail[0] as [string, unknown];
                    const tailSeq = this.parseStreamEntrySeq(tailTuple);
                    if (tailSeq !== null) {
                        currentSequence = Math.max(currentSequence, tailSeq);
                    }
                }
            }

            const startId = `${sinceSequence + 1}-0`;
            const rawEntries = await clientWithStreams.xrange(streamKey, startId, '+', 'COUNT', count);
            const entries: Array<{ Sequence: number; PayloadJson: string }> = [];

            if (Array.isArray(rawEntries)) {
                for (const item of rawEntries) {
                    const tuple = item as [string, unknown];
                    const seq = this.parseStreamEntrySeq(tuple);
                    const payload = this.parseStreamEntryPayload(tuple);
                    if (seq !== null) {
                        entries.push({ Sequence: seq, PayloadJson: payload });
                        currentSequence = Math.max(currentSequence, seq);
                    }
                }
            }

            return { CurrentSequence: currentSequence, Entries: entries };
        } catch (err) {
            if (this._enableLogging) {
                LogError(`Redis ReadSequencedStreamSince failed for stream "${streamKey}": ${(err as Error).message}`);
            }
            return { CurrentSequence: sinceSequence, Entries: [] };
        }
    }

    private parseStreamEntrySeq(tuple: [string, unknown]): number | null {
        if (!tuple) return null;
        const [id, rawFields] = tuple;
        if (Array.isArray(rawFields)) {
            for (let i = 0; i < rawFields.length; i += 2) {
                if (rawFields[i] === 'seq') {
                    const parsed = parseInt(String(rawFields[i + 1]), 10);
                    if (!isNaN(parsed)) return parsed;
                }
            }
        } else if (typeof rawFields === 'object' && rawFields !== null) {
            const record = rawFields as Record<string, unknown>;
            if (record.seq !== undefined) {
                const parsed = parseInt(String(record.seq), 10);
                if (!isNaN(parsed)) return parsed;
            }
        }
        if (typeof id === 'string') {
            const dashIdx = id.indexOf('-');
            const idPrefix = dashIdx >= 0 ? id.substring(0, dashIdx) : id;
            const parsed = parseInt(idPrefix, 10);
            if (!isNaN(parsed)) return parsed;
        }
        return null;
    }

    private parseStreamEntryPayload(tuple: [string, unknown]): string {
        if (!tuple) return '';
        const [, rawFields] = tuple;
        if (Array.isArray(rawFields)) {
            for (let i = 0; i < rawFields.length; i += 2) {
                if (rawFields[i] === 'payload') {
                    return String(rawFields[i + 1]);
                }
            }
        } else if (typeof rawFields === 'object' && rawFields !== null) {
            const record = rawFields as Record<string, unknown>;
            if (record.payload !== undefined) {
                return String(record.payload);
            }
        }
        return '';
    }

    /**
     * Applies a row delta (upserts and deletes) to a RunView HASH slot atomically in Redis.
     */
    public async ApplyRunViewRowDelta<T = unknown>(
        fingerprint: string,
        deltaPayloadJson: string,
        updatedSlotValue: T,
        options?: ExtendedWriteOptions
    ): Promise<boolean> {
        if (!this._config.useHashForRunViewSlots || typeof (this._client as unknown as { hset?: unknown }).hset !== 'function') {
            return false;
        }
        if (this.shouldFailFast) {
            this.recordDirtyKey('RunViewCache', fingerprint);
            return false;
        }

        let delta: CacheRowDeltaPayload;
        try {
            delta = JSON.parse(deltaPayloadJson) as CacheRowDeltaPayload;
        } catch {
            return false;
        }

        const pkFields = delta.primaryKeyFields;
        if (!Array.isArray(pkFields) || pkFields.length === 0) {
            return false;
        }

        const delKeys: string[] = [];
        if (Array.isArray(delta.deletedPrimaryKeys)) {
            for (const pkRec of delta.deletedPrimaryKeys) {
                const comp = pkFields.map(f => NormalizeUUID(String(pkRec[f]))).join('\u001f');
                delKeys.push(`r:${comp}`);
            }
        }

        const upserts: Array<{ k: string; v: string }> = [];
        if (Array.isArray(delta.upsertedRows)) {
            for (const row of delta.upsertedRows) {
                const comp = pkFields.map(f => NormalizeUUID(String(row[f]))).join('\u001f');
                upserts.push({ k: `r:${comp}`, v: JSON.stringify(row) });
            }
        }

        const metaUpdates: Record<string, unknown> = {
            maxUpdatedAt: delta.maxUpdatedAt,
            lastVerifiedAt: Date.now(),
            totalRowCount: delta.totalRowCount,
        };
        if (delta.schemaHash !== undefined) {
            metaUpdates.schemaHash = delta.schemaHash;
        }

        const { ttlSeconds, group } = this.resolveWriteOptions(options, 'RunViewCache');
        const luaPayload = JSON.stringify({
            delKeys,
            upserts,
            rowCount: delta.rowCount,
            metaUpdates,
        });

        const cat = 'RunViewCache';
        const redisKey = this.buildKey(fingerprint, cat);

        try {
            const res = await this._client.eval(
                APPLY_RUNVIEW_ROW_DELTA_SCRIPT,
                1,
                redisKey,
                luaPayload,
                String(ttlSeconds)
            );

            // 0 means incompatible, 1 is patchable, 2 committed a shorter lease.
            if (res !== 1 && res !== 2) return false;
            this._seenCategories.add(cat);
            this.clearDirtyKey(cat, fingerprint);
            if (group) await this.registerRunViewGroup(fingerprint, group, ttlSeconds);
            if (res === 2) this.publishChange(fingerprint, cat, 'set', JSON.stringify(updatedSlotValue));
            else this.publishChange(fingerprint, cat, 'row_delta', deltaPayloadJson);
            return true;
        } catch (err) {
            if (!this.isEvalPermissionError(err)) {
                this.recordDirtyKey('RunViewCache', fingerprint);
            }
            if (this._enableLogging) {
                LogError(`Redis ApplyRunViewRowDelta failed for "${fingerprint}": ${(err as Error).message}`);
            }
            return false;
        }
    }

    /** A failed secondary index update must not suppress notification of a committed slot. */
    private async registerRunViewGroup(key: string, group: string, ttlSeconds: number): Promise<void> {
        try {
            const index = this.buildGroupSetKey('RunViewCache', group);
            await this._client.eval(ADD_TO_GROUP_SCRIPT, 1, index, key, ttlSeconds);
        } catch (error) {
            if (this._enableLogging) {
                LogError(`Redis RunView group registration failed for "${key}": ${(error as Error).message}`);
            }
        }
    }

    private canStoreAsRunViewHash(value: unknown, options?: number | ExtendedWriteOptions): boolean {
        if (typeof value !== 'object' || value === null) {
            return false;
        }
        const envelope = value as Record<string, unknown>;
        if (!Array.isArray(envelope.results)) {
            return false;
        }
        const results = envelope.results;
        const writeOpts = typeof options === 'object' && options !== null ? options : undefined;
        let pkFields: string[] | undefined = writeOpts?.PrimaryKeyFields && writeOpts.PrimaryKeyFields.length > 0 ? writeOpts.PrimaryKeyFields : undefined;
        if (!pkFields) {
            if (results.length > 0) {
                const allHaveId = results.every(r => typeof r === 'object' && r !== null && (r as Record<string, unknown>)['ID'] !== undefined && (r as Record<string, unknown>)['ID'] !== null);
                if (allHaveId) {
                    pkFields = ['ID'];
                }
            }
        }
        if (!pkFields || pkFields.length === 0) {
            return false;
        }
        return results.every(row => {
            if (typeof row !== 'object' || row === null) return false;
            const rec = row as Record<string, unknown>;
            return pkFields!.every(f => rec[f] !== undefined && rec[f] !== null);
        });
    }

    private async setRunViewHashItem<T>(key: string, value: T, options?: number | ExtendedWriteOptions): Promise<void> {
        try {
            const cat = 'RunViewCache';
            const redisKey = this.buildKey(key, cat);
            const envelope = value as Record<string, unknown>;
            const results = envelope.results as Array<Record<string, unknown>>;
            const writeOpts = typeof options === 'object' && options !== null ? options : undefined;
            const pkFields: string[] = writeOpts?.PrimaryKeyFields && writeOpts.PrimaryKeyFields.length > 0 ? writeOpts.PrimaryKeyFields : ['ID'];

            const rowOrder: string[] = [];
            const rowFieldPairs: string[] = [];
            for (const row of results) {
                const compositePk = pkFields.map(f => NormalizeUUID(String(row[f]))).join('\u001f');
                const rowKey = `r:${compositePk}`;
                rowOrder.push(rowKey);
                rowFieldPairs.push(rowKey, JSON.stringify(row));
            }

            // Legacy UUID normalization and composite delimiters can collapse
            // distinct text keys. Preserve the result in the existing string format.
            if (new Set(rowOrder).size !== rowOrder.length) {
                // Peers cannot safely apply a compact delta to colliding fields either.
                const fullWrite = writeOpts ? { ...writeOpts, pubSubAction: 'set' as const } : options;
                return this.setStringItem(key, value, cat, fullWrite);
            }

            const meta: Record<string, unknown> = {
                v: 1,
                primaryKeyFields: pkFields,
                rowOrder,
                maxUpdatedAt: envelope.maxUpdatedAt ?? '',
            };
            if (envelope.cachedAt !== undefined) meta.cachedAt = envelope.cachedAt;
            if (envelope.lastVerifiedAt !== undefined) meta.lastVerifiedAt = envelope.lastVerifiedAt;
            if (envelope.totalRowCount !== undefined) meta.totalRowCount = envelope.totalRowCount;
            if (envelope.schemaHash !== undefined) meta.schemaHash = envelope.schemaHash;
            if (envelope.schemaStamp !== undefined) meta.schemaStamp = envelope.schemaStamp;
            if (envelope.providerInternalScaffolding !== undefined) meta.providerInternalScaffolding = envelope.providerInternalScaffolding;
            if (envelope.aggregates !== undefined) meta.aggregates = envelope.aggregates;
            else if (envelope.aggregateResults !== undefined) meta.aggregates = envelope.aggregateResults;

            const metaJson = JSON.stringify(meta);
            const { ttlSeconds, group } = this.resolveWriteOptions(options, cat);

            const compact = writeOpts?.pubSubAction === 'row_delta' && typeof writeOpts.pubSubData === 'string' ? writeOpts.pubSubData : null;
            const rowDeltaPayload = await this.writeRunViewSnapshot(key, ttlSeconds, group, compact, 'hash', tx => {
                tx.del(redisKey);
                const chunkSize = 1000 * 2; // up to 1,000 field/value pairs per HSET
                tx.hset(redisKey, '__meta__', metaJson, ...rowFieldPairs.slice(0, chunkSize));
                for (let i = chunkSize; i < rowFieldPairs.length; i += chunkSize) {
                    tx.hset(redisKey, ...rowFieldPairs.slice(i, i + chunkSize));
                }
                if (ttlSeconds > 0) tx.expire(redisKey, ttlSeconds);
            });
            const pubAction: CacheChangedEvent['Action'] = rowDeltaPayload !== null ? 'row_delta' : 'set';
            const pubPayload = rowDeltaPayload ?? JSON.stringify(value);
            this._seenCategories.add(cat);
            this.clearDirtyKey(cat, key);
            this.publishChange(key, cat, pubAction, pubPayload);
        } catch (err) {
            this.recordDirtyKey('RunViewCache', key);
            if (this._enableLogging) {
                LogError(`Redis SetItem (Hash) failed for key "${key}": ${(err as Error).message}`);
            }
        }
    }

    /**
     * Keep the hash replacement atomic across chunks. When a full write requests
     * a compact event, compare the prior lease inside the same transaction.
     * A peer with a longer lease needs a full invalidation instead of a patch.
     */
    private async writeRunViewSnapshot(
        key: string, ttlSeconds: number, group: string | undefined, compact: string | null,
        format: 'hash' | 'string', enqueue: (tx: ChainableCommander) => void
    ): Promise<string | null> {
        const check = compact !== null && ttlSeconds > 0 && this._enablePubSub && this.publishModeFor('RunViewCache') === 'full';
        const probe = check && !this._leaseProbeDenied;
        const tx = format === 'hash' || probe ? this._client.multi() : this._client.pipeline();
        if (probe) tx.pttl(this.buildKey(key, 'RunViewCache'));
        enqueue(tx);
        // Group keys can belong to a different cluster master. On standalone
        // Redis the same connection queues registration after EXEC in one trip.
        const register = () => group && this.registerRunViewGroup(key, group, ttlSeconds);
        try {
            const [replies] = await Promise.all([tx.exec(), this._client.isCluster ? null : register()]);
            if (!replies) throw new Error('Redis transaction aborted');
            for (const [error] of replies) if (error) throw error;
            if (this._client.isCluster) await register();
            if (!check) return compact;
            const previous = probe ? replies[0][1] : null;
            // A missing key (-2) can still have an unexpired copy on a peer.
            return typeof previous === 'number' && previous >= 0 && previous <= ttlSeconds * 1000 ? compact : null;
        } catch (error) {
            // An ACL can reject PTTL while queuing MULTI. Redis aborts that
            // transaction. Retry without a probe and always invalidate in full.
            if (!probe || !this.leaseProbeDenied(error)) throw error;
            this._leaseProbeDenied = true;
            return this.writeRunViewSnapshot(key, ttlSeconds, group, null, format, enqueue);
        }
    }

    private leaseProbeDenied(error: unknown): boolean {
        if (!(error instanceof Error)) return false;
        if (/NOPERM|no permissions|unknown command.*(pttl|multi)/i.test(error.message)) return true;
        return 'previousErrors' in error && Array.isArray(error.previousErrors) &&
            error.previousErrors.some(cause => this.leaseProbeDenied(cause));
    }

    private readsRunViewHashes(category: string): boolean {
        return category === 'RunViewCache' && this._config.useHashForRunViewSlots === true;
    }

    private async readSlots<T>(keys: string[], category: string, deadlines?: SlotDeadlines): Promise<Map<string, T | null>> {
        const hash = this.readsRunViewHashes(category);
        const redisKeys = keys.map(key => this.buildKey(key, category));
        // Start the clock BEFORE the round trip. Network and decoding delays must
        // consume the remaining lease, never extend it.
        const started = Date.now();
        const slots: DecodedSlot<T>[] = [];
        let active = true;
        const decode = (index: number, reply: SlotReply) => {
            if (active) slots[index] = this.decodeSlot<T>(reply, hash, started);
        };
        const result = new Map<string, T | null>();
        try {
            const replies = await this.withReadTimeout('slot read',
                this.fetchSlotReplies(redisKeys, hash, decode, () => active));
            for (const [index, key] of keys.entries()) {
                const slot = slots[index] ?? this.decodeSlot<T>(replies[index], hash, started);
                if (slot.Deadline !== undefined) deadlines?.set(key, slot.Deadline);
                result.set(key, slot.Value);
            }
            return result;
        } finally {
            // Neither retry nor decode late replies after a timeout.
            active = false;
            slots.length = 0;
        }
    }

    private decodeSlot<T>(reply: SlotReply, hash: boolean, started: number): DecodedSlot<T> {
        if (!Array.isArray(reply)) return { Value: null };
        const [kind, data, pttl] = reply;
        if (pttl === -2 || pttl === 0) return { Value: null };
        try {
            const value = kind === 's' && typeof data === 'string' ? JSON.parse(data) as T :
                kind === 'h' && hash ? this.reconstructRunViewFromHash<T>(data) : null;
            const deadline = pttl === -1 ? null : Number.isSafeInteger(pttl) && pttl > 0 ? started + pttl : undefined;
            return { Value: value, Deadline: deadline };
        } catch {
            return { Value: null };
        }
    }

    private evalSlot(key: string): Promise<SlotReply> {
        return this._client.eval(READ_SLOT_SCRIPT, 1, key).catch(error => this.slotReadFailed(error));
    }

    private async fetchSlotReplies(
        redisKeys: string[], hash: boolean, decode: (index: number, reply: SlotReply) => void, active: () => boolean
    ): Promise<SlotReply[]> {
        if (this._slotScriptsUnavailable) {
            return Promise.all(redisKeys.map(key => this.readWithoutPromotion(key, hash)));
        }
        // A cluster pipeline cannot span masters. Dispatch independent single-key commands.
        if (redisKeys.length === 1 || this._client.isCluster) {
            return Promise.all(redisKeys.map(key => this.evalSlot(key)));
        }

        // Load once per pipeline. A fresh socket, failover or script flush between
        // batches then costs no additional trip. Each key still has an atomic PTTL.
        const pipeline = this._client.pipeline();
        const useDigest = !this._slotDigestUnavailable && typeof pipeline.evalsha === 'function';
        for (const [index, key] of redisKeys.entries()) {
            // Overlap parsing earlier replies with receiving the tail of a large batch.
            const onReply = (error: Error | null | undefined, reply?: SlotReply) => {
                if (!error) decode(index, reply);
            };
            if (index && useDigest) pipeline.evalsha(READ_SLOT_SHA, 1, key, onReply);
            else pipeline.eval(READ_SLOT_SCRIPT, 1, key, onReply);
        }
        const replies = await pipeline.exec();
        if (!replies || !active()) return [];
        const values: SlotReply[] = [];
        const retries: Promise<void>[] = [];
        for (const [index, [error, reply]] of replies.entries()) {
            if (!error) {
                values[index] = reply;
            } else if (index && useDigest && this.retrySlotBySource(error) && !this.shouldFailFast && !this._slotScriptsUnavailable) {
                retries.push(this.evalSlot(redisKeys[index]).then(value => { values[index] = value; }));
            } else {
                values[index] = this.slotReadFailed(error);
            }
        }
        if (retries.length) await Promise.all(retries);
        return values;
    }

    private retrySlotBySource(error: Error): boolean {
        if (/^NOSCRIPT/i.test(error.message)) return true;
        if (!/NOPERM|no permissions|unknown command/i.test(error.message)) return false;
        this._slotDigestUnavailable = true;
        return true;
    }

    /** A command denied by configuration stays unavailable for this provider's lifetime. */
    private slotReadFailed(error: Error): null {
        if (!this._slotScriptsUnavailable && /NOPERM|no permissions|unknown command.*eval/i.test(error.message)) {
            this._slotScriptsUnavailable = true;
            if (this._enableLogging) {
                LogError('Redis slot scripts unavailable. Subsequent reads will bypass L1 promotion.');
            }
        }
        return null;
    }

    /** No atomic PTTL is available. Return the actual value for this read only. */
    private async readWithoutPromotion(key: string, hash: boolean): Promise<SlotReply> {
        const [text, fields] = await Promise.all([
            this._client.get(key).catch(() => null),
            hash ? this._client.hgetall(key).catch(() => null) : null
        ]);
        if (text !== null) return ['s', text];
        return fields ? ['h', fields] : null;
    }

    private reconstructRunViewFromHash<T>(hashData: unknown): T | null {
        if (!hashData) return null;
        const hashRecord = new Map<string, string>();
        if (Array.isArray(hashData)) {
            for (let i = 0; i < hashData.length; i += 2) {
                hashRecord.set(String(hashData[i]), String(hashData[i + 1]));
            }
        } else if (typeof hashData === 'object') {
            for (const [k, v] of Object.entries(hashData as Record<string, unknown>)) {
                hashRecord.set(k, String(v));
            }
        }

        const metaStr = hashRecord.get('__meta__');
        if (!metaStr) {
            return null;
        }

        let meta: Record<string, unknown>;
        try {
            meta = JSON.parse(metaStr) as Record<string, unknown>;
        } catch {
            return null;
        }

        if (!meta || typeof meta !== 'object') return null;
        // Lua cjson re-encodes an empty table as {} after removing the final row.
        const order = meta.rowOrder;
        const emptyTable = !Array.isArray(order) && order && typeof order === 'object' && Object.keys(order).length === 0;
        const rowOrder = Array.isArray(order) ? order : emptyTable ? [] : null;
        if (!rowOrder || rowOrder.length !== hashRecord.size - 1) return null;

        // Never promote a partial snapshot. Consume each field once to reject
        // duplicate references as well as missing, corrupt and unordered rows.
        const results: object[] = [];
        for (const rowKey of rowOrder) {
            if (typeof rowKey !== 'string' || !rowKey.startsWith('r:')) return null;
            const serialized = hashRecord.get(rowKey);
            if (!serialized) return null;
            hashRecord.delete(rowKey);
            const row: object | null = JSON.parse(serialized);
            if (row === null || typeof row !== 'object' || Array.isArray(row)) return null;
            results.push(row);
        }

        const reconstructed: Record<string, unknown> = {
            results,
            maxUpdatedAt: (meta.maxUpdatedAt as string) ?? '',
        };
        if (meta.totalRowCount !== undefined) reconstructed.totalRowCount = meta.totalRowCount;
        if (meta.schemaHash !== undefined) reconstructed.schemaHash = meta.schemaHash;
        if (meta.schemaStamp !== undefined) reconstructed.schemaStamp = meta.schemaStamp;
        if (meta.providerInternalScaffolding !== undefined) reconstructed.providerInternalScaffolding = meta.providerInternalScaffolding;
        if (meta.cachedAt !== undefined) reconstructed.cachedAt = meta.cachedAt;
        if (meta.lastVerifiedAt !== undefined) reconstructed.lastVerifiedAt = meta.lastVerifiedAt;
        if (meta.aggregates !== undefined) reconstructed.aggregateResults = meta.aggregates;
        else if (meta.aggregateResults !== undefined) reconstructed.aggregateResults = meta.aggregateResults;

        return reconstructed as T;
    }

    // ========================================================================
    // PUB/SUB — Cross-Server Cache Invalidation
    // ========================================================================

    /**
     * Starts listening for cache change events from other server instances.
     * Creates a dedicated Redis connection for pub/sub (required by Redis protocol —
     * a client in subscribe mode cannot execute other commands).
     *
     * Must be called explicitly after construction. No-op if `enablePubSub` is `false`
     * in the config. Concurrent and repeated calls share one start-up; if it fails, the
     * subscriber is discarded and the next call starts a fresh one.
     *
     * @example
     * ```typescript
     * const provider = new RedisLocalStorageProvider({
     *     url: 'redis://localhost:6379',
     *     enablePubSub: true
     * });
     * await provider.StartListening();
     *
     * // Register for change events
     * provider.OnCacheChanged((event) => {
     *     console.log(`Key "${event.CacheKey}" changed by server ${event.SourceServerId}`);
     * });
     * ```
     */
    public async StartListening(): Promise<void> {
        if (!this._enablePubSub) {
            if (this._enableLogging) {
                LogStatus('Redis pub/sub: not enabled (set enablePubSub: true in config)');
            }
            return;
        }

        if (!this._listening) {
            const listening = this.openSubscriber();
            this._listening = listening;
            listening.catch(() => {
                if (this._listening === listening) {
                    this._listening = null;
                }
            });
        }
        return this._listening;
    }

    /**
     * Creates the subscriber connection and subscribes it to the cache-invalidation channel.
     *
     * The message listener is attached before subscribing, so nothing that arrives is missed. On
     * failure the connection is closed and cleared. A retry does not depend on that —
     * {@link StartListening} resets its own in-flight promise and opens a fresh subscriber — but the
     * failed client would otherwise stay open, reconnecting in the background with unlimited retries,
     * and once it got back in it would resubscribe and deliver every invalidation a second time.
     */
    private async openSubscriber(): Promise<void> {
        const subscriber = this.createSubscriberClient();
        this._subscriber = subscriber;
        this.setupSubscriberEventHandlers();
        subscriber.on('message', (channel: string, message: string) => {
            if (channel === this._pubSubChannel) {
                this.handlePubSubMessage(message);
                return;
            }
            this.dispatchChannelMessage(channel, message);
        });

        try {
            await subscriber.subscribe(this._pubSubChannel);
        } catch (err) {
            this.discardSubscriber(subscriber);
            throw err;
        }
        if (this._enableLogging) {
            LogStatus(`Redis pub/sub: subscribed to channel "${this._pubSubChannel}"`);
        }
    }

    /** Closes a subscriber that failed to start, and clears it if it is still the current one. */
    private discardSubscriber(subscriber: Redis): void {
        subscriber.disconnect();
        if (this._subscriber === subscriber) {
            this._subscriber = null;
            this._subscriberConnected = false;
        }
    }

    /**
     * Creates the subscriber Redis client, mirroring the main client's connection config.
     * @internal
     */
    private createSubscriberClient(): Redis {
        const maxRetries = this._config.maxRetries; // undefined = retry forever, with a capped delay

        if (this._config.url) {
            return new Redis(this._config.url, {
                maxRetriesPerRequest: null,
                retryStrategy: (times: number) => this.retryStrategy(times, maxRetries),
                lazyConnect: false,
                ...this._config.options,
            });
        }

        return new Redis({
            host: 'localhost',
            port: 6379,
            maxRetriesPerRequest: null,
            retryStrategy: (times: number) => this.retryStrategy(times, maxRetries),
            lazyConnect: false,
            ...this._config.options,
        });
    }

    /**
     * Sets up event handlers on the subscriber client for logging.
     * @internal
     */
    private setupSubscriberEventHandlers(): void {
        if (!this._subscriber) return;

        this._subscriber.on('connect', () => {
            const wasDown = this._subscriberHasEverConnected && !this._subscriberConnected;
            this._subscriberConnected = true;
            this._subscriberHasEverConnected = true;
            if (this._enableLogging) {
                LogStatus('Redis pub/sub subscriber: connected');
            }
            if (wasDown) {
                this._subscriberNeedsReconcile = true;
                void this.reconcileAfterReconnect();
            }
        });

        this._subscriber.on('ready', () => {
            if (!this._subscriberNeedsReconcile) {
                return;
            }
            this._subscriberNeedsReconcile = false;
            void this.confirmSubscriptionAndReconcile();
        });

        this._subscriber.on('close', () => {
            const wasUp = this._subscriberConnected;
            this._subscriberConnected = false;
            if (this._subscriberHasEverConnected) {
                this._peerEvents = 'down';
                this._subscriberNeedsReconcile = true;
                if (!this._hadDisconnectSinceLastReconcile) {
                    this._localFlushSentForOutage = false;
                }
                this._hadDisconnectSinceLastReconcile = true;
            }
            if (wasUp) {
                LogError('[Redis] pub/sub subscriber disconnected — invalidations from other servers are not arriving');
            }
        });

        this._subscriber.on('error', (err: Error) => {
            if (this._enableLogging) {
                LogError(`Redis pub/sub subscriber: ${err.message}`);
            }
        });
    }

    /**
     * Handles an incoming pub/sub message. Parses the {@link CacheChangedEvent},
     * filters out self-originated events, and emits to local listeners.
     * @internal
     */
    private handlePubSubMessage(message: string): void {
        try {
            const event: CacheChangedEvent = JSON.parse(message);

            // Before the self-filter below: any event reaching this subscriber shows how far the
            // shared counter has advanced, regardless of who published it.
            this.noteEpochSeen(event.Epoch, 'received');

            // Skip events from this server instance
            if (event.SourceServerId === MJGlobal.Instance.ProcessUUID) {
                return;
            }

            if (this._enableLogging) {
                const sourceShort = event.SourceServerId ? event.SourceServerId.substring(0, 8) : 'unknown';
                LogStatus(`Redis pub/sub: received ${event.Action} event for key "${event.CacheKey}" from server ${sourceShort}`);
            }

            // Emit to local listeners
            this._eventEmitter.emit('cacheChanged', event);
        } catch (err) {
            if (this._enableLogging) {
                LogError(`Redis pub/sub: failed to parse message: ${(err as Error).message}`);
            }
        }
    }

    /**
     * Publishes a cache change event to Redis pub/sub. Called internally by
     * `SetItem`, `Remove`, and `ClearCategory`. No-op if pub/sub is disabled.
     *
     * @param cacheKey - The cache key that changed
     * @param category - The storage category
     * @param action - What happened ('set', 'removed', 'category_cleared')
     * @param data - The new value (only for 'set' actions)
     * @internal
     */
    private publishChange(
        cacheKey: string,
        category: string,
        action: CacheChangedEvent['Action'],
        data?: string
    ): void {
        if (!this._enablePubSub) {
            return;
        }
        const mode = action === 'category_cleared' ? 'full' : this.publishModeFor(category);
        if (mode === 'none') {
            return;
        }
        let effectiveAction: CacheChangedEvent['Action'] = action;
        if (mode === 'notice') {
            data = undefined;
            if (effectiveAction === 'row_delta') {
                effectiveAction = 'set';
            }
        }

        const event: CacheChangedEvent = {
            CacheKey: cacheKey,
            Category: category,
            Action: effectiveAction,
            Timestamp: Date.now(),
            SourceServerId: MJGlobal.Instance.ProcessUUID,
            Data: data,
        };

        // Bump the shared epoch, then publish carrying its new value. The counter lives here
        // because every PUBLISHED mutation routes through this method. A category whose publish mode
        // is 'none' returns above without bumping it, and correctly: the epoch tells a reconnecting
        // process whether it missed an EVENT, and no process ever receives one for such a category,
        // so there is nothing to miss. A write made while disconnected is recorded separately, before
        // this method is reached (see recordDirtyKey). INCR has to precede PUBLISH so
        // the payload can carry the result, which costs a second round trip — off the caller's path,
        // since this method is fire-and-forget.
        this._client.incr(this.buildEpochKey()).then((epoch) => {
            this.noteEpochSeen(epoch, 'ownWrite');
            event.Epoch = epoch;
            return this._client.publish(this._pubSubChannel, JSON.stringify(event));
        }).then(() => {
            if (this._enableLogging) {
                LogStatus(`Redis pub/sub: published ${action} event for key "${cacheKey}" on channel "${this._pubSubChannel}"`);
            }
        }).catch((err) => {
            // Nobody heard this change, so replay it: the entry is deleted and peers are told again.
            // A user that may not publish never can, and deleting its entries would disable the cache.
            if (!this.isPermissionError(err)) {
                if (action === 'category_cleared') {
                    this.recordDirtyCategory(category);
                } else {
                    this.recordDirtyKey(category, cacheKey);
                }
            }
            if (this._enableLogging) {
                LogError(`Redis pub/sub publish failed: ${(err as Error).message}`);
            }
        });
    }

    /** The configured publish mode for a category. @internal */
    private publishModeFor(category: string): CachePublishMode {
        return this._config.publishModes?.[category] ?? this._config.defaultPublishMode ?? 'full';
    }

    /**
     * Publishes an arbitrary message on a named channel. Fire-and-forget: the promise is not
     * awaited and a failure is logged rather than raised, so a caller on a hot path is never
     * blocked or broken by the message bus. Does nothing when pub/sub is disabled.
     *
     * Use {@link PublishMessageAndWait} when the caller needs to know whether the message went out.
     *
     * The channel is namespaced with the provider's key prefix, so several applications can share
     * one Redis without hearing each other.
     *
     * @param channel Logical channel name (unprefixed).
     * @param payload Message body. Serialize before calling — this layer is shape-agnostic.
     * @throws If `channel` is the name reserved for cache invalidation.
     */
    public PublishMessage(channel: string, payload: string): void {
        const fullChannel = this.qualifyChannel(channel);
        if (!this._enablePubSub) {
            return;
        }
        if (this.shouldFailFast) {
            return; // nobody can hear it; fire-and-forget callers already accept a lost message
        }
        this._client.publish(fullChannel, payload).catch((err) => {
            if (this._enableLogging) {
                LogError(`Redis pub/sub publish failed on "${fullChannel}": ${(err as Error).message}`);
            }
        });
    }

    /**
     * Publishes a message on a named channel and waits for Redis to accept it.
     *
     * Use this instead of {@link PublishMessage} when the caller must report honestly whether the
     * message went out — for example, telling a user whether a cancellation reached the server
     * running their request.
     *
     * While the connection is down the publish waits for it to come back rather than failing, so a
     * caller that needs a deadline should race it against a timeout.
     *
     * @param channel Logical channel name (unprefixed), namespaced as in {@link PublishMessage}.
     * @param payload Message body. Serialize before calling — this layer is shape-agnostic.
     * @returns The number of subscribers that received the message, across every process sharing
     *          the Redis — including this one, if it subscribes to the same channel. Zero means the
     *          message was published but nobody was listening.
     * @throws If pub/sub is disabled, if `channel` is reserved, or if Redis rejects the publish.
     */
    public async PublishMessageAndWait(channel: string, payload: string): Promise<number> {
        const fullChannel = this.qualifyChannel(channel);
        if (!this._enablePubSub) {
            throw new Error(`Redis pub/sub: cannot publish on "${channel}" — the provider was created without enablePubSub`);
        }
        if (this.shouldFailFast) {
            return 0; // the truthful receiver count while Redis is unreachable
        }
        return this._client.publish(fullChannel, payload);
    }

    /**
     * Registers a handler for messages on a named channel, starting the subscriber if needed.
     *
     * When pub/sub is disabled this registers nothing and returns an inert unsubscribe; check
     * {@link IsPubSubEnabled} to tell that apart from a live subscription.
     *
     * No echo suppression happens here — this layer does not know the payload shape. A publisher
     * that needs it must stamp its own origin on the message and check it in the handler.
     *
     * Redis does not replay messages, so anything published while the subscriber is disconnected
     * is never delivered.
     *
     * @param channel Logical channel name (unprefixed), namespaced as in {@link PublishMessage}.
     * @param handler Called with each message body. May be async.
     * @returns A function that removes this handler. When the last handler on a channel is
     *          removed, the provider unsubscribes from it in Redis.
     * @throws If `channel` is reserved, or if Redis rejects the subscribe.
     */
    public async SubscribeToChannel(channel: string, handler: ChannelMessageHandler): Promise<() => void> {
        const fullChannel = this.qualifyChannel(channel);
        if (!this._enablePubSub) {
            return () => undefined;
        }
        if (this.shouldFailFast) {
            // The SUBSCRIBE would queue and never settle. Fail loudly instead, so the caller can
            // degrade and say so rather than await forever.
            throw new Error(`Redis is unreachable; cannot subscribe to "${channel}" until it reconnects`);
        }

        await this.StartListening();
        for (;;) {
            const existing = this._channelHandlers.get(fullChannel);
            if (existing) {
                existing.add(handler);
                return () => this.removeChannelHandler(fullChannel, existing, handler);
            }
            const handlers = await this.channelHandlersFor(fullChannel);
            if (this._channelHandlers.get(fullChannel) === handlers) {
                handlers.add(handler);
                return () => this.removeChannelHandler(fullChannel, handlers, handler);
            }
            if (this.shouldFailFast) {
                throw new Error(`Redis is unreachable; cannot subscribe to "${channel}" until it reconnects`);
            }
        }
    }

    /** Whether the provider was created with `enablePubSub`. When false, the channel methods do nothing. */
    public get IsPubSubEnabled(): boolean {
        return this._enablePubSub;
    }

    /**
     * The handler set for a channel, subscribing first when no caller has yet.
     *
     * Callers that arrive while a subscribe is in flight wait on that same subscribe. Each one
     * starting its own would publish its own handler set, and the last to finish would replace
     * the others' sets, so their handlers would never receive a message.
     */
    private channelHandlersFor(fullChannel: string): Promise<Set<ChannelMessageHandler>> {
        const existing = this._channelHandlers.get(fullChannel);
        if (existing) {
            return Promise.resolve(existing);
        }
        const pending = this._pendingChannelSubscribes.get(fullChannel);
        if (pending) {
            return pending;
        }
        const subscribing = this.subscribeChannel(fullChannel).finally(() => {
            if (this._pendingChannelSubscribes.get(fullChannel) === subscribing) {
                this._pendingChannelSubscribes.delete(fullChannel);
            }
        });
        this._pendingChannelSubscribes.set(fullChannel, subscribing);
        return subscribing;
    }

    /**
     * Subscribes to a channel and publishes its handler set.
     *
     * The set is registered only once the subscribe has succeeded. A map entry published ahead of
     * the await would survive a rejection, and every later caller reads that entry as proof the
     * channel is subscribed — registering handlers against a channel Redis is not listening on,
     * with nothing surfaced.
     */
    private async subscribeChannel(fullChannel: string): Promise<Set<ChannelMessageHandler>> {
        const subscriber = this._subscriber;
        if (!subscriber) {
            throw new Error(`Redis pub/sub: cannot subscribe to "${fullChannel}" — the subscriber is not running`);
        }
        await subscriber.subscribe(fullChannel);
        if (this._subscriber !== subscriber) {
            throw new Error(`Redis pub/sub: cannot subscribe to "${fullChannel}" — the subscriber is not running`);
        }
        const handlers = new Set<ChannelMessageHandler>();
        this._channelHandlers.set(fullChannel, handlers);
        if (this._enableLogging) {
            LogStatus(`Redis pub/sub: subscribed to channel "${fullChannel}"`);
        }
        return handlers;
    }

    /**
     * Removes one handler, and unsubscribes the channel in Redis when it was the last.
     *
     * Safe to call more than once. A handler set that is no longer the channel's current one
     * belongs to a subscription already released, so it never triggers a second unsubscribe. A
     * subscribe that arrives while the unsubscribe is in flight is queued behind it on the same
     * connection, so the channel ends up subscribed.
     */
    private removeChannelHandler(fullChannel: string, handlers: Set<ChannelMessageHandler>, handler: ChannelMessageHandler): void {
        if (!handlers.delete(handler) || handlers.size > 0) {
            return;
        }
        if (this._channelHandlers.get(fullChannel) !== handlers) {
            return;
        }
        this._channelHandlers.delete(fullChannel);
        this._subscriber?.unsubscribe(fullChannel).catch((err) => {
            if (this._enableLogging) {
                LogError(`Redis pub/sub unsubscribe failed on "${fullChannel}": ${(err as Error).message}`);
            }
        });
    }

    /** Routes an inbound message to the handlers registered for its channel. @internal */
    private dispatchChannelMessage(channel: string, message: string): void {
        const handlers = this._channelHandlers.get(channel);
        if (!handlers) {
            return;
        }
        for (const handler of handlers) {
            this.invokeChannelHandler(channel, handler, message);
        }
    }

    /**
     * Runs one handler, containing a throw or a rejected promise so the other handlers still run.
     *
     * Failures are logged even when `enableLogging` is off: that setting quiets connection noise,
     * and a failing handler is a defect in the consumer that would otherwise vanish.
     */
    private invokeChannelHandler(channel: string, handler: ChannelMessageHandler, message: string): void {
        const report = (err: unknown) => {
            LogError(`Redis pub/sub handler for "${channel}" failed: ${err instanceof Error ? err.message : String(err)}`);
        };
        try {
            const result = handler(message);
            if (result instanceof Promise) {
                result.catch(report);
            }
        } catch (err) {
            report(err);
        }
    }

    /**
     * Namespaces a channel with the provider's key prefix.
     * @throws If the result is the channel reserved for cache invalidation, where a message would
     *         be read as a cache change by every server.
     */
    private qualifyChannel(channel: string): string {
        const fullChannel = `${this._keyPrefix}:${channel}`;
        if (fullChannel === this._pubSubChannel) {
            throw new Error(`Redis pub/sub: channel "${channel}" is reserved for cache invalidation`);
        }
        return fullChannel;
    }

    /**
     * Registers a callback for cache change events from other servers.
     * The callback fires whenever another server instance modifies a cached entry
     * (via `SetItem`, `Remove`, or `ClearCategory`).
     *
     * Events from this server instance (identified by {@link MJGlobal.ProcessUUID})
     * are automatically filtered out.
     *
     * @param callback - Function invoked with the {@link CacheChangedEvent}
     * @returns A function that, when called, removes this callback registration
     *
     * @example
     * ```typescript
     * const unsubscribe = provider.OnCacheChanged((event) => {
     *     // Dispatch to LocalCacheManager for callback routing
     *     LocalCacheManager.Instance.DispatchCacheChange(event);
     * });
     *
     * // Later, on shutdown:
     * unsubscribe();
     * ```
     */
    public OnCacheChanged(callback: (event: CacheChangedEvent) => void): () => void {
        this._eventEmitter.on('cacheChanged', callback);

        return () => {
            this._eventEmitter.off('cacheChanged', callback);
        };
    }

    /**
     * Whether the pub/sub subscriber connection is currently active.
     */
    public get IsSubscriberConnected(): boolean {
        return this._subscriberConnected;
    }

    /**
     * Registers a callback for the loss of the Redis connection.
     *
     * Fires on a transition only — not on the first connect, and not again while a reconnect is
     * being retried. {@link IsConnected} reports the current state but not that it changed, so a
     * consumer wanting to degrade or report health needs this rather than a poll.
     *
     * Use this in preference to reading the log: status-level logging is suppressed when
     * `GetProductionStatus()` is true, so a deployed process says nothing when its cache client
     * dies.
     *
     * @param callback - Invoked with a short human-readable reason for the loss
     * @returns A function that removes this registration
     *
     * @example
     * ```typescript
     * const stop = provider.OnConnectionLost(reason => health.markCacheDown(reason));
     * provider.OnConnectionRestored(() => health.markCacheUp());
     * ```
     */
    public OnConnectionLost(callback: (reason: string) => void): () => void {
        this._eventEmitter.on('connectionLost', callback);
        return () => {
            this._eventEmitter.off('connectionLost', callback);
        };
    }

    /**
     * Registers a callback for the Redis connection being restored after a loss. Not fired for the
     * first connection.
     *
     * Cache correctness after the gap is handled by the provider itself; see
     * {@link OnReconciliationRequired} for the signal that local state had to be dropped.
     *
     * @param callback - Invoked when the connection comes back
     * @returns A function that removes this registration
     */
    public OnConnectionRestored(callback: () => void): () => void {
        this._eventEmitter.on('connectionRestored', callback);
        return () => {
            this._eventEmitter.off('connectionRestored', callback);
        };
    }

    /**
     * Registers a callback for the provider having concluded, after a connection gap, that local
     * cache state must be dropped.
     *
     * The standard categories are flushed by the provider itself via {@link OnCacheChanged}. Use
     * this for state those categories do not describe — an in-process engine, a derived index, a
     * memoized permission set — which would otherwise survive a reconnect while stale.
     *
     * Does not fire when nothing was invalidated anywhere during the gap.
     *
     * @param callback - Invoked when a flush is required
     * @returns A function that removes this registration
     */
    public OnReconciliationRequired(callback: () => void): () => void {
        this._eventEmitter.on('reconciliationRequired', callback);
        return () => {
            this._eventEmitter.off('reconciliationRequired', callback);
        };
    }

    /**
     * The highest fleet-wide epoch this process has observed. Exposed for diagnostics and for tests
     * that need to assert what reconciliation decided; consumers should not need it.
     */
    public get LastSeenEpoch(): number {
        return this._lastSeenEpoch;
    }

    /**
     * Reports a lost connection once per outage.
     *
     * Both routes into this are repeatable: `close` fires on every failed reconnection attempt, and an
     * exhausted retry ceiling arrives separately after one. Consumers get a single notification, and
     * the next `ready` clears the latch so the following outage reports again.
     *
     * @internal
     */
    private noteConnectionLost(reason: string): void {
        if (this._connectionLostEmitted) {
            return;
        }
        this._connectionLostEmitted = true;
        this.emitConnectionLost(reason);
    }

    /**
     * Raises the public lost-connection event and logs it.
     *
     * Uses the error channel, and is not gated behind `enableLogging`: status-level output is
     * suppressed in production and that flag is routinely turned off, either of which would leave a
     * dead cache client silent.
     *
     * @internal
     */
    private emitConnectionLost(reason: string): void {
        LogError(`[Redis] connection lost (${reason}) — cache reads will miss and writes will no-op until it returns`);
        this.safeEmit('connectionLost', reason);
    }

    /**
     * Raises the public restored-connection event and logs it, on the error channel for the same
     * reason as the loss — otherwise the logs show an outage that never ends.
     *
     * @internal
     */
    private emitConnectionRestored(): void {
        LogError('[Redis] connection restored');
        this.safeEmit('connectionRestored');
    }

    /**
     * Emits to consumer callbacks, containing each listener's errors so that neither the connection
     * handling that triggered the event nor the other listeners are affected.
     *
     * Invokes listeners individually rather than through `EventEmitter.emit`, which calls them
     * synchronously in turn: one throwing there would stop every listener after it from running at
     * all.
     *
     * @internal
     */
    private safeEmit(event: string, ...args: unknown[]): void {
        for (const listener of this._eventEmitter.rawListeners(event)) {
            try {
                (listener as (...listenerArgs: unknown[]) => void)(...args);
            } catch (err) {
                LogError(`[Redis] a ${event} listener threw: ${(err as Error).message}`);
            }
        }
    }
}
