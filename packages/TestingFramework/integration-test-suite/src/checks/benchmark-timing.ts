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
/** Millisecond floor for a valid positive suite calibration checkpoint to prevent tiny-clock blowup. */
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
/** Minimum negative percent delta (<= -10%) required to classify an informational/per-metric timing row as IMPROVED. */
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

export type BenchmarkPlatformKey = 'sqlserver' | 'postgresql';

export interface DialectBaselineProfiles<T> {
    Baseline: T;
    CIBaseline?: T;
    BaselinePostgres?: T;
    CIBaselinePostgres?: T;
}

export interface SelectedBaselineProfile<T> {
    ProfileKey: 'Baseline' | 'CIBaseline' | 'BaselinePostgres' | 'CIBaselinePostgres';
    Profile: T | undefined;
}

/**
 * Selects the exact baseline profile matching `(platformKey, isCIProfile)`.
 * Never silently falls back across database engines (SQL Server vs PostgreSQL), because
 * raw-driver calibration costs differ structurally across engines; returning `Profile: undefined`
 * forces PB18 to fail closed instead of comparing against the wrong database baseline.
 */
export function SelectBaselineProfile<T>(
    doc: DialectBaselineProfiles<T>,
    platformKey: BenchmarkPlatformKey,
    isCIProfile: boolean,
): SelectedBaselineProfile<T> {
    if (platformKey === 'postgresql') {
        return isCIProfile
            ? { ProfileKey: 'CIBaselinePostgres', Profile: doc.CIBaselinePostgres }
            : { ProfileKey: 'BaselinePostgres', Profile: doc.BaselinePostgres };
    }
    return isCIProfile
        ? { ProfileKey: 'CIBaseline', Profile: doc.CIBaseline }
        : { ProfileKey: 'Baseline', Profile: doc.Baseline };
}

export interface SuiteCalibrationSpec {
    /** Fixed number of pure-V8 JSON/Map/regex iterations (no MJ framework code). */
    CpuIterations: number;
    /** Fixed number of lightweight raw-driver SQL read roundtrips on the active DB connection. */
    DbReadIterations: number;
    /** Fixed number of lightweight raw-driver SQL write (INSERT/UPDATE/DELETE) cycles on the active DB connection. */
    DbWriteIterations: number;
}

/**
 * Same-run calibration workload bracketing the Primitives suite (PB1–PB6, PB13, PB15–PB17).
 * Sized to mirror the suite's ~50% JS CPU / ~50% DB read+write profile.
 */
export const PRIMITIVES_CALIBRATION_SPEC: Readonly<SuiteCalibrationSpec> = {
    CpuIterations: 400, // Pure-V8 JSON + Map + regex loop mirroring CPU primitives
    DbReadIterations: 8, // 8 raw-driver SELECT COUNT(*) roundtrips mirroring PB16 read share
    DbWriteIterations: 3, // 3 raw-driver INSERT+UPDATE+DELETE WAL-flushing cycles mirroring PB13 write share
};

/**
 * Same-run calibration workload bracketing the Deterministic Agent Framework suite (PB7–PB9).
 * Sized to mirror PB7–PB9's ~20% JS CPU / ~80% DB read+write profile.
 */
export const AGENT_FRAMEWORK_CALIBRATION_SPEC: Readonly<SuiteCalibrationSpec> = {
    CpuIterations: 300, // Pure-V8 15 KB payload JSON/Map loop
    DbReadIterations: 12, // 12 raw-driver SELECT COUNT(*) roundtrips capturing pool + DB container latency
    DbWriteIterations: 6, // 6 raw-driver INSERT+UPDATE+DELETE cycles capturing WAL/disk write latency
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
    /** Measured `suite_ms / median(calibration_samples_ms)` from the current run. Non-finite or <= 0 fails closed. */
    CurrentRatio: number;
    /** Stored `suite_ms / calibration_ms` baseline ratio from `wave4-baseline.json`. Non-finite or <= 0 fails closed. */
    BaselineRatio: number;
    /** Ratio multiplier above which the gate emits WARN (e.g. 1.25). */
    WarnMultiplier: number;
    /** Ratio multiplier above which the gate enforces hard FAIL on BOTH CI and local (e.g. 1.6 or 1.75). */
    FailMultiplier: number;
    /** When true (`MJ_PERF_STRICT_TIMING=1`), even warn-band regressions escalate to FAIL. */
    StrictTiming: boolean;
}

export interface PerMetricTimingEvaluationInput {
    CurrentMs: number;
    BaselineMs: number;
    DeltaPct: number;
    FailMultiplier: number;
    WarnPct: number;
    MinFailDeltaMs: number;
    MinWarnDeltaMs: number;
    /** On local/dedicated runs (`false`), single-metric regressions above `FailMultiplier` hard-FAIL. */
    IsCIProfile: boolean;
    /** When true (`MJ_PERF_STRICT_TIMING=1`), single-metric regressions hard-FAIL on CI too. */
    StrictTiming: boolean;
}

export interface InformationalTimingEvaluationInput {
    CurrentMs: number;
    BaselineMs: number;
    DeltaPct: number;
    WarnPct: number;
    MinWarnDeltaMs: number;
    /** Informational aggregate/calibration absolute-ms rows never hard-FAIL unless `MJ_PERF_STRICT_TIMING=1`. */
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
 * using only plain JS objects so CPU calibration is independent of MJ framework code.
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
 * Runs one fixed same-run calibration checkpoint (pure-V8 CPU + DB reads + DB writes) on the active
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
 * Fails closed (returns `NaN`) when `suiteMs` is missing/non-finite/`<= 0`, or when
 * `calibrationSamplesMs` is empty or contains any non-finite/`<= 0` sample.
 * A median of 3 or 4 bracketed checkpoints rejects one transient calibration outlier so a single
 * GC stall during calibration cannot inflate `calibrationMs` and mask a real regression.
 */
export function ComputeCalibratedRatio(
    suiteMs: number | undefined,
    calibrationSamplesMs: readonly number[],
): number {
    if (suiteMs === undefined || !Number.isFinite(suiteMs) || suiteMs <= 0) {
        return Number.NaN;
    }
    if (
        calibrationSamplesMs.length === 0 ||
        calibrationSamplesMs.some((sample) => !Number.isFinite(sample) || sample <= 0)
    ) {
        return Number.NaN;
    }
    const medianCalibrationMs = Math.max(MIN_CALIBRATION_MS, ComputeMedian(calibrationSamplesMs));
    return Number((suiteMs / medianCalibrationMs).toFixed(2));
}

/**
 * Hard-gated classifier for calibrated suite and per-agent ratios (`suite_ms / calibration_ms`).
 * Enforces hard `FAIL` identically on BOTH CI and local runs whenever the calibrated ratio
 * exceeds `BaselineRatio * FailMultiplier`, and fails closed (`FAIL`) on any `NaN`, non-finite,
 * or non-positive input so missing/malformed baselines or skipped checks can never silently pass.
 */
export function ClassifyCalibratedRatioStatus(input: CalibratedRatioEvaluationInput): BenchmarkRowStatus {
    if (
        !Number.isFinite(input.CurrentRatio) ||
        input.CurrentRatio <= 0 ||
        !Number.isFinite(input.BaselineRatio) ||
        input.BaselineRatio <= 0 ||
        !Number.isFinite(input.WarnMultiplier) ||
        input.WarnMultiplier <= 0 ||
        !Number.isFinite(input.FailMultiplier) ||
        input.FailMultiplier <= 0
    ) {
        return 'FAIL';
    }
    const slownessFactor = input.CurrentRatio / input.BaselineRatio;
    if (!Number.isFinite(slownessFactor) || slownessFactor > input.FailMultiplier) {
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

export interface CalibratedMetricBaseline {
    /** Stored `metric_ms / calibration_ms` ratio. */
    Ratio: number;
    /** Calibration time stored with that ratio. */
    CalibrationMs: number;
    /**
     * Share (0..1) of the metric's baseline time that does not change with runner speed, such as fixed
     * network-timer waits. 0 means the whole metric speeds up and slows down with the calibration.
     */
    RunnerIndependentShare: number;
}

/**
 * Returns the baseline ratio to expect on a runner whose calibration took `currentCalibrationMs`.
 * Dividing a fixed wait by a faster runner's smaller calibration inflates the ratio although nothing
 * got slower, so the fixed share is held constant in ms and only the rest scales with the runner.
 * Fails closed (`NaN`) on invalid input.
 */
export function AdjustBaselineRatioForRunnerSpeed(baseline: CalibratedMetricBaseline, currentCalibrationMs: number): number {
    const share = baseline.RunnerIndependentShare;
    const inputs = [baseline.Ratio, baseline.CalibrationMs, currentCalibrationMs];
    if (inputs.some((v) => !Number.isFinite(v) || v <= 0) || !(share >= 0 && share <= 1)) {
        return Number.NaN;
    }
    return Number((baseline.Ratio * (1 - share + (share * baseline.CalibrationMs) / currentCalibrationMs)).toFixed(2));
}

export interface CalibratedTimingSample {
    SuiteMs: number | undefined;
    CalibrationSamplesMs: readonly number[];
}

export interface SettleCalibratedMetricOptions {
    First: CalibratedTimingSample;
    Baseline: CalibratedMetricBaseline;
    WarnMultiplier: number;
    FailMultiplier: number;
    /** A re-measurement clears the metric only at or under this multiple of the baseline. */
    ClearMultiplier: number;
    StrictTiming: boolean;
    /** Measures the metric again with its own fresh calibration samples. */
    Remeasure: () => Promise<CalibratedTimingSample>;
}

export interface SettledCalibratedMetric {
    /** The measurement the gate should judge: the first one, or the re-measurement that cleared it. */
    SuiteMs: number | undefined;
    CurrentRatio: number;
    /** Baseline ratio adjusted to the runner speed seen by that measurement. */
    BaselineRatio: number;
    /** Slowness factor (current / baseline) of every measurement taken, in order. */
    SlownessFactors: number[];
    /** True when a re-measurement cleared the metric, so the values above are not the first measurement's. */
    ClearedByRepeat: boolean;
}

/** Re-measurements taken before a metric over its limit is reported as a regression. */
const MAX_REMEASUREMENTS = 2;

/**
 * Confirms an over-limit metric before the gate fails on it. A stall hits one measurement; a real
 * regression hits all of them. The metric is cleared only when a re-measurement lands inside the stricter
 * `ClearMultiplier`: a repeat runs with warm caches, so merely dropping under the fail limit proves little.
 * A metric within its limit is never re-measured, and an invalid measurement is never retried away.
 */
export async function SettleCalibratedMetric(options: SettleCalibratedMetricOptions): Promise<SettledCalibratedMetric> {
    const { Baseline, WarnMultiplier, FailMultiplier, ClearMultiplier, StrictTiming } = options;
    const evaluate = (sample: CalibratedTimingSample): SettledCalibratedMetric => {
        const currentRatio = ComputeCalibratedRatio(sample.SuiteMs, sample.CalibrationSamplesMs);
        const baselineRatio = Number.isFinite(currentRatio)
            ? AdjustBaselineRatioForRunnerSpeed(Baseline, ComputeMedian(sample.CalibrationSamplesMs))
            : Number.NaN;
        return {
            SuiteMs: sample.SuiteMs,
            CurrentRatio: currentRatio,
            BaselineRatio: baselineRatio,
            SlownessFactors: [Number((currentRatio / baselineRatio).toFixed(2))],
            ClearedByRepeat: false,
        };
    };

    const first = evaluate(options.First);
    const status = ClassifyCalibratedRatioStatus({ ...first, WarnMultiplier, FailMultiplier, StrictTiming });
    if (status !== 'FAIL' || !Number.isFinite(first.SlownessFactors[0])) {
        return first;
    }

    const factors = [...first.SlownessFactors];
    for (let i = 0; i < MAX_REMEASUREMENTS; i++) {
        const sample = await options.Remeasure();
        // Same runner, so pool the calibration: a slow moment spanning a repeat's few samples would otherwise
        // shrink its ratio and clear a real regression.
        const repeat = evaluate({
            SuiteMs: sample.SuiteMs,
            CalibrationSamplesMs: [...options.First.CalibrationSamplesMs, ...sample.CalibrationSamplesMs],
        });
        factors.push(repeat.SlownessFactors[0]);
        if (!Number.isFinite(repeat.SlownessFactors[0])) {
            return { ...repeat, SlownessFactors: factors };
        }
        if (repeat.CurrentRatio <= repeat.BaselineRatio * ClearMultiplier) {
            return { ...repeat, SlownessFactors: factors, ClearedByRepeat: true };
        }
    }
    return { ...first, SlownessFactors: factors };
}

export interface RunnerScaledLimitInput {
    /** Limit that applies on a runner of typical speed. */
    LimitMs: number;
    /** Time the fixed reference work took just now, on the same connection as the timing being judged. */
    ReferenceMs: number | null;
    /** Time the same reference work takes on a runner of typical speed. */
    TypicalReferenceMs: number;
    /** Limit that is never exceeded, however slow the runner is. */
    MaxLimitMs: number;
}

/**
 * Raises a fixed limit in proportion to how much slower than typical the runner is right now. The limit
 * never drops below `LimitMs`, so a fast runner cannot fail a timing that used to pass, and never goes
 * above `MaxLimitMs`, so a slow one cannot hide a large regression. Without a usable reference the limit
 * stays at `LimitMs`.
 */
export function ScaleLimitForRunnerSpeed(input: RunnerScaledLimitInput): number {
    const { LimitMs, ReferenceMs, TypicalReferenceMs, MaxLimitMs } = input;
    if (ReferenceMs === null || !Number.isFinite(ReferenceMs) || ReferenceMs <= 0 || !(TypicalReferenceMs > 0)) {
        return LimitMs;
    }
    return Math.max(LimitMs, Math.min(MaxLimitMs, LimitMs * (ReferenceMs / TypicalReferenceMs)));
}

/** A timing judged against a fixed limit, with every sample taken in order. */
export interface SettledTiming {
    WithinLimit: boolean;
    SamplesMs: number[];
}

/**
 * Confirms a timing over its fixed limit before a check fails on it. A stall on a shared runner hits one
 * measurement; a real regression hits all of them. A timing within its limit is never repeated, and a
 * repeat with no usable timing (missing, zero or non-finite) never clears one that is over it.
 */
export async function SettleTiming(
    firstMs: number,
    isWithinLimit: (ms: number) => boolean,
    remeasure: () => Promise<number>
): Promise<SettledTiming> {
    const samples = [firstMs];
    if (isWithinLimit(firstMs) || !Number.isFinite(firstMs)) {
        return { WithinLimit: isWithinLimit(firstMs), SamplesMs: samples };
    }
    for (let i = 0; i < MAX_REMEASUREMENTS; i++) {
        const ms = await remeasure();
        samples.push(ms);
        if (Number.isFinite(ms) && ms > 0 && isWithinLimit(ms)) {
            return { WithinLimit: true, SamplesMs: samples };
        }
    }
    return { WithinLimit: false, SamplesMs: samples };
}

/**
 * Classifies an individual primitive microbenchmark timing row (PB1–PB6, PB13, PB15–PB17).
 * Preserves local/dedicated hard `FAIL` above `MaxTimingRegressionMultiplierFail` (2.0x) while
 * emitting `WARN` on shared CI runners unless `MJ_PERF_STRICT_TIMING=1` is set.
 * Fails closed (`FAIL`) on non-finite or negative current timings.
 */
export function ClassifyPerMetricTimingStatus(input: PerMetricTimingEvaluationInput): BenchmarkRowStatus {
    if (!Number.isFinite(input.CurrentMs) || input.CurrentMs < 0 || !Number.isFinite(input.BaselineMs)) {
        return 'FAIL';
    }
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
 * Classifies an informational absolute wall-clock millisecond row (aggregate/calibration context
 * only — the hard gate for those suites lives on the calibrated ratio rows).
 * Fails closed (`FAIL`) on non-finite or negative current timings.
 */
export function ClassifyInformationalTimingStatus(input: InformationalTimingEvaluationInput): BenchmarkRowStatus {
    if (!Number.isFinite(input.CurrentMs) || input.CurrentMs < 0 || !Number.isFinite(input.BaselineMs)) {
        return 'FAIL';
    }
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

/** Computes the statistical median of a non-empty finite numeric series without mutating the input array. */
export function ComputeMedian(values: readonly number[]): number {
    if (values.length === 0) {
        throw new Error('ComputeMedian requires at least one value');
    }
    if (values.some((v) => !Number.isFinite(v))) {
        throw new Error('ComputeMedian requires all values to be finite numbers');
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / PAIR_AVERAGE_DIVISOR);
    if (sorted.length % PAIR_AVERAGE_DIVISOR === 1) {
        return sorted[mid];
    }
    return (sorted[mid - 1] + sorted[mid]) / PAIR_AVERAGE_DIVISOR;
}

/**
 * PB13 keeps the historical ten consecutive saves as the unit of work. Three full
 * batches are the smallest odd sample that tolerates one pause while still gating
 * on a slowdown in two batches. Never retry a failed save or filter invalid timings.
 */
export async function MeasureDatestampsOnlySaves(
    save: (index: number) => Promise<void>,
    clock: () => number = () => performance.now(),
): Promise<{ MedianMs: number; SamplesMs: number[] }> {
    const samples: number[] = [];
    for (let batch = 0; batch < 3; batch++) {
        const start = clock();
        for (let i = 0; i < 10; i++) {
            await save(batch * 10 + i);
        }
        const elapsedMs = Number((clock() - start).toFixed(2));
        if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
            throw new Error(`PB13: invalid elapsed time for batch ${batch + 1}: ${elapsedMs} ms`);
        }
        samples.push(elapsedMs);
    }
    return { MedianMs: ComputeMedian(samples), SamplesMs: samples };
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
