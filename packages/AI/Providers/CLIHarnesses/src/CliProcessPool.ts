import { BaseSingleton } from '@memberjunction/global';
import type {
    WarmPoolConfig,
    WarmPoolStats,
    WarmWorkerHandle,
    WarmWorkerKey,
    WarmWorkerLease,
} from './types.js';

interface PooledWorkerEntry {
    Worker: WarmWorkerHandle;
    CheckedOut: boolean;
    ActiveLease: WarmWorkerLease | null;
    TurnsUsed: number;
    IdleTimer: ReturnType<typeof setTimeout> | null;
    IdleTtlMs: number;
    MaxTurnsPerWorker: number;
}

/**
 * Produces a deterministic, collision-free string key combining vendor, account slot,
 * model, and effort so distinct accounts or models never share a warm worker.
 */
export function SerializeWarmWorkerKey(key: WarmWorkerKey): string {
    return JSON.stringify([
        key.VendorKey,
        key.AccountSlotKey,
        key.Model,
        key.Effort,
    ]);
}

/**
 * Process-wide singleton warm worker pool owned by {@link BaseHarnessLLM}.
 *
 * Enforces strict isolation by `(VendorKey, AccountSlotKey, Model, Effort)` and exclusive
 * checkout/checkin leasing so two concurrent calls never share the same warm process.
 */
export class CliProcessPool extends BaseSingleton<CliProcessPool> {
    /** Default idle eviction window when `IdleTtlMs` is not supplied. */
    public static readonly DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000; // 5-minute idle worker TTL fallback to reclaim unused local CLI processes
    /** Default maximum completed turns per warm worker before recycling. */
    public static readonly DEFAULT_MAX_TURNS_PER_WORKER = 50; // Recycle warm workers after 50 turns to prevent unbounded memory growth

    private buckets: Map<string, PooledWorkerEntry[]> = new Map<string, PooledWorkerEntry[]>();
    private lifecycleHooksRegistered: boolean = false;

    protected constructor() {
        super();
    }

    /** Global singleton instance backed by `BaseSingleton`. */
    public static get Instance(): CliProcessPool {
        return super.getInstance<CliProcessPool>();
    }

    /**
     * Creates a standalone pool instance not stored in the global singleton registry.
     * Intended for isolated, parallel unit tests without cross-test state interference.
     */
    public static CreateIsolated(): CliProcessPool {
        const isolated = Object.create(CliProcessPool.prototype) as CliProcessPool;
        isolated.buckets = new Map<string, PooledWorkerEntry[]>();
        isolated.lifecycleHooksRegistered = true;
        return isolated;
    }

    /**
     * Acquires an exclusive lease on a warm worker for `key`.
     * Reuses an idle alive worker if one is available; otherwise spawns a new worker via `factory`.
     * Never hands the same worker to two concurrent callers.
     */
    public async Acquire(
        key: WarmWorkerKey,
        factory: () => Promise<WarmWorkerHandle>,
        config?: Partial<WarmPoolConfig>
    ): Promise<WarmWorkerLease> {
        const resolvedConfig = this.resolveConfig(config);
        const serializedKey = SerializeWarmWorkerKey(key);
        const existingLease = await this.checkoutIdleWorker(key, serializedKey, resolvedConfig);
        if (existingLease) {
            return existingLease;
        }

        const worker = await factory();
        const lease: WarmWorkerLease = { Key: key, SerializedKey: serializedKey, Worker: worker };
        const entry: PooledWorkerEntry = {
            Worker: worker,
            CheckedOut: true,
            ActiveLease: lease,
            TurnsUsed: 0,
            IdleTimer: null,
            IdleTtlMs: resolvedConfig.IdleTtlMs,
            MaxTurnsPerWorker: resolvedConfig.MaxTurnsPerWorker,
        };
        this.addEntry(serializedKey, entry);
        return lease;
    }

    /**
     * Releases a leased worker back to the pool or disposes it if unhealthy, dead,
     * or at/above `MaxTurnsPerWorker`. Double-releases or stale leases are safe no-ops.
     */
    public async Release(lease: WarmWorkerLease, healthy: boolean): Promise<void> {
        const bucket = this.buckets.get(lease.SerializedKey);
        const entry = bucket?.find((candidate) => candidate.Worker === lease.Worker);
        if (!entry || !entry.CheckedOut || entry.ActiveLease !== lease) {
            return;
        }

        entry.ActiveLease = null;
        entry.TurnsUsed += 1;
        const shouldEvict =
            !healthy ||
            !entry.Worker.IsAlive() ||
            entry.TurnsUsed >= entry.MaxTurnsPerWorker;

        if (shouldEvict) {
            this.removeEntry(lease.SerializedKey, entry);
            await this.safeDispose(entry.Worker);
            return;
        }

        entry.CheckedOut = false;
        this.armIdleTimer(lease.SerializedKey, entry);
    }

    /** Disposes and removes all currently idle workers across every bucket. */
    public async EvictIdle(): Promise<void> {
        const toDispose: WarmWorkerHandle[] = [];
        for (const [serializedKey, bucket] of Array.from(this.buckets.entries())) {
            const remaining: PooledWorkerEntry[] = [];
            for (const entry of bucket) {
                if (entry.CheckedOut) {
                    remaining.push(entry);
                } else {
                    this.clearIdleTimer(entry);
                    toDispose.push(entry.Worker);
                }
            }
            if (remaining.length > 0) {
                this.buckets.set(serializedKey, remaining);
            } else {
                this.buckets.delete(serializedKey);
            }
        }
        await Promise.all(toDispose.map((worker) => this.safeDispose(worker)));
    }

    /** Disposes and removes every pooled worker (both idle and checked out) and clears all timers. */
    public async DisposeAll(): Promise<void> {
        const toDispose: WarmWorkerHandle[] = [];
        for (const bucket of this.buckets.values()) {
            for (const entry of bucket) {
                this.clearIdleTimer(entry);
                toDispose.push(entry.Worker);
            }
        }
        this.buckets.clear();
        await Promise.all(toDispose.map((worker) => this.safeDispose(worker)));
    }

    /** Returns a point-in-time summary of pool utilization across all buckets. */
    public GetStats(): WarmPoolStats {
        let totalWorkers = 0;
        let idleWorkers = 0;
        let checkedOutWorkers = 0;
        for (const bucket of this.buckets.values()) {
            for (const entry of bucket) {
                totalWorkers += 1;
                if (entry.CheckedOut) {
                    checkedOutWorkers += 1;
                } else {
                    idleWorkers += 1;
                }
            }
        }
        return {
            TotalWorkers: totalWorkers,
            IdleWorkers: idleWorkers,
            CheckedOutWorkers: checkedOutWorkers,
            BucketCount: this.buckets.size,
        };
    }

    /** Returns the number of pooled workers overall or within a single isolation bucket. */
    public GetWorkerCount(key?: WarmWorkerKey): number {
        if (key) {
            return this.buckets.get(SerializeWarmWorkerKey(key))?.length ?? 0;
        }
        return this.GetStats().TotalWorkers;
    }

    private resolveConfig(config?: Partial<WarmPoolConfig>): WarmPoolConfig {
        const idleTtlMs =
            config?.IdleTtlMs !== undefined && config.IdleTtlMs > 0
                ? config.IdleTtlMs
                : CliProcessPool.DEFAULT_IDLE_TTL_MS;
        const maxTurnsPerWorker =
            config?.MaxTurnsPerWorker !== undefined && config.MaxTurnsPerWorker > 0
                ? config.MaxTurnsPerWorker
                : CliProcessPool.DEFAULT_MAX_TURNS_PER_WORKER;
        return { IdleTtlMs: idleTtlMs, MaxTurnsPerWorker: maxTurnsPerWorker };
    }

    /**
     * Selects an alive idle worker synchronously (marking it CheckedOut with its new ActiveLease
     * before any `await`) and disposes any dead/exhausted workers collected during the scan afterward.
     */
    private async checkoutIdleWorker(
        key: WarmWorkerKey,
        serializedKey: string,
        config: WarmPoolConfig
    ): Promise<WarmWorkerLease | null> {
        const bucket = this.buckets.get(serializedKey);
        if (!bucket || bucket.length === 0) {
            return null;
        }

        let selectedLease: WarmWorkerLease | null = null;
        const deadWorkers: WarmWorkerHandle[] = [];

        for (const entry of [...bucket]) {
            if (entry.CheckedOut) {
                continue;
            }
            this.clearIdleTimer(entry);
            if (!entry.Worker.IsAlive() || entry.TurnsUsed >= config.MaxTurnsPerWorker) {
                this.removeEntry(serializedKey, entry);
                deadWorkers.push(entry.Worker);
                continue;
            }
            const lease: WarmWorkerLease = { Key: key, SerializedKey: serializedKey, Worker: entry.Worker };
            entry.CheckedOut = true;
            entry.ActiveLease = lease;
            entry.IdleTtlMs = config.IdleTtlMs;
            entry.MaxTurnsPerWorker = config.MaxTurnsPerWorker;
            selectedLease = lease;
            break;
        }

        if (deadWorkers.length > 0) {
            await Promise.all(deadWorkers.map((worker) => this.safeDispose(worker)));
        }

        return selectedLease;
    }

    private addEntry(serializedKey: string, entry: PooledWorkerEntry): void {
        this.registerShutdownHooks();
        const existing = this.buckets.get(serializedKey);
        if (existing) {
            existing.push(entry);
        } else {
            this.buckets.set(serializedKey, [entry]);
        }
    }

    private removeEntry(serializedKey: string, target: PooledWorkerEntry): void {
        this.clearIdleTimer(target);
        const bucket = this.buckets.get(serializedKey);
        if (!bucket) {
            return;
        }
        const index = bucket.indexOf(target);
        if (index !== -1) {
            bucket.splice(index, 1);
        }
        if (bucket.length === 0) {
            this.buckets.delete(serializedKey);
        }
    }

    private armIdleTimer(serializedKey: string, entry: PooledWorkerEntry): void {
        this.clearIdleTimer(entry);
        const timer = setTimeout(() => {
            if (!entry.CheckedOut) {
                this.removeEntry(serializedKey, entry);
                void this.safeDispose(entry.Worker);
            }
        }, entry.IdleTtlMs);
        timer.unref?.();
        entry.IdleTimer = timer;
    }

    private clearIdleTimer(entry: PooledWorkerEntry): void {
        if (entry.IdleTimer !== null) {
            clearTimeout(entry.IdleTimer);
            entry.IdleTimer = null;
        }
    }

    private async safeDispose(worker: WarmWorkerHandle): Promise<void> {
        try {
            await worker.Dispose();
        } catch {
            // Swallow disposal errors so teardown never masks caller outcomes.
        }
    }

    private registerShutdownHooks(): void {
        if (this.lifecycleHooksRegistered) {
            return;
        }
        this.lifecycleHooksRegistered = true;

        process.once('beforeExit', () => {
            void this.DisposeAll();
        });

        const handleTerminationSignal = (signal: NodeJS.Signals): void => {
            void this.DisposeAll().finally(() => {
                if (process.listenerCount(signal) === 0) {
                    process.kill(process.pid, signal);
                }
            });
        };
        process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));
        process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
    }
}
