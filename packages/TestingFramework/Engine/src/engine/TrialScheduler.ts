/**
 * @fileoverview Bounded-concurrency `TrialScheduler` for repeated/parallel test evaluations.
 *
 * Honors `maxConcurrency`, `kTrials`, `passAtKValues`, `budgetCapUSD` (checked BEFORE spawning
 * each new trial so budgets cannot run away under concurrency), deterministic `seed` derivation,
 * and `AbortSignal` propagation. Computes unbiased `pass@k`, `pass^k`, median/p95 latency,
 * total cost USD, and non-double-counted `ParallelParent` cost projection.
 *
 * @module @memberjunction/testing-engine
 */

import {
    ComputeTrialSummaryStats,
    DeriveTrialSeed,
    ProjectParallelParentCost,
    type CostProjectionRunInput,
    type ParallelParentCostProjection,
    type TestRunResult,
    type TrialRunMetadata,
    type TrialSummaryStats,
} from '@memberjunction/testing-engine-base';

/** Default concurrency limit when callers omit `maxConcurrency`. */
export const DEFAULT_TRIAL_MAX_CONCURRENCY = 1; // Sequential execution preserves historical TestEngine default

/** Default minimum inter-trial stagger when running strictly sequentially without an override. */
export const DEFAULT_SEQUENTIAL_TRIAL_DELAY_MS = 100; // Matches existing TestEngine rate-limit cushion

/** Descriptor handed to the caller's per-trial executor callback. */
export interface ScheduledTrialContext {
    /** 1-based trial index (`1 <= index <= total`). */
    Index: number;
    /** Total requested trials (`kTrials`). */
    Total: number;
    /** Identifier linking all trials in this batch. */
    ParentTrialGroupId: string;
    /** Deterministic unsigned 32-bit seed derived from the scheduler's base seed (when set). */
    Seed?: number;
    /** `AbortSignal` reflecting external cancellation or budget-cap termination. */
    AbortSignal: AbortSignal;
    /** Ready-to-persist `MJTestRunEntity.ConfigurationObject.trial` payload. */
    TrialMetadata: TrialRunMetadata;
}

/** Configuration for {@link TrialScheduler}. */
export interface TrialSchedulerOptions {
    /** Number of trials to execute (`kTrials`). Must be >= 1. */
    KTrials: number;
    /** Upper bound on simultaneously active trials. Defaults to 1. */
    MaxConcurrency?: number;
    /** Values of `k` to include in `PassAtK` / `PassHatK` summary statistics. */
    PassAtKValues?: readonly number[];
    /** Cumulative USD budget cap enforced BEFORE spawning any new trial. */
    BudgetCapUSD?: number;
    /** Conservative estimated cost reserved per in-flight trial for pre-spawn budget checks. */
    EstimatedCostPerTrialUSD?: number;
    /** Optional base seed for deterministic per-trial seed derivation. */
    Seed?: number;
    /** Optional external cancellation signal. */
    AbortSignal?: AbortSignal;
    /** Optional trial group ID (generated deterministically/uniquely when omitted). */
    ParentTrialGroupId?: string;
    /** Optional delay between sequential trial spawns in ms (used only when MaxConcurrency === 1). */
    SequentialDelayMs?: number;
    /** Optional synthetic parent summary cost record(s) to verify zero double-counting during projection. */
    ExistingParentSummaryRuns?: readonly CostProjectionRunInput[];
}

/** Aggregate outcome returned by {@link TrialScheduler.Run}. */
export interface TrialSchedulerResult {
    /** Trial group identifier shared by all spawned trials. */
    ParentTrialGroupId: string;
    /** Ordered trial results sorted by 1-based trial index. */
    Results: TestRunResult[];
    /** Statistical summary (`pass@k`, `pass^k`, median/p95 latency, total cost). */
    Summary: TrialSummaryStats;
    /** Non-double-counted `ParallelParent` cost projection across all trial results. */
    ParentCostProjection: ParallelParentCostProjection;
    /** Peak simultaneous in-flight trials observed during execution. */
    PeakConcurrency: number;
    /** Number of trials spawned and completed. */
    CompletedCount: number;
    /** Number of trials NOT spawned due to budget cap or abort. */
    SkippedCount: number;
    /** True when the pre-spawn budget guard halted launching further trials. */
    BudgetExceeded: boolean;
    /** True when external `AbortSignal` halted launching further trials. */
    Aborted: boolean;
}

/**
 * Generates a compact unique trial group identifier without adding runtime dependencies.
 */
function createTrialGroupId(seed?: number): string {
    if (typeof seed === 'number' && Number.isFinite(seed)) {
        return `trial-group-${DeriveTrialSeed(seed, 0).toString(16)}`;
    }
    const randomPart = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    return `trial-group-${Date.now().toString(16)}-${randomPart}`;
}

/**
 * Bounded-concurrency trial runner with deterministic seeds, pre-spawn USD budget guarding,
 * abort propagation, and exact combinatorial `pass@k` / `pass^k` / `ParallelParent` accounting.
 */
export class TrialScheduler {
    /**
     * Executes up to `options.KTrials` invocations of `executeTrial` with at most
     * `options.MaxConcurrency` active simultaneously.
     */
    public async Run(
        options: TrialSchedulerOptions,
        executeTrial: (ctx: ScheduledTrialContext) => Promise<TestRunResult>
    ): Promise<TrialSchedulerResult> {
        const kTrials = Math.max(0, Math.floor(options.KTrials));
        const maxConcurrency = Math.max(1, Math.min(kTrials || 1, Math.floor(options.MaxConcurrency ?? DEFAULT_TRIAL_MAX_CONCURRENCY)));
        const parentTrialGroupId = options.ParentTrialGroupId?.trim() || createTrialGroupId(options.Seed);
        const passAtKValues = this.resolvePassAtKValues(kTrials, options.PassAtKValues);
        const budgetCap = typeof options.BudgetCapUSD === 'number' && Number.isFinite(options.BudgetCapUSD) && options.BudgetCapUSD >= 0
            ? options.BudgetCapUSD
            : null;
        const estimatedCost = typeof options.EstimatedCostPerTrialUSD === 'number' && Number.isFinite(options.EstimatedCostPerTrialUSD) && options.EstimatedCostPerTrialUSD > 0
            ? options.EstimatedCostPerTrialUSD
            : 0;
        const sequentialDelayMs = options.SequentialDelayMs ?? 0;

        const internalController = new AbortController();
        const detachAbort = this.linkExternalAbort(options.AbortSignal, internalController);

        const state = {
            nextIndex: 1,
            inFlight: 0,
            peakConcurrency: 0,
            spentUSD: 0,
            reservedUSD: 0,
            budgetExceeded: false,
            aborted: options.AbortSignal?.aborted === true,
            results: new Map<number, TestRunResult>(),
            errors: [] as Error[],
        };

        try {
            if (kTrials > 0 && !state.aborted) {
                const workerCount = Math.min(maxConcurrency, kTrials);
                const workers = Array.from({ length: workerCount }, () =>
                    this.runWorker(
                        kTrials,
                        parentTrialGroupId,
                        budgetCap,
                        estimatedCost,
                        options.Seed,
                        maxConcurrency === 1 ? sequentialDelayMs : 0,
                        internalController,
                        state,
                        executeTrial
                    )
                );
                await Promise.all(workers);
            }
        } finally {
            detachAbort();
        }

        const orderedResults = [...state.results.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, r]) => r);

        const projectionInputs: CostProjectionRunInput[] = [
            ...(options.ExistingParentSummaryRuns ?? []),
            ...orderedResults.map((r) => ({
                TestRunId: r.testRunId,
                CostUSD: r.totalCost,
                ParentTrialGroupId: r.trial?.parentTrialGroupId ?? parentTrialGroupId,
                IsParallelParent: false,
            })),
        ];
        const parentCostProjection = ProjectParallelParentCost(projectionInputs);

        const summary = ComputeTrialSummaryStats(
            orderedResults.map((r) => ({
                Passed: r.status === 'Passed',
                DurationMs: r.durationMs,
                CostUSD: r.totalCost,
            })),
            passAtKValues
        );
        summary.TotalCostUSD = parentCostProjection.TotalCostUSD;

        if (state.errors.length > 0 && orderedResults.length === 0) {
            throw state.errors[0];
        }

        return {
            ParentTrialGroupId: parentTrialGroupId,
            Results: orderedResults,
            Summary: summary,
            ParentCostProjection: parentCostProjection,
            PeakConcurrency: state.peakConcurrency,
            CompletedCount: orderedResults.length,
            SkippedCount: Math.max(0, kTrials - orderedResults.length),
            BudgetExceeded: state.budgetExceeded,
            Aborted: state.aborted,
        };
    }

    private resolvePassAtKValues(kTrials: number, requested?: readonly number[]): number[] {
        if (requested && requested.length > 0) {
            return [...requested];
        }
        const defaults = [1];
        if (kTrials >= 3) defaults.push(3);
        if (kTrials >= 5) defaults.push(5);
        if (kTrials > 1 && !defaults.includes(kTrials)) defaults.push(kTrials);
        return defaults;
    }

    private linkExternalAbort(external: AbortSignal | undefined, internal: AbortController): () => void {
        if (!external) {
            return () => undefined;
        }
        if (external.aborted) {
            internal.abort(external.reason);
            return () => undefined;
        }
        const onAbort = () => internal.abort(external.reason);
        external.addEventListener('abort', onAbort, { once: true });
        return () => external.removeEventListener('abort', onAbort);
    }

    private canSpawnNext(
        budgetCap: number | null,
        estimatedCost: number,
        state: { spentUSD: number; reservedUSD: number; budgetExceeded: boolean; aborted: boolean },
        controller: AbortController
    ): boolean {
        if (controller.signal.aborted) {
            state.aborted = true;
            return false;
        }
        if (budgetCap !== null) {
            const projected = state.spentUSD + state.reservedUSD + estimatedCost;
            // Enforce strictly before spawning so concurrent workers cannot overrun the cap.
            const overBudget = estimatedCost > 0
                ? projected > budgetCap + 1e-12
                : state.spentUSD >= budgetCap - 1e-12;
            if (overBudget) {
                state.budgetExceeded = true;
                return false;
            }
        }
        return true;
    }

    private async runWorker(
        kTrials: number,
        parentTrialGroupId: string,
        budgetCap: number | null,
        estimatedCost: number,
        baseSeed: number | undefined,
        sequentialDelayMs: number,
        controller: AbortController,
        state: {
            nextIndex: number;
            inFlight: number;
            peakConcurrency: number;
            spentUSD: number;
            reservedUSD: number;
            budgetExceeded: boolean;
            aborted: boolean;
            results: Map<number, TestRunResult>;
            errors: Error[];
        },
        executeTrial: (ctx: ScheduledTrialContext) => Promise<TestRunResult>
    ): Promise<void> {
        while (state.nextIndex <= kTrials) {
            if (!this.canSpawnNext(budgetCap, estimatedCost, state, controller)) {
                return;
            }

            const trialIndex = state.nextIndex++;
            if (sequentialDelayMs > 0 && trialIndex > 1) {
                const cancelled = await this.waitWithAbort(sequentialDelayMs, controller.signal);
                if (cancelled) {
                    state.aborted = true;
                    return;
                }
                if (!this.canSpawnNext(budgetCap, estimatedCost, state, controller)) {
                    return;
                }
            }

            const seed = typeof baseSeed === 'number' && Number.isFinite(baseSeed)
                ? DeriveTrialSeed(baseSeed, trialIndex)
                : undefined;
            const trialMetadata: TrialRunMetadata = {
                index: trialIndex,
                total: kTrials,
                parentTrialGroupId,
                ...(seed !== undefined ? { seed } : {}),
            };

            state.inFlight++;
            state.peakConcurrency = Math.max(state.peakConcurrency, state.inFlight);
            state.reservedUSD += estimatedCost;

            try {
                const result = await executeTrial({
                    Index: trialIndex,
                    Total: kTrials,
                    ParentTrialGroupId: parentTrialGroupId,
                    Seed: seed,
                    AbortSignal: controller.signal,
                    TrialMetadata: trialMetadata,
                });
                const cost = Number.isFinite(result.totalCost) && result.totalCost > 0 ? result.totalCost : 0;
                state.spentUSD += cost;
                result.trial = result.trial ?? trialMetadata;
                state.results.set(trialIndex, result);
            } catch (err) {
                state.errors.push(err instanceof Error ? err : new Error(String(err)));
            } finally {
                state.reservedUSD = Math.max(0, state.reservedUSD - estimatedCost);
                state.inFlight--;
            }
        }
    }

    private waitWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
        if (signal.aborted) {
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', onAbort);
                resolve(false);
            }, ms);
            const onAbort = () => {
                clearTimeout(timer);
                resolve(true);
            };
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }
}
