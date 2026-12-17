import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * MJ-126 on `next`: MJAPI hands every provider the two-tier wrapper when Redis is configured, so
 * `UserCache` reaches the message channel only through it. These cases pin that the wrapper exposes
 * the Redis provider's pub/sub members and forwards their arguments, results and errors unchanged.
 */

vi.mock('@memberjunction/core', () => ({
    LogStatus: vi.fn(),
    LogError: vi.fn(),
    LogStatusEx: vi.fn(),
    LocalCacheManager: { Instance: {} },
}));

vi.mock('@memberjunction/global', () => ({
    MJGlobal: { Instance: { ProcessUUID: 'test-server-00000000-0000-4000-a000-000000000002' } },
}));

/** The ioredis members the provider's channel subscribe path touches; one instance per connection. */
function createMockRedisInstance(): Record<string, unknown> {
    return {
        publish: vi.fn().mockResolvedValue(1),
        subscribe: vi.fn().mockResolvedValue('OK'),
        unsubscribe: vi.fn().mockResolvedValue('OK'),
        psubscribe: vi.fn().mockResolvedValue('OK'),
        punsubscribe: vi.fn().mockResolvedValue('OK'),
        on: vi.fn(function (this: Record<string, unknown>) { return this; }),
        once: vi.fn(function (this: Record<string, unknown>) { return this; }),
        removeAllListeners: vi.fn(function (this: Record<string, unknown>) { return this; }),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
    };
}

vi.mock('ioredis', () => {
    function MockRedis(): Record<string, unknown> {
        return createMockRedisInstance();
    }
    return { default: MockRedis };
});

import { RedisLocalStorageProvider } from '../RedisLocalStorageProvider.js';
import { TwoTierCacheStorageProvider } from '../TwoTierCacheStorageProvider.js';

const created: RedisLocalStorageProvider[] = [];
function redis(enablePubSub: boolean): RedisLocalStorageProvider {
    const p = new RedisLocalStorageProvider({ enablePubSub, enableLogging: false, keyPrefix: 'mj' });
    created.push(p);
    return p;
}

afterEach(async () => {
    vi.restoreAllMocks();
    for (const p of created.splice(0)) await p.Disconnect();
});

describe('TwoTierCacheStorageProvider pub/sub pass-through (MJ-126)', () => {
    it("IsPubSubEnabled reports the Redis provider's enablePubSub setting", () => {
        expect(new TwoTierCacheStorageProvider(redis(true)).IsPubSubEnabled).toBe(true);
        expect(new TwoTierCacheStorageProvider(redis(false)).IsPubSubEnabled).toBe(false);
    });

    it('PublishMessageAndWait and SubscribeToChannel reach the Redis provider with the same arguments and return its result', async () => {
        const inner = redis(true);
        const wrapper = new TwoTierCacheStorageProvider(inner);

        const publish = vi.spyOn(inner, 'PublishMessageAndWait').mockResolvedValueOnce(3).mockResolvedValueOnce(0);
        expect(await wrapper.PublishMessageAndWait('mj-user-cache-users-changed', '{"UserIDs":["a"]}')).toBe(3);
        expect(await wrapper.PublishMessageAndWait('other', 'x')).toBe(0); // Redis unreachable: 0, not a throw
        expect(publish.mock.calls).toEqual([['mj-user-cache-users-changed', '{"UserIDs":["a"]}'], ['other', 'x']]);

        const unsubscribe = (): void => undefined;
        const handler = vi.fn();
        const subscribe = vi.spyOn(inner, 'SubscribeToChannel').mockResolvedValueOnce(unsubscribe);
        expect(await wrapper.SubscribeToChannel('mj-user-cache-users-changed', handler)).toBe(unsubscribe);
        expect(subscribe).toHaveBeenCalledWith('mj-user-cache-users-changed', handler);

        const outage = new Error('Redis is unreachable; cannot subscribe to "mj-user-cache-users-changed" until it reconnects');
        subscribe.mockRejectedValueOnce(outage);
        await expect(wrapper.SubscribeToChannel('mj-user-cache-users-changed', handler)).rejects.toBe(outage);

        const rejected = new Error('Redis pub/sub: cannot publish');
        publish.mockRejectedValueOnce(rejected);
        await expect(wrapper.PublishMessageAndWait('other', 'x')).rejects.toBe(rejected);
    });

    it('an unsubscribe returned through the wrapper removes the Redis handler', async () => {
        const inner = redis(true);
        const wrapper = new TwoTierCacheStorageProvider(inner);
        const handler = vi.fn();
        const dispatch = (message: string): void =>
            (inner as unknown as { dispatchChannelMessage: (c: string, m: string) => void }) // test seam: the subscriber's message path
                .dispatchChannelMessage('mj:mj-user-cache-users-changed', message);

        const unsubscribe = await wrapper.SubscribeToChannel('mj-user-cache-users-changed', handler);
        dispatch('first');
        expect(handler).toHaveBeenCalledWith('first');

        unsubscribe();
        dispatch('second');
        expect(handler).toHaveBeenCalledTimes(1);
        const subscriber = (inner as unknown as { _subscriber: { unsubscribe: ReturnType<typeof vi.fn> } })._subscriber; // test seam: the subscriber connection
        expect(subscriber.unsubscribe).toHaveBeenCalledWith('mj:mj-user-cache-users-changed');
    });
});
