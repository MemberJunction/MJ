/**
 * @fileoverview Sliding-window in-memory public rate limiter used standalone in
 * single-instance / test environments and as the automatic fail-safe fallback
 * when Redis is unavailable.
 *
 * @module @memberjunction/server/publicEdge
 */

import {
    NormalizePublicRateLimitPolicy,
    type PublicRateLimitDecision,
    type PublicRateLimitPolicy,
} from '@memberjunction/global';

/**
 * Common interface implemented by both {@link RedisPublicRateLimiter} and
 * {@link InMemoryPublicRateLimiter}.
 */
export interface IPublicRateLimiter {
    /**
     * Checks whether a request for `key` fits within `policy` at `nowMs` and consumes
     * one slot when admitted.
     */
    CheckAndConsume(key: string, policy: PublicRateLimitPolicy, nowMs?: number): Promise<PublicRateLimitDecision>;

    /**
     * Clears any recorded rate-limit state for `key`.
     */
    Reset?(key: string): Promise<void>;
}

/** 1-second sub-window used when `PublicRateLimitPolicy.BurstMax` is configured. */
export const DEFAULT_BURST_SUBWINDOW_MS = 1_000; // ProtocolLimit: 1-second sub-window for short-burst ceiling enforcement

/** Milliseconds per second used when converting window durations to HTTP `Retry-After` seconds. */
const MS_PER_SECOND = 1_000; // Unit conversion: milliseconds per second for Retry-After header calculation

/** Interval (in `CheckAndConsume` calls) between lazy expired-bucket sweeps. */
const EXPIRED_BUCKET_SWEEP_INTERVAL = 256; // Tuning: amortizes idle bucket GC across calls

/** Default maximum tracked rate-limit buckets in memory to prevent unbounded growth under key-rotation floods. */
export const DEFAULT_MAX_RATE_LIMIT_BUCKETS = 10_000; // ResourceGuard: bounds in-memory rate-limit buckets against OOM from rotating keys

/**
 * Constructor options for {@link InMemoryPublicRateLimiter}.
 */
export interface InMemoryPublicRateLimiterOptions {
    /** Maximum tracked bucket keys in process memory (defaults to `10_000`). */
    MaxBuckets?: number;
}

interface BucketEntry {
    Timestamps: number[];
    WindowMs: number;
}

/**
 * Deterministic sliding-window log rate limiter backed by process memory.
 * Prunes expired timestamps on every check, sweeps idle buckets by TTL, and
 * bounds total tracked bucket count so rotating keys cannot cause unbounded
 * memory growth.
 */
export class InMemoryPublicRateLimiter implements IPublicRateLimiter {
    private readonly buckets = new Map<string, BucketEntry>();
    private readonly maxBuckets: number;
    private checksSinceSweep = 0;

    constructor(options: InMemoryPublicRateLimiterOptions = {}) {
        this.maxBuckets = Math.max(1, Math.floor(options.MaxBuckets ?? DEFAULT_MAX_RATE_LIMIT_BUCKETS));
    }

    /**
     * Evaluates `key` against `policy` using a sliding-window timestamp log and
     * records the timestamp if admitted.
     */
    public async CheckAndConsume(
        key: string,
        policy: PublicRateLimitPolicy,
        nowMs: number = Date.now(),
    ): Promise<PublicRateLimitDecision> {
        const normalized = NormalizePublicRateLimitPolicy(policy);
        const windowMs = normalized.WindowMs;
        const maxRequests = normalized.MaxRequests;

        this.checksSinceSweep++;
        if (this.checksSinceSweep >= EXPIRED_BUCKET_SWEEP_INTERVAL) {
            this.checksSinceSweep = 0;
            this.pruneExpiredBuckets(nowMs);
        }

        if (maxRequests <= 0) {
            return {
                Allowed: false,
                Limit: 0,
                Remaining: 0,
                ResetAtEpochMs: nowMs + windowMs,
                RetryAfterSeconds: Math.max(1, Math.ceil(windowMs / MS_PER_SECOND)),
                Backend: 'memory',
                Key: key,
            };
        }

        const windowStart = nowMs - windowMs;
        let bucket = this.buckets.get(key);
        if (!bucket) {
            this.ensureBucketCapacity(nowMs);
            bucket = { Timestamps: [], WindowMs: windowMs };
            this.buckets.set(key, bucket);
        } else {
            // Refresh LRU recency so active buckets stay tracked ahead of idle ones
            this.buckets.delete(key);
            this.buckets.set(key, bucket);
            bucket.WindowMs = windowMs;
            // Remove entries at or before the sliding cutoff `(nowMs - windowMs, nowMs]`
            while (bucket.Timestamps.length > 0 && bucket.Timestamps[0] <= windowStart) {
                bucket.Timestamps.shift();
            }
        }

        const currentCount = bucket.Timestamps.length;
        if (currentCount >= maxRequests) {
            const oldestMs = bucket.Timestamps[0] ?? nowMs;
            const resetAtMs = oldestMs + windowMs;
            const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / MS_PER_SECOND));
            return {
                Allowed: false,
                Limit: maxRequests,
                Remaining: 0,
                ResetAtEpochMs: resetAtMs,
                RetryAfterSeconds: retryAfterSeconds,
                Backend: 'memory',
                Key: key,
            };
        }

        // Enforce optional sub-window burst ceiling before recording the request
        if (normalized.BurstMax != null && normalized.BurstMax > 0) {
            const burstWindowMs = Math.min(windowMs, DEFAULT_BURST_SUBWINDOW_MS);
            const burstCutoff = nowMs - burstWindowMs;
            let burstCount = 0;
            for (let i = bucket.Timestamps.length - 1; i >= 0; i--) {
                if (bucket.Timestamps[i] > burstCutoff) {
                    burstCount++;
                } else {
                    break;
                }
            }
            if (burstCount >= normalized.BurstMax) {
                const resetAtMs = nowMs + burstWindowMs;
                return {
                    Allowed: false,
                    Limit: maxRequests,
                    Remaining: 0,
                    ResetAtEpochMs: resetAtMs,
                    RetryAfterSeconds: Math.max(1, Math.ceil(burstWindowMs / MS_PER_SECOND)),
                    Backend: 'memory',
                    Key: key,
                };
            }
        }

        bucket.Timestamps.push(nowMs);
        const remaining = Math.max(0, maxRequests - bucket.Timestamps.length);
        const oldestAfterMs = bucket.Timestamps[0] ?? nowMs;

        return {
            Allowed: true,
            Limit: maxRequests,
            Remaining: remaining,
            ResetAtEpochMs: oldestAfterMs + windowMs,
            RetryAfterSeconds: 0,
            Backend: 'memory',
            Key: key,
        };
    }

    /**
     * Removes rate-limit state for a single bucket key.
     */
    public async Reset(key: string): Promise<void> {
        this.buckets.delete(key);
    }

    /**
     * Clears all stored rate-limit buckets.
     */
    public Clear(): void {
        this.buckets.clear();
        this.checksSinceSweep = 0;
    }

    /**
     * Number of active bucket keys currently tracked in memory.
     */
    public get BucketCount(): number {
        return this.buckets.size;
    }

    private ensureBucketCapacity(nowMs: number): void {
        if (this.buckets.size < this.maxBuckets) {
            return;
        }
        this.pruneExpiredBuckets(nowMs);
        while (this.buckets.size >= this.maxBuckets) {
            const oldestKey = this.buckets.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            this.buckets.delete(oldestKey);
        }
    }

    private pruneExpiredBuckets(nowMs: number): void {
        for (const [bucketKey, entry] of this.buckets.entries()) {
            const latest = entry.Timestamps[entry.Timestamps.length - 1];
            if (latest === undefined || latest <= nowMs - entry.WindowMs) {
                this.buckets.delete(bucketKey);
            }
        }
    }
}
