/**
 * Hardware-independent timing helpers for in-process benchmark speedup comparisons.
 */
import { performance } from 'node:perf_hooks';

/**
 * Millisecond floor per measured batch to prevent divide-by-zero on sub-millisecond operations.
 * This caps reported speedup ratios whenever the fast path completes below 0.05 ms, so it only
 * understates (never inflates) speedups — leave it at or below 0.05 ms so true gains stay safe.
 */
const DEFAULT_MIN_SAMPLE_MS = 0.05;
/** Default warmup executions run on both code paths before recording timed trials. */
const DEFAULT_WARMUP_TRIALS = 2;
/** Default number of interleaved paired trials evaluated for median statistics. */
const DEFAULT_TRIALS = 7;
/** Default number of inner batches summed inside each timed sample to reduce timer quantization noise. */
const DEFAULT_INNER_BATCHES = 1;
/** Default decimal precision when rounding reported speedup ratios. */
const DEFAULT_RATIO_DECIMALS = 1;
/** Millisecond rounding decimal precision (2 decimals = 0.01 ms). */
const TIMING_ROUND_SCALE = 100;
/** Base used for variable decimal rounding (`10 ** decimals`). */
const DECIMAL_BASE = 10;
/** Divisor to average an even-length median pair. */
const PAIR_AVERAGE_DIVISOR = 2;
/** Minimum negative percent delta (<= -10%) required to classify an absolute-ms row as IMPROVED. */
const IMPROVED_DELTA_PERCENT_THRESHOLD = -10;
/** Maximum slowness factor (<= 0.9x, i.e. >= 10% faster) required to classify a factor row as IMPROVED. */
const IMPROVED_SLOWNESS_FACTOR_THRESHOLD = 0.9;

export type BenchmarkRowStatus = 'PASS' | 'IMPROVED' | 'WARN' | 'FAIL';

export interface AbsoluteTimingEvaluationInput {
    CurrentMs: number;
    BaselineMs: number;
    DeltaPct: number;
    FailMultiplier: number;
    WarnPct: number;
    MinFailDeltaMs: number;
    MinWarnDeltaMs: number;
    IsCIProfile: boolean;
    StrictTiming: boolean;
}

export interface AggregateSlownessFactorInput {
    Factor: number;
    WarnMultiplier: number;
    FailMultiplier: number;
    IsCIProfile: boolean;
    StrictTiming: boolean;
}

/**
 * Classifies an absolute wall-clock millisecond benchmark row against its baseline gates.
 *
 * On shared CI runners (`IsCIProfile && !StrictTiming`), both single-metric and aggregate
 * absolute-ms regressions emit `WARN` so transient 4-vCPU contention and baseline runner drift
 * surface as GitHub Actions warnings instead of flaking PRs, while structural invariants and
 * paired self-normalized speedup ratios remain hard `FAIL`. Local/dedicated runs (`!IsCIProfile`)
 * and explicit `MJ_PERF_STRICT_TIMING=1` (`StrictTiming`) enforce hard `FAIL`.
 */
export function ClassifyAbsoluteTimingStatus(input: AbsoluteTimingEvaluationInput): BenchmarkRowStatus {
    if (input.DeltaPct <= IMPROVED_DELTA_PERCENT_THRESHOLD) {
        return 'IMPROVED';
    }
    if (
        input.CurrentMs > input.BaselineMs * input.FailMultiplier &&
        input.CurrentMs - input.BaselineMs > input.MinFailDeltaMs
    ) {
        return input.IsCIProfile && !input.StrictTiming ? 'WARN' : 'FAIL';
    }
    if (input.DeltaPct > input.WarnPct && input.CurrentMs - input.BaselineMs > input.MinWarnDeltaMs) {
        return input.StrictTiming ? 'FAIL' : 'WARN';
    }
    return 'PASS';
}

/**
 * Classifies an aggregate absolute-ms slowness factor row (`Aggregate Primitives Slowness Factor`
 * / `Aggregate Agent Framework Slowness Factor`).
 *
 * Mirrors {@link ClassifyAbsoluteTimingStatus}: emits `WARN` on shared CI runners unless
 * `MJ_PERF_STRICT_TIMING=1` is set, and enforces hard `FAIL` on local/dedicated runs.
 */
export function ClassifyAggregateSlownessFactorStatus(input: AggregateSlownessFactorInput): BenchmarkRowStatus {
    if (input.Factor > input.FailMultiplier) {
        return input.IsCIProfile && !input.StrictTiming ? 'WARN' : 'FAIL';
    }
    if (input.Factor > input.WarnMultiplier) {
        return input.StrictTiming ? 'FAIL' : 'WARN';
    }
    if (input.Factor <= IMPROVED_SLOWNESS_FACTOR_THRESHOLD) {
        return 'IMPROVED';
    }
    return 'PASS';
}

export interface PairedSpeedupOptions {
    /** Number of unmeasured warmup batches to run on each path first (default: 2). */
    WarmupTrials?: number;
    /** Number of paired interleaved trials to measure (default: 7). */
    Trials?: number;
    /** Number of batches executed inside each trial, divided out before computing per-batch ms (default: 1). */
    InnerBatches?: number;
    /** Floor applied to each sample in ms (default: 0.05). */
    MinSampleMs?: number;
    /** Decimal places for `MedianSpeedupRatio` (default: 1). */
    RatioDecimals?: number;
    /** Optional high-resolution millisecond clock override for deterministic unit testing. */
    Clock?: () => number;
    /** Optimized implementation under test (one batch). */
    RunFast: () => void;
    /** Unoptimized baseline implementation (one batch). */
    RunBaseline: () => void;
}

export interface PairedSpeedupResult {
    FastMedianMs: number;
    BaselineMedianMs: number;
    MedianSpeedupRatio: number;
    FastSamplesMs: number[];
    BaselineSamplesMs: number[];
    PairedRatios: number[];
}

/** Computes the statistical median of a non-empty numeric series without mutating the input array. */
export function ComputeMedian(values: readonly number[]): number {
    if (values.length === 0) {
        throw new Error('ComputeMedian requires at least one value');
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / PAIR_AVERAGE_DIVISOR);
    if (sorted.length % PAIR_AVERAGE_DIVISOR === 1) {
        return sorted[mid];
    }
    return (sorted[mid - 1] + sorted[mid]) / PAIR_AVERAGE_DIVISOR;
}

function measureBatches(
    clock: () => number,
    runBatch: () => void,
    innerBatches: number,
    minSampleMs: number,
): number {
    const start = clock();
    for (let b = 0; b < innerBatches; b++) {
        runBatch();
    }
    const perBatchMs = (clock() - start) / innerBatches;
    return Math.max(minSampleMs, Math.round(perBatchMs * TIMING_ROUND_SCALE) / TIMING_ROUND_SCALE);
}

/**
 * Benchmarks `RunFast` against `RunBaseline` using JIT warmup and interleaved paired trials, then
 * aggregates via median paired ratio (`baselineMs / fastMs`) so transient OS/GC jitter on shared
 * runners cannot distort the true algorithmic speedup.
 */
export function MeasurePairedSpeedup(options: PairedSpeedupOptions): PairedSpeedupResult {
    const warmup = Math.max(0, options.WarmupTrials ?? DEFAULT_WARMUP_TRIALS);
    const trials = Math.max(1, options.Trials ?? DEFAULT_TRIALS);
    const innerBatches = Math.max(1, options.InnerBatches ?? DEFAULT_INNER_BATCHES);
    const minSampleMs = options.MinSampleMs ?? DEFAULT_MIN_SAMPLE_MS;
    const ratioDecimals = Math.max(0, options.RatioDecimals ?? DEFAULT_RATIO_DECIMALS);
    const ratioScale = Math.pow(DECIMAL_BASE, ratioDecimals);
    const clock = options.Clock ?? (() => performance.now());

    for (let w = 0; w < warmup; w++) {
        options.RunFast();
        options.RunBaseline();
    }

    const fastSamples: number[] = [];
    const baselineSamples: number[] = [];
    const pairedRatios: number[] = [];

    for (let t = 0; t < trials; t++) {
        const fastFirst = t % PAIR_AVERAGE_DIVISOR === 0;
        let fastMs: number;
        let baselineMs: number;
        if (fastFirst) {
            fastMs = measureBatches(clock, options.RunFast, innerBatches, minSampleMs);
            baselineMs = measureBatches(clock, options.RunBaseline, innerBatches, minSampleMs);
        } else {
            baselineMs = measureBatches(clock, options.RunBaseline, innerBatches, minSampleMs);
            fastMs = measureBatches(clock, options.RunFast, innerBatches, minSampleMs);
        }
        fastSamples.push(fastMs);
        baselineSamples.push(baselineMs);
        pairedRatios.push(baselineMs / fastMs);
    }

    const fastMedianMs = Number(ComputeMedian(fastSamples).toFixed(2));
    const baselineMedianMs = Number(ComputeMedian(baselineSamples).toFixed(2));
    const medianRatio = Math.round(ComputeMedian(pairedRatios) * ratioScale) / ratioScale;

    return {
        FastMedianMs: fastMedianMs,
        BaselineMedianMs: baselineMedianMs,
        MedianSpeedupRatio: medianRatio,
        FastSamplesMs: fastSamples,
        BaselineSamplesMs: baselineSamples,
        PairedRatios: pairedRatios,
    };
}
