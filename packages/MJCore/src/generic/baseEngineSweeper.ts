/**
 * @fileoverview Periodic reconciliation of engine caches against the database (plan Phase 3.1).
 *
 * Engines stay current through entity events. A change made without one — direct SQL, another
 * application, a restore — is otherwise invisible to every server until the cache entry expires
 * or someone clears it. The sweeper asks each loaded engine to compare its rows with the database
 * ({@link BaseEngine.SweepAgainstDatabase}) on an interval.
 *
 * On a shared cache, a per-engine lease means one server sweeps each engine per interval; the
 * server that reloads writes the fresh rows once and the others adopt them.
 */
import { BaseSingleton, GetClassName } from '@memberjunction/global';
import { BaseEngineRegistry } from './baseEngineRegistry';
import { LocalCacheManager } from './localCacheManager';
import { LogError } from './logging';
import type { EngineSweepResult } from './baseEngine';

/** The part of an engine the sweeper uses. */
interface SweepableEngine {
    readonly Loaded: boolean;
    SweepAgainstDatabase(): Promise<EngineSweepResult>;
    /** Whether the engine holds any config a sweep could act on. See {@link BaseEngine.HasSweepableConfigs}. */
    HasSweepableConfigs(): boolean;
}

function isSweepable(engine: unknown): engine is SweepableEngine {
    const candidate = engine as Partial<SweepableEngine> | null;
    return typeof candidate?.SweepAgainstDatabase === 'function'
        && typeof candidate.HasSweepableConfigs === 'function'
        && candidate.Loaded === true;
}

/** Leases end this long before the next tick, so the same server can claim them again. */
const LEASE_MARGIN_MS = 1000;

/** Minimum interval between lease renewal heartbeats during a slow sweep. */
const MIN_LEASE_RENEW_INTERVAL_MS = 50;

export class BaseEngineSweeper extends BaseSingleton<BaseEngineSweeper> {
    private timer: ReturnType<typeof setInterval> | null = null;
    private activeSweep: Promise<EngineSweepResult[]> | null = null;
    private runGeneration = 0;

    public static get Instance(): BaseEngineSweeper {
        return super.getInstance<BaseEngineSweeper>();
    }

    /** True while a periodic sweep is scheduled. */
    public get IsRunning(): boolean {
        return this.timer !== null;
    }

    /**
     * Sweeps every `intervalMs` until {@link Stop}. Replaces any earlier schedule; an interval of
     * 0 or less only stops it. The timer does not keep the process alive.
     */
    public Start(intervalMs: number): void {
        this.Stop();
        if (intervalMs <= 0) {
            return;
        }
        const leaseMs = Math.max(LEASE_MARGIN_MS, intervalMs - LEASE_MARGIN_MS);
        const generation = this.runGeneration;
        this.timer = setInterval(() => void this.tick(leaseMs, generation), intervalMs);
        (this.timer as { unref?: () => void }).unref?.();
    }

    public Stop(): void {
        this.runGeneration++;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * Sweeps every loaded engine once. Concurrent calls share the active sweep rather than
     * running overlapping sweeps in the same process.
     * @param leaseMs - When set, an engine is swept only if this process claims its lease for this
     *                  long, so a fleet sweeps each engine once. Omit to sweep unconditionally.
     * @returns One result per engine swept.
     */
    public SweepOnce(leaseMs?: number): Promise<EngineSweepResult[]> {
        if (this.activeSweep) {
            return this.activeSweep;
        }
        const startGeneration = this.runGeneration;
        const sweepPromise = this.runSweepOnce(leaseMs, startGeneration).finally(() => {
            if (this.activeSweep === sweepPromise) {
                this.activeSweep = null;
            }
        });
        this.activeSweep = sweepPromise;
        return sweepPromise;
    }

    private async runSweepOnce(leaseMs: number | undefined, startGeneration: number): Promise<EngineSweepResult[]> {
        const results: EngineSweepResult[] = [];
        const engines = BaseEngineRegistry.Instance.GetAllEngines();
        const usedFallbackNames = new Map<string, number>();

        for (const engine of engines) {
            if (this.runGeneration !== startGeneration) {
                break;
            }
            if (!isSweepable(engine)) {
                continue;
            }
            if (!engine.HasSweepableConfigs()) {
                continue;
            }
            const leaseKey = `engine-sweep:${this.resolveEngineLeaseId(engine, usedFallbackNames)}`;
            if (leaseMs !== undefined) {
                const acquired = await LocalCacheManager.Instance.TryAcquireSharedLease(leaseKey, leaseMs);
                if (!acquired || this.runGeneration !== startGeneration) {
                    continue;
                }
            }
            results.push(await this.sweepEngineWithLeaseRenewal(engine, leaseKey, leaseMs));
        }
        return results;
    }

    /**
     * Resolves a stable, disambiguated lease identifier for an engine instance using its
     * BaseEngineRegistry key when registered, or a deduplicated class name fallback.
     */
    private resolveEngineLeaseId(engine: object, usedFallbackNames: Map<string, number>): string {
        const registryKey = BaseEngineRegistry.Instance.GetRegistrationKey(engine);
        if (registryKey) {
            return registryKey;
        }
        const baseName = GetClassName(engine.constructor) || engine.constructor.name;
        const count = (usedFallbackNames.get(baseName) ?? 0) + 1;
        usedFallbackNames.set(baseName, count);
        return count === 1 ? baseName : `${baseName}#${count}`;
    }

    /**
     * Executes `SweepAgainstDatabase` while periodically renewing the shared lease when active.
     */
    private async sweepEngineWithLeaseRenewal(
        engine: SweepableEngine,
        leaseKey: string,
        leaseMs: number | undefined
    ): Promise<EngineSweepResult> {
        if (leaseMs === undefined) {
            return await engine.SweepAgainstDatabase();
        }
        const renewIntervalMs = Math.max(MIN_LEASE_RENEW_INTERVAL_MS, Math.floor(leaseMs / 2));
        const renewTimer = setInterval(() => {
            void LocalCacheManager.Instance.RenewSharedLease(leaseKey, leaseMs);
        }, renewIntervalMs);
        (renewTimer as { unref?: () => void }).unref?.();
        try {
            return await engine.SweepAgainstDatabase();
        } finally {
            clearInterval(renewTimer);
        }
    }

    private async tick(leaseMs: number, generation: number): Promise<void> {
        if (this.activeSweep || generation !== this.runGeneration) {
            return;
        }
        try {
            await this.SweepOnce(leaseMs);
        } catch (e) {
            LogError(`BaseEngineSweeper: sweep failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}
