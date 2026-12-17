/**
 * Unit tests for sliding-window rate limiters:
 * - {@link InMemoryPublicRateLimiter} sliding window, burst sub-window, expiry reset, and policy normalization
 * - {@link RedisPublicRateLimiter} atomic Lua ZSET script execution and clean automatic fallback to in-memory
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PublicRateLimitPolicy } from '@memberjunction/global';
import {
    InMemoryPublicRateLimiter,
    RedisPublicRateLimiter,
    SLIDING_WINDOW_ZSET_LUA_SCRIPT,
    type RedisEvalClient,
} from '../../publicEdge/index.js';

const BASE_EPOCH_MS = 1_700_000_000_000;
const MINUTE_WINDOW_MS = 60_000;
const SHORT_WINDOW_MS = 60_000;

class FakeRedisZsetClient implements RedisEvalClient {
    public status = 'ready';
    public Calls: Array<{ Script: string; NumKeys: number; Args: Array<string | number> }> = [];
    private readonly zsets = new Map<string, Array<{ Score: number; Member: string }>>();

    public async eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown> {
        this.Calls.push({ Script: script, NumKeys: numkeys, Args: args });
        const key = String(args[0]);
        const now = Number(args[1]);
        const window = Number(args[2]);
        const limit = Number(args[3]);
        const member = String(args[4]);
        const burstMax = Number(args[5] ?? 0);
        const burstWindow = Number(args[6] ?? 0);

        const entries = (this.zsets.get(key) ?? []).filter((entry) => entry.Score > now - window);
        entries.sort((a, b) => a.Score - b.Score);
        this.zsets.set(key, entries);

        const current = entries.length;
        if (current >= limit) {
            const oldestScore = entries[0]?.Score ?? now;
            return [0, 0, oldestScore + window, current];
        }

        if (burstMax > 0 && burstWindow > 0) {
            const burstStart = now - burstWindow;
            const burstCount = entries.filter((entry) => entry.Score > burstStart).length;
            if (burstCount >= burstMax) {
                return [0, 0, now + burstWindow, current];
            }
        }

        entries.push({ Score: now, Member: member });
        entries.sort((a, b) => a.Score - b.Score);
        const oldestAfter = entries[0]?.Score ?? now;
        const remaining = Math.max(0, limit - (current + 1));
        return [1, remaining, oldestAfter + window, current + 1];
    }

    public async del(...keys: string[]): Promise<number> {
        let deleted = 0;
        for (const key of keys) {
            if (this.zsets.delete(key)) {
                deleted++;
            }
        }
        return deleted;
    }
}

describe('InMemoryPublicRateLimiter', () => {
    let limiter: InMemoryPublicRateLimiter;

    beforeEach(() => {
        limiter = new InMemoryPublicRateLimiter();
    });

    it('admits requests within the sliding window and blocks once limit is exhausted', async () => {
        const policy: PublicRateLimitPolicy = { MaxRequests: 3, WindowMs: MINUTE_WINDOW_MS };

        const d1 = await limiter.CheckAndConsume('ip:1.2.3.4', policy, BASE_EPOCH_MS);
        const d2 = await limiter.CheckAndConsume('ip:1.2.3.4', policy, BASE_EPOCH_MS + 10_000);
        const d3 = await limiter.CheckAndConsume('ip:1.2.3.4', policy, BASE_EPOCH_MS + 20_000);
        const d4 = await limiter.CheckAndConsume('ip:1.2.3.4', policy, BASE_EPOCH_MS + 30_000);

        expect(d1.Allowed).toBe(true);
        expect(d1.Remaining).toBe(2);
        expect(d1.Backend).toBe('memory');

        expect(d2.Allowed).toBe(true);
        expect(d2.Remaining).toBe(1);

        expect(d3.Allowed).toBe(true);
        expect(d3.Remaining).toBe(0);

        expect(d4.Allowed).toBe(false);
        expect(d4.Remaining).toBe(0);
        expect(d4.RetryAfterSeconds).toBe(30);

        // Once the oldest request falls outside the 60s sliding window, a new slot opens
        const d5 = await limiter.CheckAndConsume('ip:1.2.3.4', policy, BASE_EPOCH_MS + SHORT_WINDOW_MS + 1);
        expect(d5.Allowed).toBe(true);
        expect(d5.Remaining).toBe(0);
    });

    it('enforces BurstMax within the 1-second burst sub-window', async () => {
        const policy: PublicRateLimitPolicy = { MaxRequests: 10, WindowMs: MINUTE_WINDOW_MS, BurstMax: 2 };

        const b1 = await limiter.CheckAndConsume('burst-key', policy, BASE_EPOCH_MS);
        const b2 = await limiter.CheckAndConsume('burst-key', policy, BASE_EPOCH_MS + 100);
        const b3 = await limiter.CheckAndConsume('burst-key', policy, BASE_EPOCH_MS + 200);

        expect(b1.Allowed).toBe(true);
        expect(b2.Allowed).toBe(true);
        expect(b3.Allowed).toBe(false);
        expect(b3.RetryAfterSeconds).toBeGreaterThanOrEqual(1);

        // After 1 second passes, burst sub-window clears while full window still counts 2/10
        const b4 = await limiter.CheckAndConsume('burst-key', policy, BASE_EPOCH_MS + 1_250);
        expect(b4.Allowed).toBe(true);
        expect(b4.Remaining).toBe(7);
    });

    it('honors custom non-default WindowMs durations rather than falling back to 60s', async () => {
        const policy: PublicRateLimitPolicy = { MaxRequests: 1, WindowMs: 10_000 };
        const d1 = await limiter.CheckAndConsume('short-win', policy, BASE_EPOCH_MS);
        const d2 = await limiter.CheckAndConsume('short-win', policy, BASE_EPOCH_MS + 5_000);
        const d3 = await limiter.CheckAndConsume('short-win', policy, BASE_EPOCH_MS + 10_001);

        expect(d1.Allowed).toBe(true);
        expect(d2.Allowed).toBe(false);
        expect(d2.RetryAfterSeconds).toBe(5);
        expect(d3.Allowed).toBe(true);
    });

    it('supports Reset() to clear accumulated window state for a key', async () => {
        const policy: PublicRateLimitPolicy = { MaxRequests: 1, WindowMs: MINUTE_WINDOW_MS };
        await limiter.CheckAndConsume('reset-key', policy, BASE_EPOCH_MS);
        const blocked = await limiter.CheckAndConsume('reset-key', policy, BASE_EPOCH_MS + 10);
        expect(blocked.Allowed).toBe(false);

        await limiter.Reset('reset-key');
        const afterReset = await limiter.CheckAndConsume('reset-key', policy, BASE_EPOCH_MS + 20);
        expect(afterReset.Allowed).toBe(true);
    });

    it('Finding 3: bounds total tracked buckets under rotating-key floods and opportunistically prunes expired entries', async () => {
        const bounded = new InMemoryPublicRateLimiter({ MaxBuckets: 5 });
        const policy: PublicRateLimitPolicy = { MaxRequests: 2, WindowMs: 10_000 };

        for (let i = 0; i < 20; i++) {
            const res = await bounded.CheckAndConsume(`rot-${i}`, policy, BASE_EPOCH_MS + i * 10);
            expect(res.Allowed).toBe(true);
        }
        expect(bounded.BucketCount).toBeLessThanOrEqual(5);

        // Once old buckets expire, opportunistic pruning reclaims them cleanly before adding new keys
        const fresh = await bounded.CheckAndConsume('fresh-key', policy, BASE_EPOCH_MS + 30_000);
        expect(fresh.Allowed).toBe(true);
        expect(bounded.BucketCount).toBe(1);
    });
});

describe('RedisPublicRateLimiter', () => {
    it('executes the atomic Lua ZSET sliding-window script with ZREMRANGEBYSCORE, ZADD, and PEXPIRE', async () => {
        expect(SLIDING_WINDOW_ZSET_LUA_SCRIPT).toContain('ZREMRANGEBYSCORE');
        expect(SLIDING_WINDOW_ZSET_LUA_SCRIPT).toContain('ZCARD');
        expect(SLIDING_WINDOW_ZSET_LUA_SCRIPT).toContain('ZADD');
        expect(SLIDING_WINDOW_ZSET_LUA_SCRIPT).toContain('PEXPIRE');

        const redis = new FakeRedisZsetClient();
        const limiter = new RedisPublicRateLimiter({ Client: redis, KeyPrefix: 'mj:test:rl' });
        const policy: PublicRateLimitPolicy = { MaxRequests: 2, WindowMs: MINUTE_WINDOW_MS, BurstMax: 2 };

        const first = await limiter.CheckAndConsume('endpoint:pk_1:ip:203.0.113.5', policy, BASE_EPOCH_MS);
        const second = await limiter.CheckAndConsume('endpoint:pk_1:ip:203.0.113.5', policy, BASE_EPOCH_MS + 2_000);
        const third = await limiter.CheckAndConsume('endpoint:pk_1:ip:203.0.113.5', policy, BASE_EPOCH_MS + 3_000);

        expect(redis.Calls).toHaveLength(3);
        expect(redis.Calls[0]?.Script).toBe(SLIDING_WINDOW_ZSET_LUA_SCRIPT);
        expect(redis.Calls[0]?.NumKeys).toBe(1);
        expect(redis.Calls[0]?.Args[0]).toBe('mj:test:rl:endpoint:pk_1:ip:203.0.113.5');

        expect(first.Allowed).toBe(true);
        expect(first.Backend).toBe('redis');
        expect(first.Remaining).toBe(1);

        expect(second.Allowed).toBe(true);
        expect(second.Backend).toBe('redis');
        expect(second.Remaining).toBe(0);

        expect(third.Allowed).toBe(false);
        expect(third.Backend).toBe('redis');
        expect(third.RetryAfterSeconds).toBe(57);
    });

    it('falls back cleanly to InMemoryPublicRateLimiter when Redis client is null or disconnected', async () => {
        const disconnectedClient: RedisEvalClient = {
            status: 'reconnecting',
            eval: vi.fn(async () => {
                throw new Error('should not invoke eval while reconnecting');
            }),
        };

        const limiter = new RedisPublicRateLimiter({ Client: disconnectedClient });
        const policy: PublicRateLimitPolicy = { MaxRequests: 2, WindowMs: MINUTE_WINDOW_MS };

        const r1 = await limiter.CheckAndConsume('anon:k1', policy, BASE_EPOCH_MS);
        const r2 = await limiter.CheckAndConsume('anon:k1', policy, BASE_EPOCH_MS + 1_000);
        const r3 = await limiter.CheckAndConsume('anon:k1', policy, BASE_EPOCH_MS + 2_000);

        expect(disconnectedClient.eval).not.toHaveBeenCalled();
        expect(r1.Backend).toBe('memory');
        expect(r1.Allowed).toBe(true);
        expect(r2.Allowed).toBe(true);
        expect(r3.Allowed).toBe(false);
        expect(r3.Backend).toBe('memory');
    });

    it('automatically degrades to in-memory on Lua eval error and recovers after cooldown', async () => {
        let shouldFail = true;
        const inner = new FakeRedisZsetClient();
        const flakyClient: RedisEvalClient = {
            status: 'ready',
            eval: async (script: string, numkeys: number, ...args: Array<string | number>) => {
                if (shouldFail) {
                    throw new Error('ECONNRESET');
                }
                return inner.eval(script, numkeys, ...args);
            },
            del: (...keys: string[]) => inner.del(...keys),
        };

        const fallback = new InMemoryPublicRateLimiter();
        const limiter = new RedisPublicRateLimiter({
            Client: flakyClient,
            FallbackLimiter: fallback,
            RecoveryCooldownMs: 5_000,
        });
        const policy: PublicRateLimitPolicy = { MaxRequests: 2, WindowMs: MINUTE_WINDOW_MS };

        // First call fails on Redis and seamlessly falls back to in-memory without dropping enforcement
        const f1 = await limiter.CheckAndConsume('k-flaky', policy, BASE_EPOCH_MS);
        expect(f1.Allowed).toBe(true);
        expect(f1.Backend).toBe('memory');

        // Within cooldown: continues enforcing via fallback without throwing
        const f2 = await limiter.CheckAndConsume('k-flaky', policy, BASE_EPOCH_MS + 1_000);
        const f3 = await limiter.CheckAndConsume('k-flaky', policy, BASE_EPOCH_MS + 2_000);
        expect(f2.Allowed).toBe(true);
        expect(f3.Allowed).toBe(false);
        expect(f3.Backend).toBe('memory');

        // After Redis recovers and cooldown expires, resumes Redis Lua execution
        shouldFail = false;
        const recovered = await limiter.CheckAndConsume('k-flaky', policy, BASE_EPOCH_MS + 6_000);
        expect(recovered.Allowed).toBe(true);
        expect(recovered.Backend).toBe('redis');

        await limiter.Reset('k-flaky');
        expect(inner.Calls.length).toBe(1);
    });
});
