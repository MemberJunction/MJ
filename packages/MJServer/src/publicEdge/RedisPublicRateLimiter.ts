/**
 * @fileoverview Atomic Redis Lua ZSET sliding-window rate limiter with deterministic
 * fallback to {@link InMemoryPublicRateLimiter} when Redis is disconnected or errors.
 *
 * @module @memberjunction/server/publicEdge
 */

import { randomBytes } from 'node:crypto';
import { LogError } from '@memberjunction/core';
import {
    NormalizePublicRateLimitPolicy,
    type PublicRateLimitDecision,
    type PublicRateLimitPolicy,
} from '@memberjunction/global';
import type { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import {
    DEFAULT_BURST_SUBWINDOW_MS,
    InMemoryPublicRateLimiter,
    type IPublicRateLimiter,
} from './InMemoryPublicRateLimiter.js';

/** Default Redis key prefix for public-edge sliding-window ZSET buckets. */
export const DEFAULT_REDIS_RATE_LIMIT_KEY_PREFIX = 'mj:pub:rl';

/** Default cooldown (ms) before probing Redis again after an execution error. */
export const DEFAULT_REDIS_RECOVERY_COOLDOWN_MS = 5_000; // Tuning: 5s cooldown avoids hammering a down Redis socket while auto-recovering

/** Milliseconds per second used when converting window durations to HTTP `Retry-After` seconds. */
const MS_PER_SECOND = 1_000; // Unit conversion: milliseconds per second for Retry-After header calculation

/**
 * Atomic Lua script executing a sliding-window ZSET rate-limit check-and-add in Redis.
 *
 * KEYS[1]: ZSET key
 * ARGV[1]: nowMs (epoch milliseconds)
 * ARGV[2]: windowMs
 * ARGV[3]: maxRequests
 * ARGV[4]: unique member ID (`<nowMs>:<seq>:<rand>`)
 * ARGV[5]: burstMax (`0` when disabled)
 * ARGV[6]: burstWindowMs (`0` when disabled)
 *
 * Returns `{ allowed (0|1), remaining, resetAtEpochMs, count }`.
 */
export const SLIDING_WINDOW_ZSET_LUA_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local burstMax = tonumber(ARGV[5]) or 0
local burstWindow = tonumber(ARGV[6]) or 0

local windowStart = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
local current = redis.call('ZCARD', key)

if current >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = tonumber(oldest[2]) or now
  local resetAt = oldestScore + window
  return { 0, 0, resetAt, current }
end

if burstMax > 0 and burstWindow > 0 then
  local burstStart = now - burstWindow
  local burstCount = redis.call('ZCOUNT', key, '(' .. tostring(burstStart), '+inf')
  if burstCount >= burstMax then
    return { 0, 0, now + burstWindow, current }
  end
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)

local remaining = limit - (current + 1)
if remaining < 0 then
  remaining = 0
end

local oldestAfter = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldestScoreAfter = tonumber(oldestAfter[2]) or now
local resetAt = oldestScoreAfter + window
return { 1, remaining, resetAt, current + 1 }
`.trim();

/**
 * Minimal Redis client contract required for executing the atomic Lua ZSET script.
 * Satisfied by `ioredis` `Redis` instances (`redisProvider.Client`).
 */
export interface RedisEvalClient {
    /** Optional `ioredis` connection status (`'ready'`, `'reconnecting'`, `'close'`, `'end'`, etc.). */
    status?: string; // case-violation-ok-legacy-back-compat: mirrors ioredis Redis#status property
    /** Executes a Lua script on the Redis server (`EVAL script numkeys ...args`). */
    eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>; // case-violation-ok-legacy-back-compat: mirrors ioredis Redis#eval method
    /** Optional key deletion used by `Reset()`. */
    del?(...keys: string[]): Promise<number>; // case-violation-ok-legacy-back-compat: mirrors ioredis Redis#del method
}

/**
 * Configuration options for {@link RedisPublicRateLimiter}.
 */
export interface RedisPublicRateLimiterOptions {
    /** Direct Redis client implementing `eval()`. Takes precedence over `RedisProvider`. */
    Client?: RedisEvalClient | null;
    /** Optional `RedisLocalStorageProvider` whose `.Client` is used for `eval()`. */
    RedisProvider?: RedisLocalStorageProvider | null;
    /** Fallback in-memory limiter invoked automatically whenever Redis is unavailable. */
    FallbackLimiter?: InMemoryPublicRateLimiter;
    /** Key namespace prefix (defaults to `'mj:pub:rl'`). */
    KeyPrefix?: string;
    /** Milliseconds to stay in degraded in-memory mode after a Redis error before probing again. */
    RecoveryCooldownMs?: number;
    /** Optional callback notified whenever a request falls back from Redis to in-memory enforcement. */
    OnFallback?: (error: unknown, bucketKey: string) => void;
}

const DISCONNECTED_REDIS_STATUSES = new Set<string>(['close', 'end', 'reconnecting', 'wait', 'connecting']);

/**
 * Atomic distributed sliding-window rate limiter using a Redis ZSET Lua script,
 * degrading cleanly to {@link InMemoryPublicRateLimiter} when Redis is absent or
 * unreachable so rate-limit enforcement is never dropped.
 */
export class RedisPublicRateLimiter implements IPublicRateLimiter {
    private readonly client: RedisEvalClient | null;
    private readonly fallbackLimiter: InMemoryPublicRateLimiter;
    private readonly keyPrefix: string;
    private readonly recoveryCooldownMs: number;
    private readonly onFallback?: (error: unknown, bucketKey: string) => void;
    private degradedUntilMs = 0;
    private lastLoggedDegradationAtMs = 0;
    private memberSeq = 0;

    constructor(options: RedisPublicRateLimiterOptions = {}) {
        this.client = options.Client ?? options.RedisProvider?.Client ?? null;
        this.fallbackLimiter = options.FallbackLimiter ?? new InMemoryPublicRateLimiter();
        this.keyPrefix = options.KeyPrefix?.trim() || DEFAULT_REDIS_RATE_LIMIT_KEY_PREFIX;
        this.recoveryCooldownMs = options.RecoveryCooldownMs ?? DEFAULT_REDIS_RECOVERY_COOLDOWN_MS;
        this.onFallback = options.OnFallback;
    }

    /**
     * Exposes the fallback in-memory limiter for inspection or testing.
     */
    public get FallbackLimiter(): InMemoryPublicRateLimiter {
        return this.fallbackLimiter;
    }

    /**
     * True while the limiter is in its post-error Redis recovery cooldown or has no Redis client.
     */
    public get IsDegraded(): boolean {
        return !this.client || Date.now() < this.degradedUntilMs;
    }

    /**
     * Atomically evaluates and records one request against the Redis ZSET window,
     * falling back to {@link InMemoryPublicRateLimiter} if Redis is unavailable.
     */
    public async CheckAndConsume(
        key: string,
        policy: PublicRateLimitPolicy,
        nowMs: number = Date.now(),
    ): Promise<PublicRateLimitDecision> {
        const normalized = NormalizePublicRateLimitPolicy(policy);
        const prefix = normalized.KeyPrefix || this.keyPrefix;
        const fullKey = `${prefix}:${key}`;

        if (normalized.MaxRequests <= 0) {
            return {
                Allowed: false,
                Limit: 0,
                Remaining: 0,
                ResetAtEpochMs: nowMs + normalized.WindowMs,
                RetryAfterSeconds: Math.max(1, Math.ceil(normalized.WindowMs / MS_PER_SECOND)),
                Backend: this.client ? 'redis' : 'memory',
                Degraded: !this.client,
                Key: fullKey,
            };
        }

        if (!this.canAttemptRedis(nowMs)) {
            return this.runFallback(fullKey, normalized, nowMs, new Error('Redis client unavailable or in recovery cooldown'));
        }

        try {
            const member = this.nextUniqueMember(nowMs);
            const burstMax = normalized.BurstMax ?? 0;
            const burstWindowMs = burstMax > 0 ? Math.min(normalized.WindowMs, DEFAULT_BURST_SUBWINDOW_MS) : 0;

            const raw = await this.client!.eval(
                SLIDING_WINDOW_ZSET_LUA_SCRIPT,
                1,
                fullKey,
                String(nowMs),
                String(normalized.WindowMs),
                String(normalized.MaxRequests),
                member,
                String(burstMax),
                String(burstWindowMs),
            );

            const parsed = this.parseLuaResponse(raw, normalized, nowMs, fullKey);
            if (!parsed) {
                return this.runFallback(fullKey, normalized, nowMs, new Error('Malformed Redis Lua rate-limiter response'));
            }

            // Redis succeeded: clear any prior degradation window
            this.degradedUntilMs = 0;
            return parsed;
        } catch (err) {
            return this.runFallback(fullKey, normalized, nowMs, err);
        }
    }

    /**
     * Resets both the Redis key (when connected) and the fallback in-memory bucket for `key`.
     */
    public async Reset(key: string): Promise<void> {
        const fullKey = `${this.keyPrefix}:${key}`;
        await this.fallbackLimiter.Reset(fullKey);
        if (this.client && typeof this.client.del === 'function') {
            try {
                await this.client.del(fullKey);
            } catch {
                // Best-effort reset on Redis
            }
        }
    }

    private canAttemptRedis(nowMs: number): boolean {
        if (!this.client) {
            return false;
        }
        if (this.client.status && DISCONNECTED_REDIS_STATUSES.has(this.client.status.toLowerCase())) {
            return false;
        }
        if (this.degradedUntilMs > 0 && nowMs < this.degradedUntilMs) {
            return false;
        }
        return true;
    }

    private nextUniqueMember(nowMs: number): string {
        this.memberSeq = (this.memberSeq + 1) % Number.MAX_SAFE_INTEGER;
        return `${nowMs}:${this.memberSeq}:${randomBytes(4).toString('hex')}`;
    }

    private parseLuaResponse(
        raw: unknown,
        policy: PublicRateLimitPolicy,
        nowMs: number,
        fullKey: string,
    ): PublicRateLimitDecision | null {
        if (!Array.isArray(raw) || raw.length < 3) {
            return null;
        }
        const allowedNum = Number(raw[0]);
        const remainingNum = Number(raw[1]);
        const resetAtNum = Number(raw[2]);
        if (!Number.isFinite(allowedNum) || !Number.isFinite(remainingNum) || !Number.isFinite(resetAtNum)) {
            return null;
        }
        const allowed = allowedNum === 1;
        const remaining = Math.max(0, Math.floor(remainingNum));
        const resetAtEpochMs = Math.max(nowMs, Math.floor(resetAtNum));
        const retryAfterSeconds = allowed
            ? 0
            : Math.max(1, Math.ceil((resetAtEpochMs - nowMs) / MS_PER_SECOND));

        return {
            Allowed: allowed,
            Limit: policy.MaxRequests,
            Remaining: remaining,
            ResetAtEpochMs: resetAtEpochMs,
            RetryAfterSeconds: retryAfterSeconds,
            Backend: 'redis',
            Degraded: false,
            Key: fullKey,
        };
    }

    private async runFallback(
        fullKey: string,
        policy: PublicRateLimitPolicy,
        nowMs: number,
        error: unknown,
    ): Promise<PublicRateLimitDecision> {
        if (this.recoveryCooldownMs > 0 && nowMs >= this.degradedUntilMs) {
            this.degradedUntilMs = nowMs + this.recoveryCooldownMs;
        }
        if (this.onFallback) {
            this.onFallback(error, fullKey);
        } else if (nowMs - this.lastLoggedDegradationAtMs >= this.recoveryCooldownMs) {
            this.lastLoggedDegradationAtMs = nowMs;
            LogError(`[PublicEdge] Redis rate limiter unavailable; enforcing in-memory fallback (${error instanceof Error ? error.message : String(error)}).`);
        }

        const decision = await this.fallbackLimiter.CheckAndConsume(fullKey, policy, nowMs);
        return {
            ...decision,
            Backend: 'memory',
            Degraded: true,
        };
    }
}
