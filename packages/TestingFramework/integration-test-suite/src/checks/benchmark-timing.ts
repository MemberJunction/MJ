/**
 * Hardware-independent timing and same-run calibration helpers for benchmark speedup and
 * runner-invariant regression gates (PB15 / PB17 / PB18).
 */
import { performance } from 'node:perf_hooks';

/**
 * Millisecond floor per measured batch to prevent divide-by-zero on sub-millisecond operations.
 * This caps reported speedup ratios whenever the fast path completes below 0.05 ms, so it only
 * understates (never inflates) speedups — leave it at or below 0.05 ms so true gains stay safe.
 */
const DEFAULT_MIN_SAMPLE_MS = 0.05;
/** Millisecond floor for a suite calibration checkpoint to avoid divide-by-zero on synthetic clocks. */
const MIN_CALIBRATION_MS = 0.5;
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
/** Minimum negative percent delta (<= -10%) required to classify an informational timing row as IMPROVED. */
const IMPROVED_DELTA_PERCENT_THRESHOLD = -10;
/** Maximum slowness factor (<= 0.9x, i.e. >= 10% faster) required to classify a ratio row as IMPROVED. */
const IMPROVED_SLOWNESS_FACTOR_THRESHOLD = 0.9;
/** Number of structured records inside the fixed ~15 KB calibration payload (matches PB7–PB9 payload size). */
const CALIBRATION_PAYLOAD_RECORD_COUNT = 60;
/** Multiplier used to generate deterministic pseudo-varied record scores inside the calibration payload. */
const CALIBRATION_SCORE_STRIDE = 17;
/** Modulo ceiling for deterministic record scores inside the calibration payload. */
const CALIBRATION_SCORE_MODULO = 100;
/** Number of tier buckets assigned to calibration payload records. */
const CALIBRATION_TIER_BUCKETS = 4;

export type BenchmarkRowStatus = 'PASS' | 'IMPROVED' | 'WARN' | 'FAIL';

export interface SuiteCalibrationSpec {
    /** Fixed number of pure-V8 JSON/Map/regex iterations (zero MJ application code). */
    CpuIterations: number;
    /** Fixed number of lightweight raw SQL read roundtrips on the active DB connection. */
    DbReadIterations: number;
    /** Fixed number of lightweight raw SQL write (INSERT/UPDATE/DELETE) cycles on the active DB connection. */
    DbWriteIterations: number;
}

/**
 * Same-run calibration workload bracketing the Primitives suite (PB1–PB6, PB13, PB15–PB17).
 * Sized to mirror the suite's ~50% JS CPU / ~50% DB read+write profile (~40 ms local, ~200–350 ms CI).
 */
export const PRIMITIVES_CALIBRATION_SPEC: Readonly<SuiteCalibrationSpec> = {
    CpuIterations: 400, // ~15 ms local / ~80 ms CI pure-JS JSON + Map + regex loop
    DbReadIterations: 8, // 8 raw SELECT COUNT(*) roundtrips matching PB16 read share
    DbWriteIterations: 3, // 3 raw INSERT+UPDATE+DELETE WAL-flushing cycles matching PB13 write share
};

/**
 * Same-run calibration workload bracketing the Deterministic Agent Framework suite (PB7–PB9).
 * Sized to mirror PB7–PB9's ~20% JS CPU / ~80% DB read+write+RLS profile (~55 ms local, ~280–450 ms CI).
 */
export const AGENT_FRAMEWORK_CALIBRATION_SPEC: Readonly<SuiteCalibrationSpec> = {
    CpuIterations: 300, // ~11 ms local / ~60 ms CI pure-JS 15 KB payload JSON/Map loop
    DbReadIterations: 12, // 12 raw SELECT COUNT(*) roundtrips capturing pool + RLS session stamping
    DbWriteIterations: 6, // 6 raw INSERT+UPDATE+DELETE cycles capturing WAL/disk write latency
};

export interface SuiteCalibrationOptions extends SuiteCalibrationSpec {
    /** Number of unmeasured warmup passes to execute before timing (default: 0; pass 1 on first checkpoint). */
    WarmupPasses?: number;
    /** Optional high-resolution millisecond clock override for deterministic unit testing. */
    Clock?: () => number;
    /** Executes one raw DB read roundtrip on the active benchmark connection. */
    RunDbRead: () => Promise<void>;
    /** Executes one raw DB write (INSERT/UPDATE/DELETE) cycle on the active benchmark connection. */
    RunDbWrite: () => Promise<void>;
}

export interface SuiteCalibrationSample {
    TotalMs: number;
    CpuMs: number;
    DbReadMs: number;
    DbWriteMs: number;
    Checksum: number;
}

export interface CalibratedRatioEvaluationInput {
    /** Measured `suite_ms / median(calibration_samples_ms)` from the current run. */
    CurrentRatio: number;
    /** Stored `suite_ms / calibration_ms` baseline ratio from `wave4-baseline.json`. */
    BaselineRatio: number;
    /** Ratio multiplier above which the gate emits WARN (e.g. 1.25). */
    WarnMultiplier: number;
    /** Ratio multiplier above which the gate enforces hard FAIL on BOTH CI and local (e.g. 1.6). */
    FailMultiplier: number;
    /** When true (`MJ_PERF_STRICT_TIMING=1`), even warn-band regressions escalate to FAIL. */
    StrictTiming: boolean;
}

export interface InformationalTimingEvaluationInput {
    CurrentMs: number;
    BaselineMs: number;
    DeltaPct: number;
    WarnPct: number;
    MinWarnDeltaMs: number;
    /** Informational rows never hard-FAIL unless explicit `MJ_PERF_STRICT_TIMING=1` is enabled. */
    StrictTiming: boolean;
}

export interface CalibrationPayloadRecord {
    Id: string;
    Entity: string;
    Status: string;
    Score: number;
    Notes: string;
    Tags: string[];
}

export interface CalibrationPayload {
    Version: number;
    SessionTag: string;
    Records: CalibrationPayloadRecord[];
}

/**
 * Builds a fixed ~15 KB deterministic JSON payload (matching PB7–PB9's payload footprint)
 * using only plain JS objects so CPU calibration is 100% independent of MJ framework code.
 */
export function BuildCalibrationPayload(): CalibrationPayload {
    const records: CalibrationPayloadRecord[] = [];
    for (let i = 1; i <= CALIBRATION_PAYLOAD_RECORD_COUNT; i++) {
        records.push({
            Id: `cal-${String(i).padStart(4, '0')}`,
            Entity: i % 3 === 0 ? 'MJ: AI Agents' : i % 2 === 0 ? 'MJ: Entity Fields' : 'MJ: Entities',
            Status: 'Active',
            Score: (i * CALIBRATION_SCORE_STRIDE) % CALIBRATION_SCORE_MODULO,
            Notes: `Structured benchmark calibration item #${i} carrying representative metadata and analytical notes for timing calibration.`,
            Tags: ['benchmark', `tier-${(i % CALIBRATION_TIER_BUCKETS) + 1}`, 'memberjunction'],
        });
    }
    return {
        Version: 1,
        SessionTag: 'mj-perf-calibration',
        Records: records,
    };
}

/**
 * Executes a deterministic pure-V8 CPU calibration loop (`JSON.stringify` + `JSON.parse` +
 * `Map` indexing/lookups + regex replacement) and returns a checksum to prevent dead-code elimination.
 */
export function RunCpuCalibrationLoop(iterations: number, payload: CalibrationPayload = BuildCalibrationPayload()): number {
    let checksum = 0;
    for (let n = 0; n < iterations; n++) {
        const serialized = JSON.stringify(payload);
        const parsed = JSON.parse(serialized) as CalibrationPayload;
        const scoreById = new Map<string, number>();
        for (const record of parsed.Records) {
            scoreById.set(record.Id, record.Score);
        }
        for (const record of parsed.Records) {
            checksum += (scoreById.get(record.Id) ?? 0) + record.Notes.replace(/calibration/g, 'cal').length;
        }
    }
    return checksum;
}

/**
 * Runs one fixed same-run calibration checkpoint (CPU + DB reads + DB writes) on the active
 * runner and database connection so `suite_ms / median(calibration_ms)` cancels runner speed
 * and DB container variance while remaining sensitive to real MJ framework regressions.
 */
export async function MeasureSuiteCalibration(options: SuiteCalibrationOptions): Promise<SuiteCalibrationSample> {
    const clock = options.Clock ?? (() => performance.now());
    const payload = BuildCalibrationPayload();
    const warmupPasses = Math.max(0, options.WarmupPasses ?? 0);

    for (let w = 0; w < warmupPasses; w++) {
        RunCpuCalibrationLoop(Math.min(10, Math.max(1, options.CpuIterations)), payload);
        if (options.DbReadIterations > 0) {
            await options.RunDbRead();
        }
        if (options.DbWriteIterations > 0) {
            await options.RunDbWrite();
        }
    }

    const cpuStart = clock();
    const checksum = RunCpuCalibrationLoop(options.CpuIterations, payload);
    const cpuMs = Math.max(0, clock() - cpuStart);

    const dbReadStart = clock();
    for (let r = 0; r < options.DbReadIterations; r++) {
        await options.RunDbRead();
    }
    const dbReadMs = Math.max(0, clock() - dbReadStart);

    const dbWriteStart = clock();
    for (let w = 0; w < options.DbWriteIterations; w++) {
        await options.RunDbWrite();
    }
    const dbWriteMs = Math.max(0, clock() - dbWriteStart);

    const totalMs = Math.max(MIN_CALIBRATION_MS, cpuMs + dbReadMs + dbWriteMs);
    return {
        TotalMs: Number(totalMs.toFixed(2)),
        CpuMs: Number(cpuMs.toFixed(2)),
        DbReadMs: Number(dbReadMs.toFixed(2)),
        DbWriteMs: Number(dbWriteMs.toFixed(2)),
        Checksum: checksum,
    };
}

/**
 * Computes the runner-invariant calibrated suite ratio (`suiteMs / median(calibrationSamplesMs)`).
 * Using the median of bracketed calibration checkpoints prevents a single transient GC/CPU stall
 * during calibration from artificially inflating `calibrationMs` and masking a real regression.
 */
export function ComputeCalibratedRatio(suiteMs: number, calibrationSamplesMs: readonly number[]): number {
    const medianCalibrationMs = Math.max(MIN_CALIBRATION_MS, ComputeMedian(calibrationSamplesMs));
    return Number((suiteMs / medianCalibrationMs).toFixed(2));
}

/**
 * Hard-gated classifier for calibrated suite ratios (`suite_ms / calibration_ms`).
 * Enforces hard `FAIL` identically on BOTH CI and local runs whenever the calibrated ratio
 * exceeds `BaselineRatio * FailMultiplier` — runner speed cancels out, so real regressions fail everywhere.
 */
export function ClassifyCalibratedRatioStatus(input: CalibratedRatioEvaluationInput): BenchmarkRowStatus {
    const safeBaseline = Math.max(DEFAULT_MIN_SAMPLE_MS, input.BaselineRatio);
    const slownessFactor = input.CurrentRatio / safeBaseline;
    if (slownessFactor > input.FailMultiplier) {
        return 'FAIL';
    }
    if (slownessFactor > input.WarnMultiplier) {
        return input.StrictTiming ? 'FAIL' : 'WARN';
    }
    if (slownessFactor <= IMPROVED_SLOWNESS_FACTOR_THRESHOLD) {
        return 'IMPROVED';
    }
    return 'PASS';
}

/**
 * Classifies an informational absolute wall-clock millisecond row (context only — never the
 * hard regression gate unless `MJ_PERF_STRICT_TIMING=1` is explicitly requested).
 */
export function ClassifyInformationalTimingStatus(input: InformationalTimingEvaluationInput): BenchmarkRowStatus {
    if (input.DeltaPct <= IMPROVED_DELTA_PERCENT_THRESHOLD) {
        return 'IMPROVED';
    }
    if (input.DeltaPct > input.WarnPct && input.CurrentMs - input.BaselineMs > input.MinWarnDeltaMs) {
        return input.StrictTiming ? 'FAIL' : 'WARN';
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
