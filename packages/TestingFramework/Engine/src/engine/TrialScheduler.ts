/**
 * @fileoverview Bounded-concurrency `TrialScheduler` for repeated/parallel test evaluations.
 *
 * Honors `maxConcurrency`, `kTrials`, `passAtKValues`, `budgetCapUSD` (checked BEFORE spawning
 * each new trial so budgets cannot run away under concurrency; when no estimate is supplied,
 * probes trial 1 sequentially to seed the reservation from observed cost), deterministic
 * provenance `seed` derivation, and `AbortSignal` propagation. Computes unbiased `pass@k`,
 * `pass^k`, median/p95 latency, total cost USD, and non-double-counted `ParallelParent`
 * cost projection.
 *
 * @module @memberjunction/testing-engine
 */

import { randomUUID } from 'crypto';
import { LogError } from '@memberjunction/core';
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

/** Floating-point tolerance for USD budget cap comparisons. */
const BUDGET_EPSILON = 1e-12; // Prevents IEEE-754 rounding noise (e.g. 0.05 * 3) from falsely tripping caps

/** Mutable cost ledger shared across runs when enforcing a suite-level budget cap. */
export interface TrialBudgetLedger {
    /** Settled USD spend accumulated across all runs sharing this ledger. */
    SpentUSD: number;
    /** In-flight USD reservations currently held by active trials. */
    ReservedUSD: number;
    /** Highest single-trial cost observed across runs sharing this ledger. */
    MaxObservedCostUSD: number;
    /** In-flight promise serializing unestimated cost probe trials across concurrent callers. */
    ProbePromise?: Promise<void>;
}

/** Creates an empty {@link TrialBudgetLedger}. */
export function CreateTrialBudgetLedger(): TrialBudgetLedger {
    return { SpentUSD: 0, ReservedUSD: 0, MaxObservedCostUSD: 0 };
}

interface BudgetConstraint {
    cap: number;
    ledger: TrialBudgetLedger;
}

function isValidBudgetCap(cap: number | undefined): cap is number {
    return typeof cap === 'number' && Number.isFinite(cap) && cap >= 0;
}

function waitForPromiseOrAbort(promise: Promise<void>, signal: AbortSignal | undefined): Promise<boolean> {
    if (signal?.aborted) {
        return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (aborted: boolean) => {
            if (settled) return;
            settled = true;
            if (signal) {
                signal.removeEventListener('abort', onAbort);
            }
            resolve(aborted);
        };
        const onAbort = () => finish(true);
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        promise.then(() => finish(false), () => finish(false));
    });
}

/**
 * Acquires exclusive cost-probe ownership on every ledger that has not yet observed a non-zero
 * cost so concurrent unestimated callers run strictly one probe trial at a time.
 * Returns a release callback to invoke in a `finally` block after updating `MaxObservedCostUSD`,
 * or `'aborted'` if `signal` fires while waiting.
 */
export async function AcquireTrialBudgetProbeSlot(
    ledgers: readonly TrialBudgetLedger[],
    signal?: AbortSignal
): Promise<(() => void) | 'aborted'> {
    while (true) {
        const blocking = ledgers.find((l) => l.MaxObservedCostUSD === 0 && l.ProbePromise != null);
        if (!blocking) {
            break;
        }
        const aborted = await waitForPromiseOrAbort(blocking.ProbePromise!, signal);
        if (aborted) {
            return 'aborted';
        }
    }
    const claimed = ledgers.filter((l) => l.MaxObservedCostUSD === 0);
    if (claimed.length === 0) {
        return () => undefined;
    }
    let resolveProbe!: () => void;
    const promise = new Promise<void>((resolve) => {
        resolveProbe = resolve;
    });
    for (const l of claimed) {
        l.ProbePromise = promise;
    }
    return () => {
        for (const l of claimed) {
            if (l.ProbePromise === promise) {
                l.ProbePromise = undefined;
            }
        }
        resolveProbe();
    };
}

/** Descriptor handed to the caller's per-trial executor callback. */
export interface ScheduledTrialContext {
    /** 1-based trial index (`1 <= index <= total`). */
    Index: number;
    /** Total requested trials (`kTrials`). */
    Total: number;
    /** Unique UUID-based identifier linking all trials in this batch. */
    ParentTrialGroupId: string;
    /**
     * Deterministic unsigned 32-bit provenance seed derived from the scheduler's base seed
     * (when set). Recorded for audit/correlation; built-in drivers do not apply it to sampling.
     */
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
    /**
     * Cumulative USD budget cap enforced BEFORE spawning any new trial. Scoped to this `Run()`
     * call unless `BudgetLedger` is shared across multiple runs (e.g., across a suite run).
     */
    BudgetCapUSD?: number;
    /** Conservative estimated cost reserved per in-flight trial for pre-spawn budget checks. */
    EstimatedCostPerTrialUSD?: number;
    /** Optional shared ledger so a single `BudgetCapUSD` spans multiple `Run()` calls in a suite. */
    BudgetLedger?: TrialBudgetLedger;
    /**
     * Optional ceiling USD budget cap enforced alongside `BudgetCapUSD` (e.g., suite-level cap
     * when a test also defines its own per-test cap). Checked, reserved, and charged on every trial.
     */
    ParentBudgetCapUSD?: number;
    /** Optional shared ledger paired with `ParentBudgetCapUSD`. */
    ParentBudgetLedger?: TrialBudgetLedger;
    /**
     * Optional base seed for deterministic per-trial provenance seed derivation.
     * Does not affect `ParentTrialGroupId` uniqueness; recorded for audit/correlation only.
     */
    Seed?: number;
    /** Optional external cancellation signal. */
    AbortSignal?: AbortSignal;
    /** Optional explicit trial group ID (unique UUID generated when omitted). */
    ParentTrialGroupId?: string;
    /** Optional delay between sequential trial spawns in ms (used only when MaxConcurrency === 1). */
    SequentialDelayMs?: number;
    /** Optional synthetic parent summary cost record(s) to verify zero double-counting during projection. */
    ExistingParentSummaryRuns?: readonly CostProjectionRunInput[];
    /** Optional test metadata stamped onto synthetic `'Error'` or `'Skipped'` results. */
    TestId?: string;
    TestName?: string;
    TargetType?: string;
}

/** Aggregate outcome returned by {@link TrialScheduler.Run}. */
export interface TrialSchedulerResult {
    /** Trial group identifier shared by all trials in this batch. */
    ParentTrialGroupId: string;
    /** Ordered trial results sorted by 1-based trial index, including `'Error'` and unspawned `'Skipped'` rows. */
    Results: TestRunResult[];
    /** Statistical summary (`pass@k`, `pass^k`, median/p95 latency, total cost) over spawned trials. */
    Summary: TrialSummaryStats;
    /** Non-double-counted `ParallelParent` cost projection across all spawned trial results. */
    ParentCostProjection: ParallelParentCostProjection;
    /** Peak simultaneous in-flight trials observed during execution. */
    PeakConcurrency: number;
    /** Number of trials spawned and settled (including thrown trials converted to `'Error'`). */
    CompletedCount: number;
    /** Number of spawned trials that threw and were converted into `'Error'` results. */
    ErrorCount: number;
    /** Number of trials NOT spawned due to budget cap or abort. */
    SkippedCount: number;
    /** True when the pre-spawn budget guard stopped further trials or final spend exceeded the cap. */
    BudgetExceeded: boolean;
    /** True when external `AbortSignal` halted launching further trials. */
    Aborted: boolean;
    /** True when one or more trials were left unspawned due to budget cap or abort. */
    Truncated: boolean;
    /** Reason trials were left unspawned, when `Truncated` is true. */
    TruncationReason?: 'budget' | 'abort';
}

interface SchedulerState {
    nextIndex: number;
    inFlight: number;
    peakConcurrency: number;
    budgetExceeded: boolean;
    aborted: boolean;
    stopReason?: 'budget' | 'abort';
    trippedBudgetCap?: number;
    errorCount: number;
    executedResults: Map<number, TestRunResult>;
}

/**
 * Generates a unique trial group identifier independent of any seed.
 */
function createTrialGroupId(): string {
    return `trial-group-${randomUUID()}`;
}

function deriveTrialMetadata(
    trialIndex: number,
    kTrials: number,
    parentTrialGroupId: string,
    baseSeed: number | undefined
): { seed?: number; metadata: TrialRunMetadata } {
    const seed = typeof baseSeed === 'number' && Number.isFinite(baseSeed)
        ? DeriveTrialSeed(baseSeed, trialIndex)
        : undefined;
    const metadata: TrialRunMetadata = {
        index: trialIndex,
        total: kTrials,
        parentTrialGroupId,
        ...(seed !== undefined ? { seed } : {}),
    };
    return { seed, metadata };
}

function createErrorTrialResult(
    err: unknown,
    trialIndex: number,
    metadata: TrialRunMetadata,
    startedAt: Date,
    completedAt: Date,
    options: TrialSchedulerOptions
): TestRunResult {
    const errorMessage = err instanceof Error ? err.message : String(err);
    return {
        testRunId: '',
        testId: options.TestId ?? '',
        testName: options.TestName ?? '',
        status: 'Error',
        score: 0,
        passedChecks: 0,
        failedChecks: 0,
        totalChecks: 0,
        oracleResults: [],
        targetType: options.TargetType ?? 'Unknown',
        targetLogId: '',
        durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
        totalCost: 0,
        startedAt,
        completedAt,
        errorMessage,
        ...(trialIndex > 1 ? { sequence: trialIndex } : {}),
        trial: metadata,
    };
}

function createSkippedTrialResult(
    trialIndex: number,
    kTrials: number,
    parentTrialGroupId: string,
    baseSeed: number | undefined,
    reason: 'budget' | 'abort',
    budgetCap: number | null,
    options: TrialSchedulerOptions
): TestRunResult {
    const now = new Date();
    const { metadata } = deriveTrialMetadata(trialIndex, kTrials, parentTrialGroupId, baseSeed);
    const errorMessage = reason === 'abort'
        ? 'Skipped: aborted by AbortSignal before trial started'
        : budgetCap !== null
            ? `Skipped: budget cap ($${budgetCap.toFixed(4)}) exceeded before trial started`
            : 'Skipped: budget cap exceeded before trial started';
    return {
        testRunId: '',
        testId: options.TestId ?? '',
        testName: options.TestName ?? '',
        status: 'Skipped',
        score: 0,
        passedChecks: 0,
        failedChecks: 0,
        totalChecks: 0,
        oracleResults: [],
        targetType: options.TargetType ?? 'Unknown',
        targetLogId: '',
        durationMs: 0,
        totalCost: 0,
        startedAt: now,
        completedAt: now,
        errorMessage,
        ...(trialIndex > 1 ? { sequence: trialIndex } : {}),
        trial: metadata,
    };
}

/**
 * Bounded-concurrency trial runner with deterministic provenance seeds, pre-spawn USD budget
 * guarding (probe-first when no estimate is provided), abort propagation, explicit error and
 * skip result accounting, and exact combinatorial `pass@k` / `pass^k` / `ParallelParent` math.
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
        const parentTrialGroupId = options.ParentTrialGroupId?.trim() || createTrialGroupId();
        const passAtKValues = this.resolvePassAtKValues(kTrials, options.PassAtKValues);
        const primaryBudgetCap = isValidBudgetCap(options.BudgetCapUSD) ? options.BudgetCapUSD : null;
        const parentBudgetCap = isValidBudgetCap(options.ParentBudgetCapUSD) ? options.ParentBudgetCapUSD : null;
        const explicitEstimate = typeof options.EstimatedCostPerTrialUSD === 'number' && Number.isFinite(options.EstimatedCostPerTrialUSD) && options.EstimatedCostPerTrialUSD > 0
            ? options.EstimatedCostPerTrialUSD
            : 0;
        const ledger = options.BudgetLedger ?? CreateTrialBudgetLedger();
        const budgetConstraints: BudgetConstraint[] = [];
        if (primaryBudgetCap !== null) {
            budgetConstraints.push({ cap: primaryBudgetCap, ledger });
        }
        if (parentBudgetCap !== null && options.ParentBudgetLedger) {
            const existing = budgetConstraints.find((c) => c.ledger === options.ParentBudgetLedger);
            if (existing) {
                existing.cap = Math.min(existing.cap, parentBudgetCap);
            } else {
                budgetConstraints.push({ cap: parentBudgetCap, ledger: options.ParentBudgetLedger });
            }
        }
        const activeLedgers = budgetConstraints.map((c) => c.ledger);
        const sequentialDelayMs = options.SequentialDelayMs ?? 0;

        const internalController = new AbortController();
        const detachAbort = this.linkExternalAbort(options.AbortSignal, internalController);

        const state: SchedulerState = {
            nextIndex: 1,
            inFlight: 0,
            peakConcurrency: 0,
            budgetExceeded: false,
            aborted: options.AbortSignal?.aborted === true,
            stopReason: options.AbortSignal?.aborted === true ? 'abort' : undefined,
            errorCount: 0,
            executedResults: new Map<number, TestRunResult>(),
        };

        const getEffectiveEstimate = (): number => {
            let estimate = explicitEstimate;
            for (const l of activeLedgers) {
                if (l.MaxObservedCostUSD > estimate) {
                    estimate = l.MaxObservedCostUSD;
                }
            }
            return estimate;
        };

        try {
            if (kTrials > 0 && !state.aborted) {
                const zeroConstraint = budgetConstraints.find((c) => c.cap <= BUDGET_EPSILON);
                if (zeroConstraint) {
                    state.budgetExceeded = true;
                    state.stopReason = 'budget';
                    state.trippedBudgetCap = zeroConstraint.cap;
                } else {
                    const workerCount = Math.min(maxConcurrency, kTrials);
                    const workers = Array.from({ length: workerCount }, () =>
                        this.runWorker(
                            kTrials, parentTrialGroupId, budgetConstraints, activeLedgers,
                            getEffectiveEstimate, options, maxConcurrency === 1 ? sequentialDelayMs : 0,
                            internalController, state, executeTrial
                        )
                    );
                    await Promise.all(workers);
                }
            }
        } finally {
            detachAbort();
        }

        const overrunConstraint = budgetConstraints.find((c) => c.ledger.SpentUSD > c.cap + BUDGET_EPSILON);
        if (overrunConstraint) {
            state.budgetExceeded = true;
            state.stopReason = state.stopReason ?? 'budget';
            state.trippedBudgetCap = state.trippedBudgetCap ?? overrunConstraint.cap;
        }

        const reportedBudgetCap = state.trippedBudgetCap
            ?? (budgetConstraints.length > 0 ? Math.min(...budgetConstraints.map((c) => c.cap)) : null);
        return this.buildResult(kTrials, parentTrialGroupId, passAtKValues, reportedBudgetCap, options, state);
    }

    private buildResult(
        kTrials: number,
        parentTrialGroupId: string,
        passAtKValues: number[],
        budgetCap: number | null,
        options: TrialSchedulerOptions,
        state: SchedulerState
    ): TrialSchedulerResult {
        const executedOrdered = [...state.executedResults.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, r]) => r);

        const skipReason: 'budget' | 'abort' = state.stopReason ?? (state.aborted ? 'abort' : 'budget');
        const allResults = new Map<number, TestRunResult>(state.executedResults);
        let skippedCount = 0;
        for (let idx = 1; idx <= kTrials; idx++) {
            if (!allResults.has(idx)) {
                skippedCount++;
                allResults.set(idx, createSkippedTrialResult(idx, kTrials, parentTrialGroupId, options.Seed, skipReason, budgetCap, options));
            }
        }
        const orderedResults = [...allResults.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, r]) => r);

        const projectionInputs: CostProjectionRunInput[] = [
            ...(options.ExistingParentSummaryRuns ?? []),
            ...executedOrdered.map((r) => ({
                TestRunId: r.testRunId,
                CostUSD: r.totalCost,
                ParentTrialGroupId: r.trial?.parentTrialGroupId ?? parentTrialGroupId,
                IsParallelParent: false,
            })),
        ];
        const parentCostProjection = ProjectParallelParentCost(projectionInputs);

        const scoredOrdered = executedOrdered.filter((r) => r.status !== 'Skipped');
        const summary = ComputeTrialSummaryStats(
            scoredOrdered.map((r) => ({
                Passed: r.status === 'Passed',
                DurationMs: r.durationMs,
                CostUSD: r.totalCost,
            })),
            passAtKValues
        );
        summary.TotalCostUSD = parentCostProjection.TotalCostUSD;

        const truncated = skippedCount > 0 && (state.budgetExceeded || state.aborted);
        return {
            ParentTrialGroupId: parentTrialGroupId,
            Results: orderedResults,
            Summary: summary,
            ParentCostProjection: parentCostProjection,
            PeakConcurrency: state.peakConcurrency,
            CompletedCount: executedOrdered.length,
            ErrorCount: state.errorCount,
            SkippedCount: skippedCount,
            BudgetExceeded: state.budgetExceeded,
            Aborted: state.aborted,
            Truncated: truncated,
            ...(truncated ? { TruncationReason: skipReason } : {}),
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
        budgetConstraints: readonly BudgetConstraint[],
        estimatedCost: number,
        state: SchedulerState,
        controller: AbortController
    ): boolean {
        if (controller.signal.aborted) {
            state.aborted = true;
            state.stopReason = state.stopReason ?? 'abort';
            return false;
        }
        for (const constraint of budgetConstraints) {
            const { cap, ledger } = constraint;
            const projected = ledger.SpentUSD + ledger.ReservedUSD + estimatedCost;
            const overBudget = cap <= BUDGET_EPSILON
                ? true
                : estimatedCost > 0
                    ? projected > cap + BUDGET_EPSILON
                    : ledger.SpentUSD >= cap - BUDGET_EPSILON;
            if (overBudget) {
                state.budgetExceeded = true;
                state.stopReason = state.stopReason ?? 'budget';
                state.trippedBudgetCap = state.trippedBudgetCap ?? cap;
                return false;
            }
        }
        return true;
    }

    private async runWorker(
        kTrials: number,
        parentTrialGroupId: string,
        budgetConstraints: readonly BudgetConstraint[],
        activeLedgers: readonly TrialBudgetLedger[],
        getEffectiveEstimate: () => number,
        options: TrialSchedulerOptions,
        sequentialDelayMs: number,
        controller: AbortController,
        state: SchedulerState,
        executeTrial: (ctx: ScheduledTrialContext) => Promise<TestRunResult>
    ): Promise<void> {
        while (state.nextIndex <= kTrials) {
            let releaseProbe: (() => void) | undefined;
            try {
                // Serialize unestimated cost probes across workers and shared ledgers until a cost > 0 is observed.
                if (budgetConstraints.length > 0 && getEffectiveEstimate() === 0 && activeLedgers.some((l) => l.MaxObservedCostUSD === 0)) {
                    const acquired = await AcquireTrialBudgetProbeSlot(activeLedgers, controller.signal);
                    if (acquired === 'aborted') {
                        state.aborted = true;
                        state.stopReason = state.stopReason ?? 'abort';
                        return;
                    }
                    releaseProbe = acquired;
                    if (state.nextIndex > kTrials) {
                        return;
                    }
                }

                if (!this.canSpawnNext(budgetConstraints, getEffectiveEstimate(), state, controller)) {
                    return;
                }

                const trialIndex = state.nextIndex++;
                if (sequentialDelayMs > 0 && trialIndex > 1) {
                    const cancelled = await this.waitWithAbort(sequentialDelayMs, controller.signal);
                    if (cancelled) {
                        state.aborted = true;
                        state.stopReason = state.stopReason ?? 'abort';
                        return;
                    }
                    if (!this.canSpawnNext(budgetConstraints, getEffectiveEstimate(), state, controller)) {
                        return;
                    }
                }

                await this.executeSingleTrial(
                    trialIndex, kTrials, parentTrialGroupId, options, activeLedgers,
                    getEffectiveEstimate(), controller, state, executeTrial
                );
            } finally {
                releaseProbe?.();
            }
        }
    }

    private async executeSingleTrial(
        trialIndex: number,
        kTrials: number,
        parentTrialGroupId: string,
        options: TrialSchedulerOptions,
        ledgers: readonly TrialBudgetLedger[],
        reservation: number,
        controller: AbortController,
        state: SchedulerState,
        executeTrial: (ctx: ScheduledTrialContext) => Promise<TestRunResult>
    ): Promise<void> {
        const { seed, metadata } = deriveTrialMetadata(trialIndex, kTrials, parentTrialGroupId, options.Seed);
        const startedAt = new Date();

        state.inFlight++;
        state.peakConcurrency = Math.max(state.peakConcurrency, state.inFlight);
        for (const ledger of ledgers) {
            ledger.ReservedUSD += reservation;
        }

        try {
            const result = await executeTrial({
                Index: trialIndex,
                Total: kTrials,
                ParentTrialGroupId: parentTrialGroupId,
                Seed: seed,
                AbortSignal: controller.signal,
                TrialMetadata: metadata,
            });
            const cost = Number.isFinite(result.totalCost) && result.totalCost > 0 ? result.totalCost : 0;
            for (const ledger of ledgers) {
                ledger.SpentUSD += cost;
                if (cost > ledger.MaxObservedCostUSD) {
                    ledger.MaxObservedCostUSD = cost;
                }
            }
            result.trial = result.trial ?? metadata;
            state.executedResults.set(trialIndex, result);
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            LogError(`[TrialScheduler] Trial ${trialIndex}/${kTrials} threw an error — recording as Error result`, undefined, error);
            state.errorCount++;
            state.executedResults.set(
                trialIndex,
                createErrorTrialResult(error, trialIndex, metadata, startedAt, new Date(), options)
            );
        } finally {
            for (const ledger of ledgers) {
                ledger.ReservedUSD = Math.max(0, ledger.ReservedUSD - reservation);
            }
            state.inFlight--;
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
