/**
 * @fileoverview Shared bounded-concurrency worker pool and Knowledge Hub bounded-integer
 * concurrency setting resolver for `@memberjunction/content-pipeline`.
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogWarning, type UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';

const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';

/** Knowledge Hub `MJ: Application Settings` keys governing GraphStage batch concurrency and retries. */
export const CANON_GRAPH_SETTING_KEYS = {
    MaxRetries: 'canon.graph.maxRetries',
    ConceptMatchConcurrency: 'canon.graph.conceptMatchConcurrency',
    DocConcurrency: 'canon.graph.docConcurrency',
} as const;

/** Default bounded concurrency for per-section semantic concept matching (`canon.graph.conceptMatchConcurrency`). */
export const DEFAULT_CONCEPT_MATCH_CONCURRENCY = 6; // Balances per-section matching speed against vector/LLM rate limits

/** Upper bound for per-section concept matching concurrency. */
export const MAX_CONCEPT_MATCH_CONCURRENCY = 32; // Caps parallel concept resolution workers to avoid provider bursts

/** Default bounded concurrency for multi-document GraphStage extraction batches (`canon.graph.docConcurrency`). */
export const DEFAULT_GRAPH_DOC_CONCURRENCY = 7; // Allows standard small evaluation corpora to run concurrently while bounding larger batches

/** Upper bound for concurrent document GraphStage pipelines per batch. */
export const MAX_GRAPH_DOC_CONCURRENCY = 32; // Caps concurrent document extraction streams to prevent vendor rate-limit storms

/** Absorbs IEEE-754 binary rounding drift when comparing summed USD amounts against budgets. */
const SPEND_EPSILON_USD = 1e-9; // Prevents e.g. 0.1 + 0.2 = 0.30000000000000004 from falsely blocking a 0.30 budget

/**
 * Returns the non-negative USD amount by which actual spend exceeded `maxCostUSD`
 * (rounded to 6 decimal places), or `0` when spend stayed within the budget.
 */
export function ComputeCostCapOvershootUSD(actualCostUSD: number, maxCostUSD: number): number {
    if (!Number.isFinite(actualCostUSD) || !Number.isFinite(maxCostUSD)) {
        return 0;
    }
    const overshoot = Math.max(0, actualCostUSD - Math.max(0, maxCostUSD));
    return overshoot <= SPEND_EPSILON_USD ? 0 : Number(overshoot.toFixed(6));
}

/** Outcome of requesting a pre-call spend slot from {@link ConcurrentSpendBudget}. */
export type SpendAcquireResult =
    | { readonly Kind: 'acquired'; readonly Release: (observedCallCostUSD?: number | null) => void }
    | { readonly Kind: 'aborted' }
    | { readonly Kind: 'unknown_cost' }
    | { readonly Kind: 'cost_cap' };

/** Configuration for {@link ConcurrentSpendBudget}. */
export interface ConcurrentSpendBudgetOptions {
    /** Cumulative USD spend limit across the tracker key. */
    readonly MaxCostUSD: number;
    /** Reads committed actual USD spend so far. */
    readonly GetActualSpend: () => number;
    /** Returns `true` when any prior call had unknown cost and budget enforcement can no longer hold. */
    readonly IsCostUnknown: () => boolean;
    /** Optional configured per-call cost estimate (USD); if omitted, auto-calibrates on the 1st completed call. */
    readonly EstimatedCallCostUSD?: number;
    /** Optional predicate checked while waiting so external halt/cancel events release parked workers immediately. */
    readonly ShouldAbortWait?: () => boolean;
}

/**
 * Coordinates in-flight USD spend reservations across concurrent workers so parallel calls never
 * collectively overshoot `MaxCostUSD` by `concurrency` calls before any individual call finishes.
 *
 * When `EstimatedCallCostUSD` is unset and no completed call has reported a cost yet, allows one
 * calibration probe in flight to measure call cost before opening full concurrency; afterwards
 * reserves `max(configuredEstimate, maxObservedCallCostUSD)` for each active worker until its
 * actual cost is recorded and released.
 */
export class ConcurrentSpendBudget {
    private readonly maxCostUSD: number;
    private readonly configuredEstimateUSD: number | null;
    private readonly getActualSpend: () => number;
    private readonly isCostUnknown: () => boolean;
    private readonly shouldAbortWait?: () => boolean;
    private reservedUSD = 0;
    private inFlightCount = 0;
    private observedCalls = 0;
    private maxObservedCallCostUSD = 0;
    private readonly waiters: Array<() => void> = [];

    public constructor(options: ConcurrentSpendBudgetOptions) {
        this.maxCostUSD = Number.isFinite(options.MaxCostUSD) ? Math.max(0, options.MaxCostUSD) : 0;
        this.configuredEstimateUSD =
            typeof options.EstimatedCallCostUSD === 'number' && Number.isFinite(options.EstimatedCallCostUSD) && options.EstimatedCallCostUSD >= 0
                ? options.EstimatedCallCostUSD
                : null;
        this.getActualSpend = options.GetActualSpend;
        this.isCostUnknown = options.IsCostUnknown;
        this.shouldAbortWait = options.ShouldAbortWait;
    }

    /** Per-call USD estimate reserved for each newly admitted in-flight call. */
    public get CurrentEstimateUSD(): number {
        return this.configuredEstimateUSD !== null
            ? Math.max(this.configuredEstimateUSD, this.maxObservedCallCostUSD)
            : this.maxObservedCallCostUSD;
    }

    /** Highest single-call USD cost observed so far in this budget scope. */
    public get MaxObservedCallCostUSD(): number {
        return this.maxObservedCallCostUSD;
    }

    /** Any amount by which actual recorded USD spend exceeded `MaxCostUSD` (rounded to 6 decimals). */
    public get OvershootUSD(): number {
        return ComputeCostCapOvershootUSD(this.getActualSpend(), this.maxCostUSD);
    }

    /** Wakes any parked workers awaiting reservation changes (e.g. when an external halt occurs). */
    public NotifyChange(): void {
        this.notifyWaiters();
    }

    /** Returns `true` if no future call can possibly fit within `MaxCostUSD` without even waiting. */
    public IsExhausted(): boolean {
        if (this.isCostUnknown()) {
            return true;
        }
        const actualSpend = this.getActualSpend();
        if (actualSpend >= this.maxCostUSD - SPEND_EPSILON_USD) {
            return true;
        }
        if (this.inFlightCount === 0 && (this.configuredEstimateUSD !== null || this.observedCalls > 0)) {
            return actualSpend + this.CurrentEstimateUSD > this.maxCostUSD + SPEND_EPSILON_USD;
        }
        return false;
    }

    /**
     * Reserves a slot for one upcoming LLM call or waits if active reservations currently saturate the
     * remaining budget, returning a terminal stop reason once budget/abort prohibits starting.
     */
    public async AcquireReservation(signal?: AbortSignal): Promise<SpendAcquireResult> {
        while (true) {
            if (signal?.aborted || this.shouldAbortWait?.()) {
                return { Kind: 'aborted' };
            }
            if (this.isCostUnknown()) {
                return { Kind: 'unknown_cost' };
            }
            const actualSpend = this.getActualSpend();
            if (actualSpend >= this.maxCostUSD - SPEND_EPSILON_USD) {
                return { Kind: 'cost_cap' };
            }

            if (this.configuredEstimateUSD === null && this.observedCalls === 0) {
                if (this.inFlightCount === 0) {
                    return this.createReservation(0);
                }
                await this.waitForChange(signal);
                continue;
            }

            const estimate = this.CurrentEstimateUSD;
            const committedSpend = actualSpend + this.reservedUSD;
            if (committedSpend < this.maxCostUSD - SPEND_EPSILON_USD && committedSpend + estimate <= this.maxCostUSD + SPEND_EPSILON_USD) {
                return this.createReservation(estimate);
            }
            if (this.inFlightCount === 0) {
                return { Kind: 'cost_cap' };
            }
            await this.waitForChange(signal);
        }
    }

    private createReservation(amountUSD: number): SpendAcquireResult {
        this.reservedUSD += amountUSD;
        this.inFlightCount++;
        let released = false;
        return {
            Kind: 'acquired',
            Release: (observedCallCostUSD?: number | null) => {
                if (released) {
                    return;
                }
                released = true;
                this.inFlightCount = Math.max(0, this.inFlightCount - 1);
                this.reservedUSD = Math.max(0, this.reservedUSD - amountUSD);
                if (typeof observedCallCostUSD === 'number' && Number.isFinite(observedCallCostUSD) && observedCallCostUSD >= 0) {
                    this.observedCalls++;
                    if (observedCallCostUSD > this.maxObservedCallCostUSD) {
                        this.maxObservedCallCostUSD = observedCallCostUSD;
                    }
                }
                this.notifyWaiters();
            },
        };
    }

    private waitForChange(signal?: AbortSignal): Promise<void> {
        return new Promise<void>((resolve) => {
            let settled = false;
            const onWake = (): void => {
                if (settled) {
                    return;
                }
                settled = true;
                signal?.removeEventListener('abort', onAbort);
                resolve();
            };
            const onAbort = (): void => {
                const idx = this.waiters.indexOf(onWake);
                if (idx >= 0) {
                    this.waiters.splice(idx, 1);
                }
                onWake();
            };
            this.waiters.push(onWake);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    private notifyWaiters(): void {
        if (this.waiters.length === 0) {
            return;
        }
        const pending = this.waiters.splice(0, this.waiters.length);
        for (const wake of pending) {
            wake();
        }
    }
}

/** Optional stop-predicate configuration for {@link RunWithBoundedConcurrency}. */
export interface BoundedConcurrencyOptions {
    /** Optional predicate checked atomically before dequeuing each next item (e.g. abort or cost cap). */
    readonly ShouldStop?: () => boolean;
}

/**
 * Executes `worker` over `items` with at most `concurrency` active async tasks at any moment.
 *
 * Workers dequeue in input index order and stop pulling further items as soon as `options.ShouldStop()`
 * returns `true` (in-flight items are allowed to settle cleanly so spend and errors are recorded).
 */
export async function RunWithBoundedConcurrency<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<void>,
    options?: BoundedConcurrencyOptions,
): Promise<void> {
    if (items.length === 0) {
        return;
    }
    const clampedConcurrency = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 1;
    const workerCount = Math.min(clampedConcurrency, items.length);
    let cursor = 0;

    const runners = Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
            if (options?.ShouldStop?.()) {
                return;
            }
            const currentIndex = cursor++;
            await worker(items[currentIndex], currentIndex);
        }
    });
    await Promise.all(runners);
}

/**
 * Resolves a bounded integer Knowledge Hub setting (`[min, max]`) from an explicit override or
 * `ApplicationSettingEngine` (`canon.graph.*`, etc.), falling back safely to `defaultValue` when
 * Knowledge Hub metadata is unavailable in lightweight unit-test providers.
 */
export async function ResolveCanonBoundedIntSetting(params: {
    readonly Key: string;
    readonly DefaultValue: number;
    readonly Min: number;
    readonly Max: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Override?: number;
}): Promise<number> {
    const { Key: key, DefaultValue: defaultValue, Min: min, Max: max, ContextUser: contextUser, Provider: provider, Override: override } = params;
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return Math.floor(override);
        }
        LogWarning(`ResolveCanonBoundedIntSetting: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultValue}.`);
        return defaultValue;
    }

    const khAppID = (provider.Applications ?? []).find((a) => (a.Name ?? '').trim().toLowerCase() === KNOWLEDGE_HUB_APP_NAME.toLowerCase())?.ID;
    if (khAppID) {
        try {
            await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            LogWarning(`ResolveCanonBoundedIntSetting: failed loading Knowledge Hub setting '${key}'; using default ${defaultValue} (${detail})`);
            return defaultValue;
        }
    }

    const raw = khAppID
        ? ApplicationSettingEngine.Instance.GetSetting(key, khAppID) ?? ApplicationSettingEngine.Instance.GetSetting(key)
        : ApplicationSettingEngine.Instance.Loaded
          ? ApplicationSettingEngine.Instance.GetSetting(key)
          : undefined;
    const parsed = typeof raw === 'string' && raw.trim().length > 0 ? Number(raw.trim()) : NaN;
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
        return Math.floor(parsed);
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
        LogWarning(`ResolveCanonBoundedIntSetting: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultValue}.`);
    }
    return defaultValue;
}
