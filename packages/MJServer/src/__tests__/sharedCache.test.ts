import 'reflect-metadata';
/**
 * Routing of shared-cache events in MJAPI: metadata notices trigger a metadata check,
 * everything reaches LocalCacheManager, and only RunView slot changes reach browsers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CacheChangedEvent, ProviderBase } from '@memberjunction/core';

// config.ts validates its configuration when it is imported; these three have no defaults.
vi.hoisted(() => {
    process.env.DB_DATABASE ??= 'unit_test';
    process.env.DB_USERNAME ??= 'unit_test';
    process.env.DB_PASSWORD ??= 'unit_test';
});

const dispatch = vi.fn();
const publish = vi.fn();
const startSweeper = vi.fn();

/** Intervals StartUserCacheChecks handed to the user cache. */
const userCacheInterval: number[] = [];
/** Reconcile intervals StartUserCacheChecks handed to the user cache. */
const userCacheReconcile: Array<number | undefined> = [];

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        CacheCategory: { RunViewCache: 'RunViewCache', RunQueryCache: 'RunQueryCache', DatasetCache: 'DatasetCache', Metadata: 'Metadata', Default: 'default' },
        LocalCacheManager: { Instance: {
            DispatchCacheChange: (e: CacheChangedEvent) => dispatch(e),
            // The metadata sweep takes a fleet lease before doing any work; grant it in tests.
            TryAcquireSharedLease: vi.fn(async () => true),
        } },
        LogStatusEx: vi.fn(),
        LogStatus: vi.fn(),
        LogError: vi.fn(),
        // config.ts registers the configured limits when it loads (for CacheSettingsSchema below).
        LimitsConfigResolver: { Instance: { RegisterMjConfigLimits: vi.fn() } },
        BaseEngineSweeper: { Instance: { Start: (ms: number) => startSweeper(ms) } },
    };
});
vi.mock('@memberjunction/redis-provider', () => ({
    ENTITY_INVALIDATION_FANOUT_CHANNEL: 'entity-cache-invalidation',
    RedisLocalStorageProvider: vi.fn(function (this: Record<string, unknown>, cfg: unknown) { this.cfg = cfg; }),
}));
vi.mock('../generic/PubSubManager.js', () => ({ PubSubManager: { Instance: { Publish: (...a: unknown[]) => publish(...a) } } }));
vi.mock('../generic/CacheInvalidationResolver.js', () => ({ CACHE_INVALIDATION_TOPIC: 'CACHE_INVALIDATION' }));
vi.mock('@memberjunction/generic-database-provider', () => ({
  UserCache: { AlsoWriteStamp: true, Instance: { StartStalenessChecks: (ms: number, reconcileMs?: number) => { userCacheInterval.push(ms); userCacheReconcile.push(reconcileMs); } } },
}));

import {
    CacheManagerConfigFromSettings, CreateSharedCacheFromEnvironment, MJAPI_PUBLISH_MODES, ResolveRedisReadTimeoutMs, ResolveSharedCacheTTLSeconds, RouteSharedCacheEvent,
    StartEngineSweeper,
    StartUserCacheChecks,
    StartMetadataSweep,
    WirePushStatusFanOut,
    WireEntityInvalidationFanOut,
    PublishEntityInvalidationToPeers,
    ResetEntityInvalidationFanOutForTests,
} from '../sharedCache.js';
import { MJGlobal } from '@memberjunction/global';
import type { PubSubEngine } from 'type-graphql';
import { PublishStatusUpdate, SetPushStatusPublishHook } from '../generic/PushStatusResolver.js';
import { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import { CacheSettingsSchema, type CacheSettingsConfig } from '../config.js';
import { CacheInvalidationBroadcastManager, RedisStreamBroadcastProvider, type BaseCacheInvalidationBroadcastProvider } from '../broadcast/index.js';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MetadataDatasetMemo } from '../resolvers/metadataDatasetMemo.js';

function settings(overrides: Partial<CacheSettingsConfig>): CacheSettingsConfig {
    return { maxMemoryMB: 150, maxPercentOfCachePerEntity: 50, maxEntryPercentOfCache: 'auto', defaultTTLSeconds: 0, evictionSweepIntervalSeconds: 300, verboseLogging: false, engineSweepIntervalSeconds: 300, userCacheLegacyStampNotice: true, ...overrides };
}

function event(overrides: Partial<CacheChangedEvent>): CacheChangedEvent {
    return { CacheKey: 'k', Category: 'RunViewCache', Action: 'set', Timestamp: 1, SourceServerId: 'peer-server', ...overrides };
}

function provider(isNotice: boolean): ProviderBase {
    return { IsMetadataChangeNotice: vi.fn(() => isNotice), HandlePeerMetadataNotice: vi.fn(() => isNotice) } as unknown as ProviderBase;
}

describe('shared cache event routing', () => {
    beforeEach(() => {
        dispatch.mockReset();
        publish.mockReset();
    });

    it('publishes RunView rows in full, metadata snapshots as notices, and nothing else', () => {
        expect(MJAPI_PUBLISH_MODES).toEqual({ RunViewCache: 'full', default: 'notice' });
    });

    it('hands a metadata notice to the provider and stops there', () => {
        const p = provider(true);
        const clearMemo = vi.spyOn(MetadataDatasetMemo.Instance, 'Clear');
        RouteSharedCacheEvent(event({ Category: 'default', CacheKey: '___MJCore_Metadata_Timestamps' }), p);
        expect(clearMemo).toHaveBeenCalledOnce();
        clearMemo.mockRestore();
        expect(p.HandlePeerMetadataNotice).toHaveBeenCalledOnce();
        expect(dispatch).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it('dispatches a RunView change and relays it to browsers as an entity invalidation', () => {
        // Pure read cache fill (Action: 'set') must dispatch locally but NOT publish to browsers
        RouteSharedCacheEvent(event({ CacheKey: 'MJ: AI Models|_|_|-1|0|_|_|imr:1', Action: 'set' }), provider(false));
        expect(dispatch).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();

        dispatch.mockClear();
        publish.mockClear();

        // Eviction / removal (Action: 'removed') dispatches locally AND relays to browsers
        RouteSharedCacheEvent(event({ CacheKey: 'MJ: AI Models|_|_|-1|0|_|_|imr:1', Action: 'removed' }), provider(false));
        expect(dispatch).toHaveBeenCalledOnce();
        expect(publish).toHaveBeenCalledWith('CACHE_INVALIDATION', expect.objectContaining({ entityName: 'MJ: AI Models', action: 'removed', primaryKeyValues: null }));
    });

    it('dispatches a RunView row_delta to LocalCacheManager while normalizing browser CACHE_INVALIDATION action to set', () => {
        const deltaEvt = event({
            CacheKey: 'MJ: AI Models|_|_|-1|0|_|_|imr:1',
            Action: 'row_delta',
            Data: JSON.stringify({ primaryKeyFields: ['ID'], upsertedRows: [{ ID: '1' }], deletedPrimaryKeys: [], rowCount: 1, maxUpdatedAt: '' }),
        });
        RouteSharedCacheEvent(deltaEvt, provider(false));
        expect(dispatch).toHaveBeenCalledWith(deltaEvt);
        expect(publish).toHaveBeenCalledWith('CACHE_INVALIDATION', expect.objectContaining({ entityName: 'MJ: AI Models', action: 'set', primaryKeyValues: null }));
    });

    it('does not relay other categories or category clears to browsers', () => {
        RouteSharedCacheEvent(event({ Category: 'default', CacheKey: '___MJCore_Metadata_AllMetadata' }), provider(false));
        RouteSharedCacheEvent(event({ Category: 'DatasetCache', CacheKey: 'ds' }), provider(false));
        RouteSharedCacheEvent(event({ Category: 'RunViewCache', CacheKey: 'RunViewCache', Action: 'category_cleared' }), provider(false));
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(publish).not.toHaveBeenCalled();
    });

    it('ignores notices that arrive before the metadata provider exists', () => {
        RouteSharedCacheEvent(event({ Category: 'default', CacheKey: '___MJCore_Metadata_Timestamps' }), undefined);
        expect(dispatch).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();
    });
});

describe('shared cache configuration', () => {
    it('builds the provider only when REDIS_URL is set, with MJAPI publish modes', () => {
        expect(CreateSharedCacheFromEnvironment(undefined, {})).toBeNull();
        const provider = CreateSharedCacheFromEnvironment(settings({ verboseLogging: true, sharedCacheTTLSeconds: 120 }),
            { REDIS_URL: 'redis://h:1', REDIS_KEY_PREFIX: 'fleet' }) as unknown as { cfg: Record<string, unknown> };
        expect(provider).toBeInstanceOf(RedisLocalStorageProvider);
        expect(provider.cfg).toMatchObject({
            url: 'redis://h:1', keyPrefix: 'fleet', defaultTTLSeconds: 120, enablePubSub: true, enableLogging: true,
            publishModes: { RunViewCache: 'full', default: 'notice' }, defaultPublishMode: 'none',
        });
    });

    it('passes a read timeout to the provider: 2000 ms by default, else config, else env', () => {
        const cfgOf = (s: CacheSettingsConfig | undefined, env: NodeJS.ProcessEnv) =>
            (CreateSharedCacheFromEnvironment(s, { REDIS_URL: 'redis://h:1', ...env }) as unknown as { cfg: Record<string, unknown> }).cfg;
        expect(cfgOf(undefined, {}).readTimeoutMs).toBe(2000);
        expect(cfgOf(settings({ redisReadTimeoutMs: 500 }), {}).readTimeoutMs).toBe(500);
        expect(cfgOf(settings({ redisReadTimeoutMs: 500 }), { REDIS_READ_TIMEOUT_MS: '0' }).readTimeoutMs).toBe(0);
    });

    it('lets REDIS_READ_TIMEOUT_MS override the configured timeout, and ignores junk', () => {
        expect(ResolveRedisReadTimeoutMs(500, { REDIS_READ_TIMEOUT_MS: '750' })).toBe(750);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(ResolveRedisReadTimeoutMs(500, { REDIS_READ_TIMEOUT_MS: '-1' })).toBe(500);
        expect(ResolveRedisReadTimeoutMs(undefined, { REDIS_READ_TIMEOUT_MS: 'fast' })).toBe(2000);
        warn.mockRestore();
    });

    it('lets REDIS_TTL_SECONDS override the configured TTL, and ignores junk', () => {
        expect(ResolveSharedCacheTTLSeconds(120, { REDIS_TTL_SECONDS: '60' })).toBe(60);
        expect(ResolveSharedCacheTTLSeconds(120, { REDIS_TTL_SECONDS: '0' })).toBe(0);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(ResolveSharedCacheTTLSeconds(120, { REDIS_TTL_SECONDS: 'soon' })).toBe(120);
        warn.mockRestore();
        expect(ResolveSharedCacheTTLSeconds(undefined, {})).toBeUndefined();
    });

    it('maps cacheSettings onto LocalCacheManager settings', () => {
        expect(CacheManagerConfigFromSettings(settings({ maxMemoryMB: 10, maxPercentOfCachePerEntity: 20, maxEntryPercentOfCache: 40, defaultTTLSeconds: 5, evictionSweepIntervalSeconds: 7, verboseLogging: true })))
            .toEqual({ maxSizeBytes: 10 * 1024 * 1024, maxPercentOfCachePerEntity: 20, maxEntryPercentOfCache: 40, defaultTTLMs: 5000, evictionSweepIntervalMs: 7000, verboseLogging: true });
        expect(CacheManagerConfigFromSettings(undefined).maxSizeBytes).toBe(150 * 1024 * 1024);
        // The per-entry ceiling reaches the cache, and an unset one is derived rather than a fixed fraction.
        expect(CacheManagerConfigFromSettings(undefined).maxEntryPercentOfCache).toBe('auto');
    });

    it('starts the engine sweep at the configured interval, off when 0', () => {
        startSweeper.mockReset();
        expect(StartEngineSweeper(settings({ engineSweepIntervalSeconds: 60 }))).toBe(60_000);
        expect(startSweeper).toHaveBeenLastCalledWith(60_000);
        expect(StartEngineSweeper(undefined)).toBe(300_000);
        expect(StartEngineSweeper(settings({ engineSweepIntervalSeconds: 0 }))).toBe(0);
        expect(startSweeper).toHaveBeenLastCalledWith(0);
    });

    it('starts the user-cache staleness check at the configured interval, off when 0', () => {
        userCacheInterval.length = 0;
        expect(StartUserCacheChecks(settings({ userCacheCheckIntervalSeconds: 60 }))).toBe(60_000);
        expect(StartUserCacheChecks(undefined)).toBe(300_000);
        expect(StartUserCacheChecks(settings({ userCacheCheckIntervalSeconds: 0 }))).toBe(0);
        expect(userCacheInterval).toEqual([60_000, 300_000, 0]);
    });

    it('passes cacheSettings.userCacheReconcileIntervalSeconds to the user cache: 6 hours by default, off when 0', () => {
        userCacheReconcile.length = 0;
        StartUserCacheChecks(settings({ userCacheReconcileIntervalSeconds: 600 }));
        StartUserCacheChecks(undefined);
        StartUserCacheChecks(settings({ userCacheReconcileIntervalSeconds: 0 }));
        expect(userCacheReconcile).toEqual([600_000, 21_600_000, 0]);
        expect(CacheSettingsSchema.parse({}).userCacheReconcileIntervalSeconds).toBe(21_600);
        expect(CacheSettingsSchema.safeParse({ userCacheReconcileIntervalSeconds: -1 }).success).toBe(false);
    });

    it('defaults cacheSettings.userCacheLegacyStampNotice to true, and accepts false', () => {
        expect(CacheSettingsSchema.parse({}).userCacheLegacyStampNotice).toBe(true);
        expect(CacheSettingsSchema.parse({ userCacheLegacyStampNotice: false }).userCacheLegacyStampNotice).toBe(false);
        expect(CacheSettingsSchema.safeParse({ userCacheLegacyStampNotice: 'no' }).success).toBe(false);
    });

    it('sets UserCache.AlsoWriteStamp from userCacheLegacyStampNotice, on when it is not configured', () => {
        StartUserCacheChecks(settings({ userCacheLegacyStampNotice: false }));
        expect(UserCache.AlsoWriteStamp).toBe(false);
        StartUserCacheChecks(settings({ userCacheLegacyStampNotice: true }));
        expect(UserCache.AlsoWriteStamp).toBe(true);
        StartUserCacheChecks(settings({ userCacheLegacyStampNotice: false }));
        StartUserCacheChecks(undefined);
        expect(UserCache.AlsoWriteStamp).toBe(true);
    });
});

/**
 * The metadata sweep is the backstop for metadata written outside MJ — and nothing else.
 *
 * Metadata staleness is otherwise event-driven: a `BaseEntity` write to a member entity schedules a
 * refresh, a peer's snapshot write publishes a notice, a CLI write clears the cache. None of those
 * fire for raw SQL, so metadata edited directly in the database is never noticed by a running
 * process.
 *
 * It must not become an unconditional poll. A recurring query prevents a serverless database from
 * pausing, and `TrustServerCacheCompletely = true` (every MJ entity, by default) states that the
 * event paths already cover the entity — so there is nothing a query could find.
 */
describe('StartMetadataSweep', () => {
    afterEach(() => {
        StartMetadataSweep(settings({ metadataSweepIntervalSeconds: 0 }), () => undefined);
        vi.useRealTimers();
    });

    it('returns the configured interval, and 0 disables it', () => {
        expect(StartMetadataSweep(settings({ metadataSweepIntervalSeconds: 45 }), () => undefined)).toBe(45_000);
        expect(StartMetadataSweep(settings({ metadataSweepIntervalSeconds: 0 }), () => undefined)).toBe(0);
    });

    it('asks the provider NOTHING when no metadata entity declares drift', async () => {
        vi.useFakeTimers();
        const sweep = vi.fn();
        const provider = {
            MetadataMembersDeclaringDrift: () => [],
            SweepMetadataAgainstDatabase: sweep,
        } as unknown as ProviderBase;

        StartMetadataSweep(settings({ metadataSweepIntervalSeconds: 10 }), () => provider);
        await vi.advanceTimersByTimeAsync(10_000 * 3 + 100);

        expect(sweep).not.toHaveBeenCalled();
    });

    it('sweeps when a metadata entity declares drift', async () => {
        vi.useFakeTimers();
        const sweep = vi.fn().mockResolvedValue({ Declared: ['MJ: Entities'], Checked: true, Refreshed: true });
        const provider = {
            MetadataMembersDeclaringDrift: () => ['MJ: Entities'],
            SweepMetadataAgainstDatabase: sweep,
        } as unknown as ProviderBase;

        StartMetadataSweep(settings({ metadataSweepIntervalSeconds: 10 }), () => provider);
        await vi.advanceTimersByTimeAsync(10_000 + 100);

        expect(sweep).toHaveBeenCalled();
    });
});

/**
 * The push-status fan-out's WIRING (MJ #4222).
 *
 * `pushStatusFanOut.test.ts` covers the pieces — what is worth replicating, that every publish is
 * stamped with the publishing instance, and every branch of `ParseReplicatedStatusUpdate`. What
 * nothing covered is the wiring that joins them to Redis, which is the code that moved into this
 * module: that a channel is actually subscribed, that inbound traffic is parsed against THIS
 * process's id and handed to `PubSubManager`, that a local publish is forwarded on the same
 * channel, and that a Redis failure degrades the feature instead of stopping the server.
 *
 * The parser and the publisher here are the real ones; mocking them would make these tests of the
 * mock rather than of the wiring.
 */
describe('push-status fan-out wiring', () => {
    /** A stand-in for the shared cache provider, capturing what the fan-out does to it. */
    class FakeSharedCache {
        public SubscribedChannel: string | undefined;
        public Published: Array<{ channel: string; payload: string }> = [];
        private inboundHandler: ((raw: string) => void) | undefined;
        constructor(private subscribeFails = false) {}

        public SubscribeToChannel = vi.fn(async (channel: string, handler: (raw: string) => void) => {
            if (this.subscribeFails) {
                throw new Error('redis is down');
            }
            this.SubscribedChannel = channel;
            this.inboundHandler = handler;
            return () => undefined;
        });

        public PublishMessage = vi.fn((channel: string, payload: string) => {
            this.Published.push({ channel, payload });
        });

        /** Simulates Redis delivering a message on the subscribed channel. */
        public Deliver(raw: string): void {
            this.inboundHandler?.(raw);
        }

        public AsProvider(): RedisLocalStorageProvider {
            return this as unknown as RedisLocalStorageProvider;
        }
    }

    /** A PubSubEngine the real publisher can publish locally on, which these tests ignore. */
    function localTopic(): PubSubEngine {
        return { publish: vi.fn(async () => undefined) } as unknown as PubSubEngine;
    }

    beforeEach(() => {
        publish.mockReset();
        SetPushStatusPublishHook(undefined);
    });
    afterEach(() => {
        SetPushStatusPublishHook(undefined);
    });

    it('subscribes to the push-status channel on the shared connection', async () => {
        const redis = new FakeSharedCache();
        await WirePushStatusFanOut(redis.AsProvider());

        expect(redis.SubscribeToChannel).toHaveBeenCalledTimes(1);
        expect(redis.SubscribedChannel).toBe('push-status-updates');
    });

    it("hands a PEER's update to this process's local topic, identity fields intact", async () => {
        const redis = new FakeSharedCache();
        await WirePushStatusFanOut(redis.AsProvider());

        redis.Deliver(JSON.stringify({
            sessionId: 'session-1', ownerUserId: 'user-1', message: 'done', SourceServerId: 'some-other-replica',
        }));

        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith('PUSH_STATUS_UPDATES', {
            sessionId: 'session-1', ownerUserId: 'user-1', message: 'done', SourceServerId: 'some-other-replica',
        });
    });

    it("drops this process's own update echoed back, so a push is not delivered twice", async () => {
        // The parser owns the comparison; this pins that the wiring gives it THIS process's id.
        const redis = new FakeSharedCache();
        await WirePushStatusFanOut(redis.AsProvider());

        redis.Deliver(JSON.stringify({
            sessionId: 'session-1', ownerUserId: 'user-1', message: 'done',
            SourceServerId: MJGlobal.Instance.ProcessUUID,
        }));

        expect(publish).not.toHaveBeenCalled();
    });

    it('forwards a real local publish onto the same channel', async () => {
        const redis = new FakeSharedCache();
        await WirePushStatusFanOut(redis.AsProvider());

        PublishStatusUpdate(localTopic(), { sessionId: 'session-9', ownerUserId: 'user-9', message: 'agent finished' });

        expect(redis.Published).toHaveLength(1);
        expect(redis.Published[0].channel).toBe('push-status-updates');
        expect(JSON.parse(redis.Published[0].payload)).toEqual({
            sessionId: 'session-9', ownerUserId: 'user-9', message: 'agent finished',
            SourceServerId: MJGlobal.Instance.ProcessUUID,
        });
    });

    it('degrades instead of stopping the server when Redis cannot subscribe', async () => {
        const redis = new FakeSharedCache(true);

        await expect(WirePushStatusFanOut(redis.AsProvider())).resolves.toBeUndefined();

        // No hook may be left pointing at a connection it could not subscribe on.
        PublishStatusUpdate(localTopic(), { sessionId: 's', ownerUserId: 'u', message: 'x' });
        expect(redis.PublishMessage).not.toHaveBeenCalled();
    });
});

describe('entity invalidation fan-out wiring', () => {
    class FakeSharedCache {
        public SubscribedChannel: string | undefined;
        public Published: Array<{ channel: string; payload: string }> = [];
        private inboundHandler: ((raw: string) => void) | undefined;
        constructor(private subscribeFails = false) {}

        public SubscribeToChannel = vi.fn(async (channel: string, handler: (raw: string) => void) => {
            if (this.subscribeFails) {
                throw new Error('redis is down');
            }
            this.SubscribedChannel = channel;
            this.inboundHandler = handler;
            return () => undefined;
        });

        public PublishMessage = vi.fn((channel: string, payload: string) => {
            this.Published.push({ channel, payload });
        });

        public Deliver(raw: string): void {
            this.inboundHandler?.(raw);
        }

        public AsProvider(): RedisLocalStorageProvider {
            return this as unknown as RedisLocalStorageProvider;
        }
    }

    let originalProvider: BaseCacheInvalidationBroadcastProvider | undefined;

    beforeEach(() => {
        publish.mockReset();
        ResetEntityInvalidationFanOutForTests();
        originalProvider = CacheInvalidationBroadcastManager.Instance.Provider;
    });
    afterEach(() => {
        ResetEntityInvalidationFanOutForTests();
        if (originalProvider) {
            CacheInvalidationBroadcastManager.Instance.SetProvider(originalProvider);
        }
    });

    it('subscribes to the entity-cache-invalidation channel on the shared connection', async () => {
        const redis = new FakeSharedCache();
        await WireEntityInvalidationFanOut(redis.AsProvider());

        expect(redis.SubscribeToChannel).toHaveBeenCalledTimes(1);
        expect(redis.SubscribedChannel).toBe('entity-cache-invalidation');
    });

    it("hands a PEER's invalidation to this process's local topic, preserving originSessionId and primaryKeyValues", async () => {
        const redis = new FakeSharedCache();
        await WireEntityInvalidationFanOut(redis.AsProvider());

        redis.Deliver(JSON.stringify({
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"123"}',
            action: 'save',
            sourceServerId: 'peer-replica-99',
            timestamp: '2026-11-11T12:00:00.000Z',
            originSessionId: 'browser-session-abc',
            recordData: '{"ID":"123","Name":"Alice"}',
        }));

        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith('CACHE_INVALIDATION', {
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"123"}',
            action: 'save',
            sourceServerId: 'peer-replica-99',
            timestamp: new Date('2026-11-11T12:00:00.000Z'),
            originSessionId: 'browser-session-abc',
            recordData: '{"ID":"123","Name":"Alice"}',
        });
    });

    it("drops this process's own invalidation echoed back, avoiding duplicate local processing", async () => {
        const redis = new FakeSharedCache();
        await WireEntityInvalidationFanOut(redis.AsProvider());

        redis.Deliver(JSON.stringify({
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"123"}',
            action: 'save',
            sourceServerId: MJGlobal.Instance.ProcessUUID,
            timestamp: '2026-11-11T12:00:00.000Z',
            originSessionId: 'browser-session-abc',
        }));

        expect(publish).not.toHaveBeenCalled();
    });

    it('forwards a local entity invalidation onto the same channel via PublishEntityInvalidationToPeers', async () => {
        const redis = new FakeSharedCache();
        await WireEntityInvalidationFanOut(redis.AsProvider());

        PublishEntityInvalidationToPeers({
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"456"}',
            action: 'delete',
            sourceServerId: MJGlobal.Instance.ProcessUUID,
            timestamp: new Date('2026-11-11T12:00:00.000Z'),
            originSessionId: 'session-xyz',
        });

        expect(redis.Published).toHaveLength(1);
        expect(redis.Published[0].channel).toBe('entity-cache-invalidation');
        expect(JSON.parse(redis.Published[0].payload)).toEqual({
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"456"}',
            action: 'delete',
            sourceServerId: MJGlobal.Instance.ProcessUUID,
            timestamp: '2026-11-11T12:00:00.000Z',
            originSessionId: 'session-xyz',
        });
    });

    it('degrades gracefully without throwing when Redis cannot subscribe', async () => {
        const redis = new FakeSharedCache(true);

        await expect(WireEntityInvalidationFanOut(redis.AsProvider())).resolves.toBeUndefined();

        // No hook left pointing at a failed connection
        PublishEntityInvalidationToPeers({
            entityName: 'MJ: Users',
            primaryKeyValues: null,
            action: 'save',
            sourceServerId: 'srv',
            timestamp: new Date(),
        });
        expect(redis.PublishMessage).not.toHaveBeenCalled();
    });

    it('skips duplicate Redis channel publish when CacheInvalidationBroadcastManager.Instance.Provider exposes PublishClusterInvalidation', async () => {
        const redis = new FakeSharedCache();
        await WireEntityInvalidationFanOut(redis.AsProvider());

        // Use a real RedisStreamBroadcastProvider (which exposes PublishClusterInvalidation)
        const clusterProvider = new RedisStreamBroadcastProvider();
        CacheInvalidationBroadcastManager.Instance.SetProvider(clusterProvider);

        PublishEntityInvalidationToPeers({
            entityName: 'MJ: Users',
            primaryKeyValues: '{"ID":"789"}',
            action: 'save',
            sourceServerId: MJGlobal.Instance.ProcessUUID,
            timestamp: new Date('2026-11-11T12:00:00.000Z'),
            originSessionId: 'session-stream',
        });

        // Must skip publishing to the legacy entity-cache-invalidation Redis channel because
        // cluster-sequenced invalidation is already handled by Redis Streams
        expect(redis.Published).toHaveLength(0);
    });
});
