/**
 * Behaviour of the provider across a loss and recovery of the Redis connection.
 *
 * Four requirements, each covered below:
 *
 * 1. **Reconnection does not surrender.** With no explicit `maxRetries` the retry strategy never
 *    returns `null`, which would stop ioredis reconnecting for the life of the client. The ceiling
 *    is on the wait between attempts, not their number.
 * 2. **A reconnect is only trusted when the shared epoch has not moved.** Pub/sub has no replay, so
 *    a subscriber that was away cannot see what it missed; the epoch is what distinguishes a gap in
 *    which nothing was invalidated from one in which something was.
 * 3. **Commands fail fast once a connection has been lost**, rather than queueing in ioredis with
 *    promises that never settle. Startup is exempt, so a cold cache can still warm.
 * 4. **Loss and recovery are observable** through public events, since status logging is suppressed
 *    in production.
 *
 * The harness drives lifecycle events on a mock ioredis client, so a test can connect, drop the
 * connection, issue commands while down, and recover.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/core', () => ({
    LogStatus: vi.fn(),
    LogError: vi.fn(),
}));

vi.mock('@memberjunction/global', () => ({
    MJGlobal: {
        Instance: {
            ProcessUUID: 'test-server-00000000-0000-4000-a000-000000000001',
        },
    },
}));

const MOCK_PROCESS_UUID = 'test-server-00000000-0000-4000-a000-000000000001';
const EPOCH_KEY = 'mj:__epoch__';

type Handler = (...args: unknown[]) => void;

/** A mock ioredis client whose lifecycle events can be driven from a test. */
function createMockRedis() {
    const store = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const handlers = new Map<string, Handler[]>();

    const pipe = {
        set: vi.fn(() => pipe),
        setex: vi.fn(() => pipe),
        del: vi.fn(() => pipe),
        sadd: vi.fn(() => pipe),
        srem: vi.fn(() => pipe),
        exec: vi.fn(() => Promise.resolve([])),
    };

    function globToRegExp(pattern: string): RegExp {
        let re = '^';
        for (let i = 0; i < pattern.length; i++) {
            const ch = pattern[i];
            if (ch === '\\' && i + 1 < pattern.length) re += '\\' + pattern[++i];
            else if (ch === '*') re += '.*';
            else if (ch === '?') re += '.';
            else if (/[.+^${}()|[\]\\]/.test(ch)) re += '\\' + ch;
            else re += ch;
        }
        return new RegExp(re + '$');
    }

    const instance = {
        get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
        mget: vi.fn((...keys: string[]) => Promise.resolve(keys.map(k => store.get(k) ?? null))),
        set: vi.fn(() => Promise.resolve('OK')),
        del: vi.fn((...keys: string[]) => {
            let deleted = 0;
            for (const k of keys) {
                if (store.delete(k) || sets.delete(k)) deleted++;
            }
            return Promise.resolve(deleted);
        }),
        smembers: vi.fn((k: string) => Promise.resolve([...(sets.get(k) ?? [])])),
        scan: vi.fn((_cursor: string, _matchFlag?: string, pattern?: string) => {
            const re = globToRegExp(pattern ?? '*');
            const keys = [...new Set([...store.keys(), ...sets.keys()])].filter(k => re.test(k));
            return Promise.resolve(['0', keys]);
        }),
        incr: vi.fn((key: string) => {
            const next = Number(store.get(key) ?? '0') + 1;
            store.set(key, String(next));
            return Promise.resolve(next);
        }),
        pipeline: vi.fn(() => pipe),
        eval: vi.fn((): Promise<unknown> => Promise.resolve(1)),
        publish: vi.fn().mockResolvedValue(1),
        subscribe: vi.fn().mockResolvedValue('OK'),
        unsubscribe: vi.fn().mockResolvedValue('OK'),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
        removeAllListeners: vi.fn(),
        ping: vi.fn().mockResolvedValue('PONG'),
        on: vi.fn((event: string, handler: Handler) => {
            if (!handlers.has(event)) handlers.set(event, []);
            handlers.get(event)!.push(handler);
            return instance;
        }),

        /** Drive a lifecycle event, as ioredis would. */
        _fire(event: string, ...args: unknown[]): void {
            for (const h of handlers.get(event) ?? []) h(...args);
        },
        _store: store,
        _sets: sets,
        _setEpoch(value: number): void {
            store.set(EPOCH_KEY, String(value));
        },
    };
    return instance;
}

type MockRedis = ReturnType<typeof createMockRedis>;

/** Every `new Redis(...)` in a test run, in construction order: [0] command client, [1] subscriber. */
let constructed: MockRedis[] = [];

vi.mock('ioredis', () => ({
    default: vi.fn(() => {
        const m = createMockRedis();
        constructed.push(m);
        return m;
    }),
}));

/** Lets the provider's fire-and-forget INCR→PUBLISH chain settle. */
async function settle(): Promise<void> {
    for (let i = 0; i < 6; i++) await Promise.resolve();
}

/** The provider's retry strategy, which is private. */
function retryDelay(provider: unknown, times: number): number | null {
    return (provider as { retryStrategy(t: number, m: number | undefined): number | null })
        .retryStrategy(times, undefined);
}

function retryDelayWithCeiling(provider: unknown, times: number, ceiling: number): number | null {
    return (provider as { retryStrategy(t: number, m: number | undefined): number | null })
        .retryStrategy(times, ceiling);
}

describe('RedisLocalStorageProvider — surviving an outage', () => {
    let RedisLocalStorageProvider: typeof import('../RedisLocalStorageProvider.js').RedisLocalStorageProvider;

    beforeEach(async () => {
        constructed = [];
        vi.clearAllMocks();
        RedisLocalStorageProvider = (await import('../RedisLocalStorageProvider.js')).RedisLocalStorageProvider;
    });

    function newProvider(config: Record<string, unknown> = {}) {
        const provider = new RedisLocalStorageProvider({
            url: 'redis://localhost:6379',
            keyPrefix: 'mj',
            enablePubSub: true,
            enableLogging: false,
            ...config,
        });
        return provider;
    }

    /** Brings the command client up, as a successful first connect would. */
    function bringUp(client: MockRedis): void {
        client._fire('connect');
        client._fire('ready');
    }

    /**
     * An outage and recovery in the order ioredis really emits them.
     *
     * Verified against a Redis server restart: `close`, then `reconnecting` and `close` once per
     * failed attempt, then `connect`, then `ready`. The `connect` before `ready` is the part that
     * matters — a case that goes straight from `close` to `ready` is testing a sequence that cannot
     * occur, and will pass while recovery is broken in production.
     */
    function outageAndRecovery(client: MockRedis, failedAttempts = 2): void {
        client._fire('close');
        for (let i = 0; i < failedAttempts; i++) {
            client._fire('reconnecting');
            client._fire('close');
        }
        client._fire('connect');
        client._fire('ready');
    }

    // ── 1. reconnection ───────────────────────────────────────────────────────
    describe('the retry strategy', () => {
        /** `null` would stop ioredis reconnecting permanently, so it must never be returned here. */
        it('never gives up when no maxRetries is configured', () => {
            const provider = newProvider();

            for (const times of [1, 10, 11, 50, 1000, 100000]) {
                expect(retryDelay(provider, times)).not.toBeNull();
            }
        });

        /**
         * The ceiling belongs on the WAIT, not the attempt count. Doubling from 200ms, held at the
         * configured maximum — so a long outage costs one attempt per ceiling rather than surrender.
         */
        it('doubles the delay and then holds it at the ceiling', () => {
            const provider = newProvider({ maxRetryDelayMs: 5000 });

            expect(retryDelay(provider, 1)).toBe(200);
            expect(retryDelay(provider, 2)).toBe(400);
            expect(retryDelay(provider, 3)).toBe(800);
            expect(retryDelay(provider, 4)).toBe(1600);
            expect(retryDelay(provider, 5)).toBe(3200);
            // past the ceiling it holds, and keeps holding
            expect(retryDelay(provider, 6)).toBe(5000);
            expect(retryDelay(provider, 60)).toBe(5000);
        });

        it('defaults the ceiling to 30 seconds', () => {
            const provider = newProvider();
            expect(retryDelay(provider, 100)).toBe(30000);
        });

        /** The opt-out: a short-lived script can still ask to fail rather than wait out an outage. */
        it('still surrenders when a caller explicitly asks for a ceiling', () => {
            const provider = newProvider({ maxRetries: 3 });

            expect(retryDelayWithCeiling(provider, 3, 3)).not.toBeNull();
            expect(retryDelayWithCeiling(provider, 4, 3)).toBeNull();
        });

        it('reports a permanent surrender as a connection loss', () => {
            const provider = newProvider({ maxRetries: 2 });
            const lost = vi.fn();
            provider.OnConnectionLost(lost);

            retryDelayWithCeiling(provider, 3, 2);

            expect(lost).toHaveBeenCalledTimes(1);
            expect(String(lost.mock.calls[0][0])).toContain('retries exhausted');
        });
    });

    // ── 4. observability ──────────────────────────────────────────────────────
    describe('connection events', () => {
        /** `IsConnected` reports state but not a change, so the transition has to be observable. */
        it('fires OnConnectionLost when an established connection drops', () => {
            const provider = newProvider();
            const lost = vi.fn();
            provider.OnConnectionLost(lost);
            const client = constructed[0];

            bringUp(client);
            expect(lost).not.toHaveBeenCalled(); // coming up is not an event

            client._fire('close');

            expect(lost).toHaveBeenCalledTimes(1);
            expect(provider.IsConnected).toBe(false);
        });

        it('does not fire OnConnectionLost for a close before anything connected', () => {
            const provider = newProvider();
            const lost = vi.fn();
            provider.OnConnectionLost(lost);

            constructed[0]._fire('close');

            expect(lost).not.toHaveBeenCalled();
        });

        it('fires OnConnectionRestored only for a genuine recovery', () => {
            const provider = newProvider();
            const restored = vi.fn();
            provider.OnConnectionRestored(restored);
            const client = constructed[0];

            bringUp(client);
            expect(restored).not.toHaveBeenCalled(); // the FIRST ready is startup, not recovery

            outageAndRecovery(client);

            expect(restored).toHaveBeenCalledTimes(1);
            expect(provider.IsConnected).toBe(true);
        });

        /**
         * `connect` arrives before `ready` on every reconnect, so recovery cannot be detected by
         * checking whether the connection is currently down — by `ready` it is already back up.
         */
        it('fires OnConnectionRestored even though connect precedes ready', () => {
            const provider = newProvider();
            const restored = vi.fn();
            provider.OnConnectionRestored(restored);
            const client = constructed[0];
            bringUp(client);

            client._fire('close');
            client._fire('connect');     // ioredis is back on the socket, _connected is true again
            client._fire('ready');

            expect(restored).toHaveBeenCalledTimes(1);
        });

        /** `close` fires once per failed reconnection attempt; the consumer hears about it once. */
        it('reports a loss once per outage, not once per failed attempt', () => {
            const provider = newProvider();
            const lost = vi.fn();
            provider.OnConnectionLost(lost);
            const client = constructed[0];
            bringUp(client);

            outageAndRecovery(client, 4);

            expect(lost).toHaveBeenCalledTimes(1);
        });

        /** The latch resets, so a second outage is reported too. */
        it('reports each successive outage', () => {
            const provider = newProvider();
            const lost = vi.fn();
            const restored = vi.fn();
            provider.OnConnectionLost(lost);
            provider.OnConnectionRestored(restored);
            const client = constructed[0];
            bringUp(client);

            outageAndRecovery(client);
            outageAndRecovery(client);

            expect(lost).toHaveBeenCalledTimes(2);
            expect(restored).toHaveBeenCalledTimes(2);
        });

        /**
         * An exhausted retry ceiling arrives after `close` has already reported the loss. One outage
         * is one notification; the permanence is in the log, which says the process is cache-blind.
         */
        it('does not report a second loss when the retry ceiling is then exhausted', () => {
            const provider = newProvider({ maxRetries: 2 });
            const lost = vi.fn();
            provider.OnConnectionLost(lost);
            const client = constructed[0];
            bringUp(client);

            client._fire('close');
            retryDelayWithCeiling(provider, 3, 2);   // past the ceiling: gives up

            expect(lost).toHaveBeenCalledTimes(1);
        });

        it('stops notifying once unsubscribed', () => {
            const provider = newProvider();
            const lost = vi.fn();
            const stop = provider.OnConnectionLost(lost);
            const client = constructed[0];

            bringUp(client);
            stop();
            client._fire('close');

            expect(lost).not.toHaveBeenCalled();
        });

        /** A throwing listener must not prevent the others on the same event from running. */
        it('runs every listener even when an earlier one throws', () => {
            const provider = newProvider();
            const second = vi.fn();
            provider.OnConnectionLost(() => { throw new Error('first listener blew up'); });
            provider.OnConnectionLost(second);
            const client = constructed[0];
            bringUp(client);

            client._fire('close');

            expect(second).toHaveBeenCalledTimes(1);
        });

        /** One bad listener must not break the lifecycle handling that triggered it. */
        it('survives a listener that throws', () => {
            const provider = newProvider();
            provider.OnConnectionLost(() => { throw new Error('listener blew up'); });
            const client = constructed[0];

            bringUp(client);

            expect(() => client._fire('close')).not.toThrow();
            expect(provider.IsConnected).toBe(false);
        });
    });

    // ── 3. failing fast instead of queueing ───────────────────────────────────
    describe('commands while disconnected', () => {
        /**
         * A read must answer with a miss rather than wait in ioredis's offline queue, where its
         * promise would not settle until the outage ended. The caller then refetches from the source
         * of truth, which is correct and only slower.
         */
        it('fails reads fast once the connection has been lost', async () => {
            const provider = newProvider();
            const client = constructed[0];
            bringUp(client);
            client._fire('close');
            client.get.mockClear();
            client.mget.mockClear();

            expect(await provider.GetItem('k', 'RunViewCache')).toBeNull();
            const batch = await provider.GetItems(['a', 'b'], 'RunViewCache');

            expect(batch.get('a')).toBeNull();
            expect(batch.get('b')).toBeNull();
            // The point: the command never reached ioredis at all.
            expect(client.get).not.toHaveBeenCalled();
            expect(client.mget).not.toHaveBeenCalled();
        });

        it('no-ops writes once the connection has been lost', async () => {
            const provider = newProvider();
            const client = constructed[0];
            bringUp(client);
            client._fire('close');
            client.pipeline.mockClear();

            await provider.SetItem('k', 'v', 'RunViewCache');
            await provider.Remove('k', 'RunViewCache');
            await provider.ClearCategory('RunViewCache');

            expect(client.pipeline).not.toHaveBeenCalled();
            expect(await provider.GetCategoryKeys('RunViewCache')).toEqual([]);
        });

        /**
         * The lock, lease and channel methods arrived alongside this outage handling rather than
         * before it, so they were never put behind the same check — and each one issues a command
         * that ioredis's offline queue holds until the outage ends. Every case below makes the
         * commands never settle, as that queue does, and requires the call to answer anyway.
         */
        describe('lock, lease and channel calls', () => {
            const HUNG = Symbol('hung');
            /** Resolves to HUNG if `p` has not settled within `ms` — the offline queue's failure mode. */
            function within<T>(p: Promise<T>, ms = 250): Promise<T | typeof HUNG> {
                return Promise.race([p, new Promise<typeof HUNG>(r => setTimeout(() => r(HUNG), ms))]);
            }
            const NEVER = (): Promise<never> => new Promise<never>(() => undefined);

            function disconnected() {
                const provider = newProvider();
                const client = constructed[0];
                bringUp(client);
                client._fire('close');
                client.set.mockImplementation(NEVER);
                client.eval.mockImplementation(NEVER);
                client.publish.mockImplementation(NEVER);
                client.subscribe.mockImplementation(NEVER);
                client.set.mockClear(); client.eval.mockClear(); client.publish.mockClear(); client.subscribe.mockClear();
                return { provider, client };
            }

            it('refuses a key lock with KeyLockTimeoutError, without running the work', async () => {
                const { provider, client } = disconnected();
                const work = vi.fn(async () => 'written');

                const outcome = await within(provider.WithKeyLock('slot', 'RunViewCache', work).catch((e: Error) => e));

                expect(outcome).not.toBe(HUNG);
                expect((outcome as Error).name).toBe('KeyLockTimeoutError'); // the name the caller turns into "invalidate"
                expect((outcome as Error).message).toMatch(/unreachable/);    // and not reported as contention
                expect(work).not.toHaveBeenCalled();
                expect(client.set).not.toHaveBeenCalled();
            });

            it('does not acquire a lease', async () => {
                const { provider, client } = disconnected();
                expect(await within(provider.TryAcquireLease('engine-sweep', 30_000))).toBe(false);
                expect(client.set).not.toHaveBeenCalled();
            });

            it('reports a held lease as NOT renewed, so the holder stops relying on it', async () => {
                const provider = newProvider();
                const client = constructed[0];
                bringUp(client);
                expect(await provider.TryAcquireLease('engine-sweep', 30_000)).toBe(true);
                client._fire('close');
                client.eval.mockImplementation(NEVER);
                client.eval.mockClear();

                expect(await within(provider.RenewLease('engine-sweep', 30_000))).toBe(false);
                expect(client.eval).not.toHaveBeenCalled();
            });

            it('releases a lease without waiting on Redis — it expires on its own TTL', async () => {
                const provider = newProvider();
                const client = constructed[0];
                bringUp(client);
                expect(await provider.TryAcquireLease('engine-sweep', 30_000)).toBe(true);
                client._fire('close');
                client.eval.mockImplementation(NEVER);
                client.eval.mockClear();

                expect(await within(provider.ReleaseLease('engine-sweep'))).not.toBe(HUNG);
                expect(client.eval).not.toHaveBeenCalled();
            });

            it('answers an index-group read with nothing', async () => {
                const { provider, client } = disconnected();
                expect(await within(provider.GetIndexGroupKeys('RunViewCache', 'Users'))).toEqual([]);
                expect(client.eval).not.toHaveBeenCalled();
            });

            it('drops a fire-and-forget channel message', async () => {
                const { provider, client } = disconnected();
                provider.PublishMessage('push-status-updates', '{}');
                expect(client.publish).not.toHaveBeenCalled();
            });

            it('reports zero receivers for an awaited channel message', async () => {
                const { provider, client } = disconnected();
                expect(await within(provider.PublishMessageAndWait('aborts', '{}'))).toBe(0);
                expect(client.publish).not.toHaveBeenCalled();
            });

            it('rejects a new channel subscription loudly, so the caller can degrade', async () => {
                const { provider, client } = disconnected();
                const outcome = await within(provider.SubscribeToChannel('aborts', () => undefined).catch((e: Error) => e));
                expect(outcome).not.toBe(HUNG);
                expect((outcome as Error).message).toMatch(/unreachable/);
                expect(client.subscribe).not.toHaveBeenCalled();
            });
        });

        /**
         * Startup is exempt from failing fast: queueing briefly is what lets the cache warm, and
         * nothing can be stale before anything is cached. Only a lost connection changes the answer.
         */
        it('still queues during initial startup, before anything has connected', async () => {
            const provider = newProvider();
            const client = constructed[0];

            await provider.GetItem('k', 'RunViewCache');

            expect(client.get).toHaveBeenCalled();
        });
    });

    // ── 2. coming back correct ────────────────────────────────────────────────
    describe('reconciliation on reconnect', () => {
        /** The subscriber is the connection that misses invalidations, so recovery hangs off it. */
        function subscriberOf(): MockRedis {
            return constructed[1];
        }

        async function withSubscriber(config: Record<string, unknown> = {}) {
            const provider = newProvider(config);
            bringUp(constructed[0]);
            await provider.StartListening();
            const sub = subscriberOf();
            sub._fire('connect'); // first connect — not a recovery
            return { provider, sub, client: constructed[0] };
        }

        it('records the epoch its own mutations produce', async () => {
            const { provider } = await withSubscriber();

            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();

            expect(provider.LastSeenEpoch).toBe(1);
        });

        it('records the epoch reported by a sibling', async () => {
            const { provider, sub } = await withSubscriber();

            sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'x', Category: 'RunViewCache', Action: 'removed',
                Timestamp: Date.now(), SourceServerId: 'another-server', Epoch: 42,
            }));

            expect(provider.LastSeenEpoch).toBe(42);
        });

        /**
         * A gap in which nothing was invalidated must not cost a flush, or every connection blip
         * discards a valid cache.
         *
         * Note for anyone simplifying this: the case passes if reconciliation is removed altogether,
         * because nothing then flushes. It only fails if reconciliation flushes unconditionally, so
         * it covers the epoch comparison rather than the feature's existence.
         */
        it('keeps the local cache when nothing changed during the gap', async () => {
            const { provider, sub, client } = await withSubscriber();
            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            client._setEpoch(provider.LastSeenEpoch); // the fleet moved no further

            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(flushed).not.toHaveBeenCalled();
        });

        /** An advanced epoch means something changed that this process cannot identify. */
        it('flushes when the epoch advanced during the gap', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            const cacheEvents: unknown[] = [];
            provider.OnReconciliationRequired(flushed);
            provider.OnCacheChanged(e => cacheEvents.push(e));
            client._setEpoch(99); // siblings invalidated plenty while we were away

            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(flushed).toHaveBeenCalledTimes(1);
            expect(provider.LastSeenEpoch).toBe(99);
            // The flush is expressed as category_cleared, which consumers already understand.
            const actions = cacheEvents.map(e => (e as { Action: string }).Action);
            expect(actions.length).toBeGreaterThan(0);
            expect(new Set(actions)).toEqual(new Set(['category_cleared']));
        });

        /**
         * An index-group read only happens on the save/delete path: an entity just changed and its
         * peers' slots needed maintaining. Answering "none" alone would let that change vanish — the
         * caller writes nothing, so nothing is recorded, the epoch never moves, and peers keep those
         * slots after the reconnect. The read must record the change itself.
         */
        it("bumps the epoch after a save that hit an index-group read during the outage, so peers' slots are flushed", async () => {
            const { provider, sub, client } = await withSubscriber();
            client._setEpoch(7);

            client._fire('close');
            expect(await provider.GetIndexGroupKeys('RunViewCache', 'Users')).toEqual([]);
            client._fire('ready');
            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(client.incr).toHaveBeenCalledWith(EPOCH_KEY);
            expect(provider.LastSeenEpoch).toBe(8);
        });

        /**
         * The symmetric half. This process wrote while it could not tell anyone, so its SIBLINGS are
         * stale with respect to those writes; bumping the epoch is what makes them flush.
         */
        it('bumps the epoch when it mutated while disconnected, so siblings flush too', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._setEpoch(7);

            // lose the command connection, write into the void, then recover
            client._fire('close');
            await provider.SetItem('k', 'v', 'RunViewCache');
            client._fire('ready');
            sub._fire('close');
            sub._fire('connect');
            await settle();

            // 7 → 8 via INCR, performed by THIS process on recovery
            expect(client.incr).toHaveBeenCalledWith(EPOCH_KEY);
            expect(provider.LastSeenEpoch).toBe(8);
        });

        /**
         * A counter that reads LOWER than what this process last saw is not "no change" — the key is
         * gone (cleared, evicted under maxmemory, or a different instance), so what happened while
         * away is unknowable and the cache cannot be trusted.
         */
        it('flushes when the epoch key has been reset or evicted', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();
            expect(provider.LastSeenEpoch).toBeGreaterThan(0);
            provider.OnReconciliationRequired(flushed);
            client._store.delete(EPOCH_KEY);      // a full clear or an eviction took it

            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(flushed).toHaveBeenCalledTimes(1);
        });

        /**
         * A peer publishing an absurd epoch cannot suppress flushing forever: the next real value
         * differs from it, and any difference flushes.
         */
        it('still flushes after ingesting an implausibly high epoch from a peer', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'x', Category: 'RunViewCache', Action: 'removed',
                Timestamp: Date.now(), SourceServerId: 'another-server',
                Epoch: Number.MAX_SAFE_INTEGER,
            }));
            client._setEpoch(200);                // the real counter

            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(flushed).toHaveBeenCalledTimes(1);
        });

        /** A peer's change: it moves the shared counter, and this process hears of it only if `deliver` is set. */
        function peerChange(sub: MockRedis, client: MockRedis, deliver: boolean): void {
            const epoch = Number(client._store.get(EPOCH_KEY) ?? '0') + 1;
            client._setEpoch(epoch);
            if (deliver) {
                deliverPeerEvent(sub, epoch);
            }
        }

        function deliverPeerEvent(sub: MockRedis, epoch: number): void {
            sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'x', Category: 'RunViewCache', Action: 'removed',
                Timestamp: Date.now(), SourceServerId: 'another-server', Epoch: epoch,
            }));
        }

        async function returnSubscription(sub: MockRedis): Promise<void> {
            sub._fire('connect');
            sub._fire('ready');
            for (let i = 0; i < 5; i++) await settle();
        }

        /** Only the subscriber drops, so this process can still write and move the counter itself. */
        it('flushes when its own write follows a change it missed', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            peerChange(sub, client, false);
            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();
            expect(provider.LastSeenEpoch).toBe(3); // level with Redis, although change 2 never arrived
            await returnSubscription(sub);

            expect(flushed).toHaveBeenCalledTimes(1);
        });

        it('flushes when the change was missed before the lost connection was noticed', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            peerChange(sub, client, false);
            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();
            sub._fire('close');
            await returnSubscription(sub);

            expect(flushed).toHaveBeenCalledTimes(1);
        });

        it('flushes when a new event arrives before the gap is reconciled', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            // The epoch read reaches Redis only after the new event has been delivered.
            let sendEpochRead: () => void = () => undefined;
            client.get.mockImplementationOnce((key: string) => new Promise(resolve => {
                sendEpochRead = () => resolve(client._store.get(key) ?? null);
            }));
            sub._fire('close');
            peerChange(sub, client, false);
            await returnSubscription(sub);
            peerChange(sub, client, true);
            sendEpochRead();
            for (let i = 0; i < 5; i++) await settle();

            expect(flushed).toHaveBeenCalled();
        });

        it('keeps the local cache when only its own writes moved the epoch during the gap', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            await provider.SetItem('a', 'v', 'RunViewCache');
            await provider.SetItem('b', 'v', 'RunViewCache');
            await settle();
            await returnSubscription(sub);

            expect(flushed).not.toHaveBeenCalled();
        });

        /** Epochs are taken before events are published, so an own write can overtake a peer's event. */
        it('keeps the local cache when a peer event it overtook arrives before the gap', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            client._setEpoch(2);
            await provider.SetItem('k', 'v', 'RunViewCache');
            await settle();
            deliverPeerEvent(sub, 2);
            sub._fire('message', 'mj:__pubsub__', client.publish.mock.calls.at(-1)?.[1]); // its own event comes back
            sub._fire('close');
            await returnSubscription(sub);

            expect(flushed).not.toHaveBeenCalled();
        });

        it('trusts received events again once the gap is reconciled', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._setEpoch(5);
            sub._fire('close');
            await returnSubscription(sub);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            deliverPeerEvent(sub, 7); // events can arrive out of order
            deliverPeerEvent(sub, 6);
            client._setEpoch(7);
            sub._fire('close');
            await returnSubscription(sub);

            expect(flushed).not.toHaveBeenCalled();
        });

        it('flushes when a failed write is replayed before the gap is reconciled', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            let answerEpochRead: () => void = () => undefined;
            client.get.mockImplementationOnce(() => new Promise(resolve => {
                answerEpochRead = () => resolve('1'); // read before the peer's change
            }));
            sub._fire('connect');
            await settle();
            peerChange(sub, client, false);
            sub._fire('ready');
            await settle();
            client.del.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));
            await provider.Remove('k', 'RunViewCache');
            answerEpochRead();
            for (let i = 0; i < 10; i++) await settle();

            expect(flushed).toHaveBeenCalled();
        });

        it('flushes when that replay is refused, without waiting for a retry to succeed', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            let answerEpochRead: () => void = () => undefined;
            client.get.mockImplementationOnce(() => new Promise(resolve => {
                answerEpochRead = () => resolve('1'); // read before the peer's change
            }));
            sub._fire('connect');
            await settle();
            peerChange(sub, client, false);
            sub._fire('ready');
            await settle();
            client.del.mockRejectedValue(new Error('READONLY You can\'t write against a read only replica.'));
            await provider.Remove('k', 'RunViewCache');
            answerEpochRead();
            for (let i = 0; i < 10; i++) await settle();

            expect(client.incr).not.toHaveBeenCalled(); // nothing was replayed
            expect(flushed).toHaveBeenCalledTimes(1);

            // That flush settled the gap. A later write leaves nothing to replay, and events count again.
            client.del.mockResolvedValue(1);
            await provider.SetItem('k', { v: 1 }, 'RunViewCache');
            await settle();
            peerChange(sub, client, true);
            sub._fire('close');
            await returnSubscription(sub);
            expect(flushed).toHaveBeenCalledTimes(1);
        });

        it('stays down when the subscription closes again before it is confirmed', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            let confirmSubscribe: () => void = () => undefined;
            sub.subscribe.mockImplementationOnce(() => new Promise(resolve => { confirmSubscribe = () => resolve('OK'); }));
            sub._fire('close');
            await returnSubscription(sub);
            sub._fire('close');
            confirmSubscribe();
            for (let i = 0; i < 5; i++) await settle();

            // A change is missed while it is down. ioredis resubscribes by itself, so a newer event can
            // arrive before this provider's own SUBSCRIBE is answered.
            peerChange(sub, client, false);
            let sendEpochRead: () => void = () => undefined;
            client.get.mockImplementationOnce((key: string) => new Promise(resolve => {
                sendEpochRead = () => resolve(client._store.get(key) ?? null);
            }));
            sub.subscribe.mockImplementationOnce(() => new Promise(resolve => { confirmSubscribe = () => resolve('OK'); }));
            await returnSubscription(sub);
            peerChange(sub, client, true);
            confirmSubscribe();
            sendEpochRead();
            for (let i = 0; i < 5; i++) await settle();

            expect(flushed).toHaveBeenCalled();
        });

        /**
         * Loses both connections with a delete pending, then recovers, which replays the delete. The
         * command client returns last, so no epoch comparison follows the replay.
         */
        async function outageWithReplay(provider: { Remove(key: string, category: string): Promise<void> }, sub: MockRedis, client: MockRedis): Promise<void> {
            client._fire('close');
            sub._fire('close');
            await provider.Remove('k', 'RunViewCache');
            await returnSubscription(sub);
            client._fire('connect');
            client._fire('ready');
            for (let i = 0; i < 10; i++) await settle();
        }

        it('keeps the local cache after a later blip when a peer event arrived during a replay', async () => {
            const { provider, sub, client } = await withSubscriber();
            peerChange(sub, client, true);
            client.publish.mockImplementationOnce(async () => {
                peerChange(sub, client, true);
                return 1;
            });
            await outageWithReplay(provider, sub, client);
            expect(provider.LastSeenEpoch).toBe(3);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            await returnSubscription(sub);

            expect(flushed).not.toHaveBeenCalled();
        });

        it('keeps the local cache after a later blip when Redis restarted with an empty counter', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._setEpoch(499);
            peerChange(sub, client, true);
            client._store.delete(EPOCH_KEY);
            await outageWithReplay(provider, sub, client);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            sub._fire('close');
            await returnSubscription(sub);

            expect(flushed).not.toHaveBeenCalled();
        });

        /** If correctness cannot be established, the safe answer is the expensive one. */
        it('flushes when the epoch cannot be read', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            client.get.mockRejectedValueOnce(new Error('READONLY You can\'t write against a replica'));

            sub._fire('close');
            sub._fire('connect');
            await settle();

            expect(flushed).toHaveBeenCalledTimes(1);
        });

        it('does not reconcile on the subscriber\'s first connect', async () => {
            const provider = newProvider();
            bringUp(constructed[0]);
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            await provider.StartListening();

            constructed[1]._fire('connect');
            await settle();

            expect(flushed).not.toHaveBeenCalled();
        });

        /** Nothing to reconcile when there is no cross-server invalidation in the first place. */
        it('does not reconcile when pub/sub is disabled', async () => {
            const provider = newProvider({ enablePubSub: false });
            const client = constructed[0];
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            bringUp(client);

            client._fire('close');
            client._fire('ready');
            await settle();

            expect(flushed).not.toHaveBeenCalled();
        });
    });

    // ── 5. replaying dirty invalidations to persisted Redis on reconnect ──────
    describe('replaying dirty invalidations to persisted Redis on reconnect', () => {
        function subscriberOf(): MockRedis {
            return constructed[1];
        }

        async function withSubscriber(config: Record<string, unknown> = {}) {
            const provider = newProvider(config);
            bringUp(constructed[0]);
            await provider.StartListening();
            const sub = subscriberOf();
            sub._fire('connect');
            return { provider, sub, client: constructed[0] };
        }

        async function flushAsync(): Promise<void> {
            for (let i = 0; i < 20; i++) await Promise.resolve();
        }

        it('deletes stale persisted key from Redis and publishes invalidation after Remove while disconnected', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:Users|All', JSON.stringify({ value: 'STALE' }));
            client._setEpoch(1);

            client._fire('close');
            sub._fire('close');
            await provider.Remove('Users|All', 'RunViewCache');

            // Redis returns with pre-outage RDB entry still present
            expect(client._store.has('mj:RunViewCache:Users|All')).toBe(true);

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            sub._fire('ready');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:Users|All')).toBe(false);
            expect(await provider.GetItem('Users|All', 'RunViewCache')).toBeNull();
            expect(provider.LastSeenEpoch).toBe(2);

            const published = client.publish.mock.calls.map(c => JSON.parse(String(c[1])));
            expect(published.some(e =>
                e.Category === 'RunViewCache' &&
                (e.Action === 'removed' && e.CacheKey === 'Users|All' || e.Action === 'category_cleared') &&
                e.Epoch === 2
            )).toBe(true);
        });

        it('deletes stale persisted key from Redis after SetItem while disconnected', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:default:___MJCore_Metadata_Timestamps', JSON.stringify({ ts: 'OLD' }));
            client._setEpoch(3);

            client._fire('close');
            sub._fire('close');
            await provider.SetItem('___MJCore_Metadata_Timestamps', { ts: 'NEW' }, 'default');

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:default:___MJCore_Metadata_Timestamps')).toBe(false);
            expect(provider.LastSeenEpoch).toBe(4);
            const published = client.publish.mock.calls.map(c => JSON.parse(String(c[1])));
            expect(published.some(e =>
                e.Category === 'default' &&
                e.CacheKey === '___MJCore_Metadata_Timestamps' &&
                e.Action === 'removed' &&
                e.Epoch === 4
            )).toBe(true);
        });

        it('deletes all Redis keys belonging to a dirty index group queried via GetIndexGroupKeys while disconnected', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:Users|PeerOnlyView', JSON.stringify({ value: 'STALE' }));
            client._store.set('mj:RunViewCache:Orders|Unrelated', JSON.stringify({ value: 'KEEP' }));
            client._sets.set('mj:__group__:RunViewCache:Users', new Set(['Users|PeerOnlyView']));
            client._setEpoch(5);

            client._fire('close');
            sub._fire('close');
            expect(await provider.GetIndexGroupKeys('RunViewCache', 'Users')).toEqual([]);

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:Users|PeerOnlyView')).toBe(false);
            // Group set stays intact so concurrent Peer 2 writes are never orphaned (GetIndexGroupKeys prunes dead members)
            expect(client._sets.has('mj:__group__:RunViewCache:Users')).toBe(true);
            expect(client._store.has('mj:RunViewCache:Orders|Unrelated')).toBe(true);
            expect(provider.LastSeenEpoch).toBe(6);

            const published = client.publish.mock.calls.map(c => JSON.parse(String(c[1])));
            expect(published.some(e =>
                e.Category === 'RunViewCache' &&
                e.CacheKey === 'Users|PeerOnlyView' &&
                e.Action === 'removed' &&
                e.Epoch === 6
            )).toBe(true);
        });

        it('clears the entire category in Redis on reconnect after ClearCategory while disconnected', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:A', JSON.stringify({ a: 1 }));
            client._store.set('mj:RunViewCache:B', JSON.stringify({ b: 2 }));
            client._sets.set('mj:__group__:RunViewCache:Users', new Set(['A', 'B']));
            client._store.set('mj:DatasetCache:KeepMe', JSON.stringify({ ok: true }));
            client._setEpoch(2);

            client._fire('close');
            sub._fire('close');
            const res = await provider.ClearCategoryChecked('RunViewCache');
            expect(res.Ok).toBe(false);

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:A')).toBe(false);
            expect(client._store.has('mj:RunViewCache:B')).toBe(false);
            expect(client._sets.has('mj:__group__:RunViewCache:Users')).toBe(false);
            expect(client._store.has('mj:DatasetCache:KeepMe')).toBe(true);
        });

        it('reconnect race: Peer 2 reconnects and reads before Writer Peer 1 reconnects; Peer 1 replay forces Peer 2 to drop stale entry', async () => {
            // Wire Peer 1 and Peer 2 to a shared persisted store and pub/sub bus
            const p1 = newProvider();
            const p1Client = constructed[0];
            bringUp(p1Client);
            await p1.StartListening();
            const p1Sub = constructed[1];
            p1Sub._fire('connect');

            const p2 = newProvider();
            const p2Client = constructed[2];
            bringUp(p2Client);
            await p2.StartListening();
            const p2Sub = constructed[3];
            p2Sub._fire('connect');

            // Shared backing store & pub/sub fan-out
            const sharedStore = new Map<string, string>([
                ['mj:RunViewCache:Users|1', JSON.stringify({ value: 'OLD' })],
                [EPOCH_KEY, '10'],
            ]);
            for (const c of [p1Client, p2Client]) {
                c.get.mockImplementation((k: string) => Promise.resolve(sharedStore.get(k) ?? null));
                c.del.mockImplementation((...keys: string[]) => {
                    let n = 0;
                    for (const k of keys) if (sharedStore.delete(k)) n++;
                    return Promise.resolve(n);
                });
                c.incr.mockImplementation((k: string) => {
                    const next = Number(sharedStore.get(k) ?? '0') + 1;
                    sharedStore.set(k, String(next));
                    return Promise.resolve(next);
                });
                c.publish.mockImplementation((ch: string, msg: string) => {
                    // Rewrite SourceServerId so P2 does not treat P1's message as self-originated in this single-process test
                    const parsed = JSON.parse(msg);
                    if (c === p1Client) {
                        parsed.SourceServerId = 'peer-1-uuid';
                        if (p2.IsSubscriberConnected) {
                            p2Sub._fire('message', ch, JSON.stringify(parsed));
                        }
                    }
                    return Promise.resolve(1);
                });
            }

            // Both saw epoch 10 before outage
            p1Sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'seed', Category: 'RunViewCache', Action: 'set',
                Timestamp: Date.now(), SourceServerId: 'other', Epoch: 10,
            }));
            p2Sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'seed', Category: 'RunViewCache', Action: 'set',
                Timestamp: Date.now(), SourceServerId: 'other', Epoch: 10,
            }));

            const p2Events: Array<{ Action: string; CacheKey: string; Category: string }> = [];
            p2.OnCacheChanged(e => p2Events.push(e));

            // Outage hits both servers; P1 writes while down
            p1Client._fire('close');
            p1Sub._fire('close');
            p2Client._fire('close');
            p2Sub._fire('close');

            await p1.Remove('Users|1', 'RunViewCache');

            // Peer 2 reconnects FIRST (sees epoch still 10 — unchanged!) and reads stale Redis entry
            p2Client._fire('connect');
            p2Client._fire('ready');
            p2Sub._fire('connect');
            p2Sub._fire('ready');
            await flushAsync();
            expect(p2.LastSeenEpoch).toBe(10);
            expect(await p2.GetItem('Users|1', 'RunViewCache')).toEqual({ value: 'OLD' });

            // Now Writer Peer 1 reconnects: deletes stale key from Redis, bumps epoch to 11, publishes invalidation
            p1Client._fire('connect');
            p1Client._fire('ready');
            p1Sub._fire('connect');
            p1Sub._fire('ready');
            await flushAsync();

            // Redis no longer holds stale entry, and Peer 2 received invalidation + advanced epoch!
            expect(sharedStore.has('mj:RunViewCache:Users|1')).toBe(false);
            expect(await p1.GetItem('Users|1', 'RunViewCache')).toBeNull();
            expect(await p2.GetItem('Users|1', 'RunViewCache')).toBeNull();
            expect(p2.LastSeenEpoch).toBe(11);
            expect(p2Events.some(e =>
                e.Category === 'RunViewCache' &&
                (e.Action === 'removed' && e.CacheKey === 'Users|1' || e.Action === 'category_cleared')
            )).toBe(true);
        });

        it('gates reads on the writer process while pending invalidations are still replaying', async () => {
            const { provider, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:k1', JSON.stringify({ v: 'OLD' }));
            client._setEpoch(1);

            let releaseDel: () => void = () => undefined;
            client.del.mockImplementationOnce((...keys: string[]) => new Promise<number>(resolve => {
                releaseDel = () => {
                    for (const k of keys) client._store.delete(k);
                    resolve(keys.length);
                };
            }));

            client._fire('close');
            await provider.Remove('k1', 'RunViewCache');

            // Client reconnects, starting replay, but DEL has not yet confirmed in Redis
            client._fire('connect');
            client._fire('ready');
            await Promise.resolve();

            // Read while replay is in flight must return null (miss), NOT the stale Redis value
            expect(await provider.GetItem('k1', 'RunViewCache')).toBeNull();

            releaseDel();
            await flushAsync();
            expect(client._store.has('mj:RunViewCache:k1')).toBe(false);
        });

        it('overflows bounded pending key queue into a full category clear in Redis on reconnect', async () => {
            const { provider, sub, client } = await withSubscriber({ maxPendingInvalidationKeys: 3 });
            client._store.set('mj:RunViewCache:k1', '"old1"');
            client._store.set('mj:RunViewCache:k2', '"old2"');
            client._store.set('mj:RunViewCache:k3', '"old3"');
            client._store.set('mj:RunViewCache:k4', '"old4"');
            client._store.set('mj:RunViewCache:unmentioned', '"old5"');
            client._store.set('mj:DatasetCache:untouched', '"keep"');
            client._setEpoch(1);

            client._fire('close');
            sub._fire('close');
            // 4th distinct key overflows limit of 3 -> escalates RunViewCache to full category clear
            await provider.Remove('k1', 'RunViewCache');
            await provider.Remove('k2', 'RunViewCache');
            await provider.Remove('k3', 'RunViewCache');
            await provider.Remove('k4', 'RunViewCache');

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:k1')).toBe(false);
            expect(client._store.has('mj:RunViewCache:k4')).toBe(false);
            expect(client._store.has('mj:RunViewCache:unmentioned')).toBe(false);
            expect(client._store.has('mj:DatasetCache:untouched')).toBe(true);
        });

        it('preserves dirty set when replay fails on Redis error and retries successfully on next reconnect', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:retryKey', JSON.stringify({ v: 'OLD' }));
            client._setEpoch(1);

            client._fire('close');
            sub._fire('close');
            await provider.Remove('retryKey', 'RunViewCache');

            // First reconnect fails during DEL (e.g. Redis still loading / readonly failover)
            client.del.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));
            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            // Key is still in Redis AND read must still miss rather than serve stale
            expect(client._store.has('mj:RunViewCache:retryKey')).toBe(true);
            expect(await provider.GetItem('retryKey', 'RunViewCache')).toBeNull();

            // Next reconnect succeeds and replays the preserved dirty invalidation
            client._fire('close');
            sub._fire('close');
            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:retryKey')).toBe(false);
            expect(provider.LastSeenEpoch).toBe(2);
        });

        it('replays dirty key on reconnect even when pub/sub is disabled', async () => {
            const provider = newProvider({ enablePubSub: false });
            const client = constructed[0];
            bringUp(client);
            client._store.set('mj:RunViewCache:solo', JSON.stringify({ v: 'OLD' }));

            client._fire('close');
            await provider.Remove('solo', 'RunViewCache');

            client._fire('connect');
            client._fire('ready');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:solo')).toBe(false);
            expect(await provider.GetItem('solo', 'RunViewCache')).toBeNull();
        });

        it('records mid-flight Remove failure before close and replays on reconnect', async () => {
            const { provider, sub, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:midflight', JSON.stringify({ v: 'OLD' }));
            client._setEpoch(1);

            client.del.mockRejectedValueOnce(new Error('Connection is closed'));
            await provider.Remove('midflight', 'RunViewCache');

            // Connection close arrives after the mid-flight failure
            client._fire('close');
            sub._fire('close');
            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:midflight')).toBe(false);
            expect(provider.LastSeenEpoch).toBe(2);
        });

        it('does not lose a concurrent dirty mutation recorded while a previous replay batch is in flight', async () => {
            const { provider, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:k1', '"old1"');
            client._store.set('mj:RunViewCache:k2', '"old2"');
            client._setEpoch(1);

            let releaseFirstDel: () => void = () => undefined;
            client.del.mockImplementationOnce((...keys: string[]) => new Promise<number>(resolve => {
                releaseFirstDel = () => {
                    for (const k of keys) client._store.delete(k);
                    resolve(keys.length);
                };
            }));

            client._fire('close');
            await provider.Remove('k1', 'RunViewCache');

            // Reconnect starts replaying k1
            client._fire('connect');
            client._fire('ready');
            await Promise.resolve();

            // While k1's DEL is still in flight, a second disconnect + Remove('k2') occurs
            client._fire('close');
            await provider.Remove('k2', 'RunViewCache');
            client._fire('connect');
            client._fire('ready');

            // First DEL resolves -> replay must continue and delete k2 as well
            releaseFirstDel();
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:k1')).toBe(false);
            expect(client._store.has('mj:RunViewCache:k2')).toBe(false);
        });

        it('overflows bounded pending groups into category clear and overflowing categories into namespace cache clear preserving coordination keys', async () => {
            const { provider, sub, client } = await withSubscriber({
                maxPendingInvalidationGroups: 2,
                maxPendingInvalidationCategories: 2,
            });
            client._store.set('mj:Cat1:a', '"old"');
            client._store.set('mj:Cat2:b', '"old"');
            client._store.set('mj:Cat3:c', '"old"');
            client._store.set('mj:Cat4:unmentioned', '"old"');
            client._sets.set('mj:__group__:Cat4:Users', new Set(['unmentioned']));
            client._store.set(EPOCH_KEY, '4');
            client._store.set('mj:__lock__:RunViewCache:x', 'tok');
            client._store.set('mj:__lease__:sweep', 'tok');

            client._fire('close');
            sub._fire('close');
            await provider.ClearCategory('Cat1');
            await provider.ClearCategory('Cat2');
            // 3rd category exceeds limit of 2 -> escalates to full namespace cache clear
            await provider.ClearCategory('Cat3');

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:Cat1:a')).toBe(false);
            expect(client._store.has('mj:Cat2:b')).toBe(false);
            expect(client._store.has('mj:Cat3:c')).toBe(false);
            expect(client._store.has('mj:Cat4:unmentioned')).toBe(false);
            expect(client._sets.has('mj:__group__:Cat4:Users')).toBe(false);
            // Coordination keys must survive full namespace cache clear
            expect(client._store.get(EPOCH_KEY)).toBe('5');
            expect(client._store.get('mj:__lock__:RunViewCache:x')).toBe('tok');
            expect(client._store.get('mj:__lease__:sweep')).toBe('tok');
        });

        it('reconciles a non-writer peer when its subscriber reconnects before its command client is ready (TLA+ counterexample)', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            // Seed epoch 1 before outage
            sub._fire('message', 'mj:__pubsub__', JSON.stringify({
                CacheKey: 'seed', Category: 'RunViewCache', Action: 'set',
                Timestamp: Date.now(), SourceServerId: 'other', Epoch: 1,
            }));
            expect(provider.LastSeenEpoch).toBe(1);

            // Both connections drop during outage; another server advances Redis epoch to 2
            client._fire('close');
            sub._fire('close');
            client._setEpoch(2);

            // Subscriber recovers BEFORE command client recovers
            sub._fire('connect');
            sub._fire('ready');
            await flushAsync();
            expect(flushed).not.toHaveBeenCalled();

            // Now command client recovers -> deferred epoch reconciliation must run and flush!
            client._fire('connect');
            client._fire('ready');
            await flushAsync();

            expect(flushed).toHaveBeenCalledTimes(1);
            expect(provider.LastSeenEpoch).toBe(2);
        });

        it('Point 2a: clears a connected-failure dirty mark when a later SetItem succeeds without needing a reconnect', async () => {
            const { provider, client } = await withSubscriber();
            client.pipeline.mockImplementationOnce(() => ({
                setex: vi.fn().mockReturnThis(),
                set: vi.fn().mockReturnThis(),
                eval: vi.fn().mockReturnThis(),
                exec: vi.fn().mockResolvedValue([[new Error('OOM command not allowed when used memory > maxmemory'), null]]),
            }));

            await provider.SetItem('hot-key', { v: 1 }, 'RunViewCache', { ttlSeconds: 60 });
            expect(await provider.GetItem('hot-key', 'RunViewCache')).toBeNull();

            // Subsequent write succeeds while still connected -> dirty mark must clear immediately
            client.pipeline.mockImplementationOnce(() => ({
                setex: vi.fn().mockImplementation((k: string, _ttl: number, v: string) => {
                    client._store.set(k, v);
                    return undefined;
                }),
                set: vi.fn().mockReturnThis(),
                eval: vi.fn().mockReturnThis(),
                exec: vi.fn().mockResolvedValue([[null, 'OK']]),
            }));
            await provider.SetItem('hot-key', { v: 2 }, 'RunViewCache', { ttlSeconds: 60 });
            expect(await provider.GetItem('hot-key', 'RunViewCache')).toEqual({ v: 2 });
        });

        it('Point 2b: does not mark a key dirty when SET succeeds and only index-group EVAL registration fails (NOPERM)', async () => {
            const { provider, client } = await withSubscriber();
            client.pipeline.mockImplementationOnce(() => ({
                setex: vi.fn().mockImplementation((k: string, _ttl: number, v: string) => {
                    client._store.set(k, v);
                    return undefined;
                }),
                set: vi.fn().mockReturnThis(),
                eval: vi.fn().mockReturnThis(),
                exec: vi.fn().mockResolvedValue([
                    [null, 'OK'],
                    [new Error('NOPERM this user has no permissions to run the eval command'), null],
                ]),
            }));

            await provider.SetItem('k-no-eval', { rows: [1] }, 'RunViewCache', { ttlSeconds: 60, group: 'Users' });
            expect(await provider.GetItem('k-no-eval', 'RunViewCache')).toEqual({ rows: [1] });
        });

        it('Point 2c: GetIndexGroupKeys falls back cleanly when Redis user lacks EVAL permission without poisoning RunViewCache', async () => {
            const { provider, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:other-slot', JSON.stringify({ ok: true }));
            client._sets.set('mj:__group__:RunViewCache:Users', new Set(['slot-a']));
            client.eval.mockRejectedValueOnce(new Error('NOPERM this user has no permissions to run the eval command'));

            const keys = await provider.GetIndexGroupKeys('RunViewCache', 'Users');
            expect(keys).toEqual(['slot-a']);
            // Other RunViewCache reads must continue hitting Redis immediately
            expect(await provider.GetItem('other-slot', 'RunViewCache')).toEqual({ ok: true });
        });

        it('Point 2d: connected transient GetIndexGroupKeys failure arms retry replay and heals without dropping full local cache', async () => {
            vi.useFakeTimers();
            try {
                const { provider, client } = await withSubscriber();
                const flushed = vi.fn();
                provider.OnReconciliationRequired(flushed);
                client._store.set('mj:RunViewCache:stale-user-view', JSON.stringify({ v: 'OLD' }));
                client._store.set('mj:RunViewCache:fresh-order-view', JSON.stringify({ v: 'FRESH' }));
                client._sets.set('mj:__group__:RunViewCache:Users', new Set(['stale-user-view']));
                client._setEpoch(3);

                client.eval.mockRejectedValueOnce(new Error('BUSY Redis is busy running a script'));
                expect(await provider.GetIndexGroupKeys('RunViewCache', 'Users')).toEqual([]);

                // Retry timer fires while still connected -> replays surgically and clears dirty group
                await vi.advanceTimersByTimeAsync(1100);
                await flushAsync();

                expect(client._store.has('mj:RunViewCache:stale-user-view')).toBe(false);
                expect(await provider.GetItem('fresh-order-view', 'RunViewCache')).toEqual({ v: 'FRESH' });
                // Connected transient failure must NOT flush the entire local cache
                expect(flushed).not.toHaveBeenCalled();
            } finally {
                vi.useRealTimers();
            }
        });

        it('Point 3: index-group replay deletes only member slots and leaves the group set intact so concurrent Peer 2 writes are never orphaned', async () => {
            const { provider, sub, client } = await withSubscriber();
            const groupSetKey = 'mj:__group__:RunViewCache:Users';
            client._store.set('mj:RunViewCache:old-slot', JSON.stringify({ v: 'OLD' }));
            client._sets.set(groupSetKey, new Set(['old-slot']));
            client._setEpoch(5);

            // Simulate Peer 2 registering a brand-new slot right after SMEMBERS returns ['old-slot']
            client.smembers.mockImplementationOnce(async (k: string) => {
                const snapshot = [...(client._sets.get(k) ?? [])];
                client._store.set('mj:RunViewCache:concurrent-new-slot', JSON.stringify({ v: 'NEW' }));
                client._sets.get(k)!.add('concurrent-new-slot');
                return snapshot;
            });

            client._fire('close');
            sub._fire('close');
            expect(await provider.GetIndexGroupKeys('RunViewCache', 'Users')).toEqual([]);

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:RunViewCache:old-slot')).toBe(false);
            expect(client._store.has('mj:RunViewCache:concurrent-new-slot')).toBe(true);
            // Group set MUST survive with concurrent-new-slot still indexed so future saves can invalidate it
            expect(client._sets.has(groupSetKey)).toBe(true);
            expect(client._sets.get(groupSetKey)?.has('concurrent-new-slot')).toBe(true);
        });

        it('Point 4: flushes local cache at most once per failing outage and backs off exponentially instead of flushing every second', async () => {
            vi.useFakeTimers();
            try {
                const { provider, sub, client } = await withSubscriber();
                const flushed = vi.fn();
                provider.OnReconciliationRequired(flushed);
                client._store.set('mj:RunViewCache:k1', JSON.stringify({ v: 'OLD' }));
                client._setEpoch(1);

                // Redis stays READONLY on every DEL attempt
                client.del.mockRejectedValue(new Error('READONLY You can\'t write against a read only replica.'));

                client._fire('close');
                sub._fire('close');
                await provider.Remove('k1', 'RunViewCache');

                client._fire('connect');
                client._fire('ready');
                sub._fire('connect');
                await flushAsync();

                const initialDelCalls = client.del.mock.calls.length;
                expect(flushed).toHaveBeenCalledTimes(1);

                // Advance 10 seconds while Redis keeps refusing writes:
                // - local cache flush must NOT repeat (still 1, not 10!)
                // - retries must back off exponentially (1s, 2s, 4s -> only ~3 retries in 10s, not 10!)
                await vi.advanceTimersByTimeAsync(10000);
                await flushAsync();

                expect(flushed).toHaveBeenCalledTimes(1);
                const retryCalls = client.del.mock.calls.length - initialDelCalls;
                expect(retryCalls).toBeLessThanOrEqual(4);
                expect(retryCalls).toBeGreaterThanOrEqual(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it('retries a failed notification while connected, so peers drop the entry without waiting for a reconnect', async () => {
            vi.useFakeTimers();
            try {
                const { provider, client } = await withSubscriber();
                client._store.set('mj:RunViewCache:k1', JSON.stringify({ v: 'OLD' }));
                client.incr.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));

                await provider.Remove('k1', 'RunViewCache');
                await flushAsync();
                expect(client.publish).not.toHaveBeenCalled();

                await vi.advanceTimersByTimeAsync(1100);
                await flushAsync();

                const published = client.publish.mock.calls.map(c => JSON.parse(String(c[1])));
                expect(published).toEqual([
                    expect.objectContaining({ Action: 'removed', Category: 'RunViewCache', CacheKey: 'k1' }),
                ]);
            } finally {
                vi.useRealTimers();
            }
        });

        it('flushes again when the subscription returns after an earlier replay attempt already flushed', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            client.del.mockRejectedValueOnce(new Error('READONLY You can\'t write against a read only replica.'));

            client._fire('close');
            sub._fire('close');
            await provider.Remove('k1', 'RunViewCache');
            client._fire('connect');
            client._fire('ready');
            await flushAsync();
            expect(flushed).toHaveBeenCalledTimes(1);

            // Entries cached since that flush missed whatever peers published before this point.
            sub._fire('connect');
            sub._fire('ready');
            await flushAsync();

            expect(flushed).toHaveBeenCalledTimes(2);
        });

        it('flushes again when a retried replay succeeds before the subscription returns', async () => {
            vi.useFakeTimers();
            try {
                const { provider, sub, client } = await withSubscriber();
                const flushed = vi.fn();
                provider.OnReconciliationRequired(flushed);
                client.del.mockRejectedValueOnce(new Error('READONLY You can\'t write against a read only replica.'));

                client._fire('close');
                sub._fire('close');
                await provider.Remove('k1', 'RunViewCache');
                client._fire('connect');
                client._fire('ready');
                await flushAsync();
                expect(flushed).toHaveBeenCalledTimes(1);

                // The retry succeeds and advances the epoch while peers' events still can't be heard.
                await vi.advanceTimersByTimeAsync(1100);
                await flushAsync();
                expect(client._store.get(EPOCH_KEY)).toBe('1');
                expect(flushed).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it('flushes when the subscription returns after a later write cleared the refused replay', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            client.del.mockRejectedValueOnce(new Error('READONLY You can\'t write against a read only replica.'));

            client._fire('close');
            sub._fire('close');
            await provider.Remove('k1', 'RunViewCache');
            client._fire('connect');
            client._fire('ready');
            await flushAsync();
            expect(flushed).toHaveBeenCalledTimes(1);

            // Nothing is left to replay, and this write's own epoch bump makes the epochs match.
            await provider.SetItem('k1', { v: 1 }, 'RunViewCache');
            await flushAsync();
            sub._fire('connect');
            sub._fire('ready');
            await flushAsync();

            expect(flushed).toHaveBeenCalledTimes(2);
        });

        it('still flushes when the subscription is confirmed while the epoch is being read', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);
            client.del.mockRejectedValueOnce(new Error('READONLY You can\'t write against a read only replica.'));

            client._fire('close');
            sub._fire('close');
            await provider.Remove('k1', 'RunViewCache');
            client._fire('connect');
            client._fire('ready');
            await flushAsync();
            await provider.SetItem('k1', { v: 1 }, 'RunViewCache');
            await flushAsync();
            expect(flushed).toHaveBeenCalledTimes(1);

            // The two connections answer independently, so SUBSCRIBE can overtake the epoch read.
            let answerEpochRead: () => void = () => undefined;
            client.get.mockImplementationOnce((key: string) => new Promise(resolve => {
                answerEpochRead = () => resolve(client._store.get(key) ?? null);
            }));
            const subscribes = sub.subscribe.mock.calls.length;
            sub._fire('connect');
            sub._fire('ready');
            await flushAsync();
            expect(sub.subscribe.mock.calls.length).toBeGreaterThan(subscribes);
            expect(flushed).toHaveBeenCalledTimes(1);

            answerEpochRead();
            await flushAsync();
            expect(flushed).toHaveBeenCalledTimes(2);
        });

        it('flushes on every outage whose epoch cannot be read', async () => {
            const { provider, sub, client } = await withSubscriber();
            const flushed = vi.fn();
            provider.OnReconciliationRequired(flushed);

            for (const outage of [1, 2]) {
                client.get.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));
                sub._fire('close');
                sub._fire('connect');
                await flushAsync();
                expect(flushed).toHaveBeenCalledTimes(outage);
            }
        });

        it('keeps answering reads for unaffected keys while a replay is in flight', async () => {
            const { provider, client } = await withSubscriber();
            client._store.set('mj:RunViewCache:k1', JSON.stringify({ v: 'OLD' }));
            client._store.set('mj:RunViewCache:k2', JSON.stringify({ v: 'GOOD' }));
            client.del.mockImplementationOnce(() => new Promise<number>(() => undefined));

            client._fire('close');
            await provider.Remove('k1', 'RunViewCache');
            client._fire('connect');
            client._fire('ready');
            await Promise.resolve();

            expect(await provider.GetItem('k1', 'RunViewCache')).toBeNull();
            expect(await provider.GetItem('k2', 'RunViewCache')).toEqual({ v: 'GOOD' });
        });

        it('retries the group when EVAL is denied and the SMEMBERS fallback fails', async () => {
            vi.useFakeTimers();
            try {
                const { provider, client } = await withSubscriber();
                client._store.set('mj:RunViewCache:slot-a', JSON.stringify({ v: 'OLD' }));
                client._sets.set('mj:__group__:RunViewCache:Users', new Set(['slot-a']));
                client.eval.mockRejectedValueOnce(new Error('NOPERM this user has no permissions to run the eval command'));
                client.smembers.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));

                expect(await provider.GetIndexGroupKeys('RunViewCache', 'Users')).toEqual([]);
                await vi.advanceTimersByTimeAsync(1100);
                await flushAsync();

                expect(client._store.has('mj:RunViewCache:slot-a')).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        });

        it('clears the dirty mark when a row-delta write succeeds but is published as a full set', async () => {
            const { provider, client } = await withSubscriber();
            client.pipeline.mockImplementationOnce(() => ({
                setex: vi.fn().mockReturnThis(),
                exec: vi.fn().mockResolvedValue([[new Error('OOM command not allowed'), null]]),
            }));
            await provider.SetItem('k1', { v: 1 }, 'RunViewCache', { ttlSeconds: 60 });

            const tx = {
                pttl: vi.fn(),
                setex: vi.fn((k: string, _ttl: number, v: string) => { client._store.set(k, v); }),
                exec: vi.fn().mockResolvedValue([[null, -2], [null, 'OK']]),
            };
            Object.assign(client, { multi: () => tx });
            await provider.SetItem('k1', { v: 2 }, 'RunViewCache', { ttlSeconds: 60, pubSubAction: 'row_delta', pubSubData: '{}' });

            expect(await provider.GetItem('k1', 'RunViewCache')).toEqual({ v: 2 });
        });

        it('full namespace cache clear does not delete sibling-prefix or rate-limiter keys outside cache categories', async () => {
            const { provider, sub, client } = await withSubscriber({
                maxPendingInvalidationCategories: 2,
            });
            client._store.set('mj:Cat1:a', '"old"');
            client._store.set('mj:Cat2:b', '"old"');
            client._store.set('mj:Cat3:c', '"old"');
            client._store.set('mj:RunViewCache:d', '"old"');
            // Unrelated keys sharing the "mj:" prefix (sibling staging instance + public rate limiter)
            client._store.set('mj:staging:RunViewCache:keep', '"keep-staging"');
            client._store.set('mj:pub:rl:127.0.0.1', '42');
            client._store.set(EPOCH_KEY, '1');

            client._fire('close');
            sub._fire('close');
            await provider.ClearCategory('Cat1');
            await provider.ClearCategory('Cat2');
            await provider.ClearCategory('Cat3');

            client._fire('connect');
            client._fire('ready');
            sub._fire('connect');
            await flushAsync();

            expect(client._store.has('mj:Cat1:a')).toBe(false);
            expect(client._store.has('mj:RunViewCache:d')).toBe(false);
            expect(client._store.get('mj:staging:RunViewCache:keep')).toBe('"keep-staging"');
            expect(client._store.get('mj:pub:rl:127.0.0.1')).toBe('42');
        });
    });
});

describe('RedisLocalStorageProvider — a connected but saturated Redis', () => {
    let RedisLocalStorageProvider: typeof import('../RedisLocalStorageProvider.js').RedisLocalStorageProvider;
    let RedisCtor: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        constructed = [];
        vi.clearAllMocks();
        RedisLocalStorageProvider = (await import('../RedisLocalStorageProvider.js')).RedisLocalStorageProvider;
        RedisCtor = (await import('ioredis')).default as unknown as ReturnType<typeof vi.fn>;
    });

    function connected(config: Record<string, unknown> = {}) {
        const provider = new RedisLocalStorageProvider({
            url: 'redis://localhost:6379',
            keyPrefix: 'mj',
            enableLogging: false,
            ...config,
        });
        const client = constructed[0];
        client._fire('connect');
        client._fire('ready');
        return { provider, client };
    }

    const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

    it('answers a GET that never settles as a miss after the default 2000 ms', async () => {
        vi.useFakeTimers();
        try {
            const { provider, client } = connected();
            client.get.mockImplementation(() => never<string | null>());

            let settled = false;
            const read = provider.GetItem('k', 'RunViewCache').then(v => { settled = true; return v; });
            await vi.advanceTimersByTimeAsync(1999);
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            await expect(read).resolves.toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('applies a configured timeout to MGET, the index-group read and the category scan', async () => {
        vi.useFakeTimers();
        try {
            const { provider, client } = connected({ readTimeoutMs: 50 });
            client.mget.mockImplementation(() => never<(string | null)[]>());
            client.eval.mockImplementation(() => never<unknown>());

            const many = provider.GetItems(['a', 'b'], 'RunViewCache');
            const group = provider.GetIndexGroupKeys('RunViewCache', 'Users');
            await vi.advanceTimersByTimeAsync(50);

            const result = await many;
            expect(result.get('a')).toBeNull();
            expect(result.get('b')).toBeNull();
            await expect(group).resolves.toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('removes the slots a timed-out index-group read finds once Redis answers', async () => {
        vi.useFakeTimers();
        try {
            const { provider, client } = connected({ readTimeoutMs: 50 });
            let release: (v: unknown) => void = () => undefined;
            client.eval.mockImplementation(() => new Promise<unknown>(r => { release = r; }));

            const group = provider.GetIndexGroupKeys('RunViewCache', 'Users');
            await vi.advanceTimersByTimeAsync(50);
            await expect(group).resolves.toEqual([]);
            expect(client.del).not.toHaveBeenCalled();

            release(['peer-a', 'peer-b']);
            await vi.advanceTimersByTimeAsync(0);
            expect(client.del).toHaveBeenCalledWith('mj:RunViewCache:peer-a');
            expect(client.del).toHaveBeenCalledWith('mj:RunViewCache:peer-b');
        } finally {
            vi.useRealTimers();
        }
    });

    it('waits without a limit when readTimeoutMs is 0', async () => {
        vi.useFakeTimers();
        try {
            const { provider, client } = connected({ readTimeoutMs: 0 });
            let release: (v: string | null) => void = () => undefined;
            client.get.mockImplementation(() => new Promise<string | null>(r => { release = r; }));

            let settled = false;
            const read = provider.GetItem('k').then(v => { settled = true; return v; });
            await vi.advanceTimersByTimeAsync(60000);
            expect(settled).toBe(false);
            release(JSON.stringify({ x: 1 }));
            await expect(read).resolves.toEqual({ x: 1 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a read that answers in time is unaffected', async () => {
        const { provider, client } = connected();
        client._store.set('mj:RunViewCache:k', JSON.stringify({ rows: 3 }));
        await expect(provider.GetItem('k', 'RunViewCache')).resolves.toEqual({ rows: 3 });
    });

    it('passes options to the client and the subscriber on the URL path too', async () => {
        const provider = new RedisLocalStorageProvider({
            url: 'redis://localhost:6379',
            options: { connectTimeout: 1234, enableOfflineQueue: true },
            enablePubSub: true,
            enableLogging: false,
        });
        await provider.StartListening().catch(() => undefined);

        const urlCalls = RedisCtor.mock.calls.filter(c => c[0] === 'redis://localhost:6379');
        expect(urlCalls.length).toBeGreaterThanOrEqual(2); // command client + subscriber
        for (const call of urlCalls) {
            const opts = call[1] as Record<string, unknown>;
            expect(opts.connectTimeout).toBe(1234);
            expect(opts.maxRetriesPerRequest).toBeNull(); // the MJ defaults stay underneath
        }
    });
});
