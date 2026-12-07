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
/** Single unmeasured JIT warmup iteration run before recording CPU calibration samples. */
const DEFAULT_CALIBRATION_WARMUP_TRIALS = 1;
/** Unmeasured sequential raw DB pings run before timing so pools/TLS connections finish warming. */
const DEFAULT_CALIBRATION_DB_WARMUP_PINGS = 5;
/** Number of timed neutral CPU batches per calibration bracket (median filters GC jitter). */
const DEFAULT_CALIBRATION_CPU_TRIALS = 5;
/** Number of timed raw-SQL ping batches per calibration bracket (median filters socket jitter). */
const DEFAULT_CALIBRATION_DB_TRIALS = 3;
/** Sequential raw queries executed inside one DB calibration trial so timing clears timer floor. */
const DEFAULT_CALIBRATION_DB_PINGS_PER_TRIAL = 15;
/** Number of neutral pure-JS passes per CPU batch (~10 ms on Apple Silicon). */
const CPU_REF_PASSES_PER_BATCH = 30;
/** Deterministic Map insert/lookup operations executed per pure-JS reference pass. */
const CPU_REF_MAP_OPS = 2_000;
/** Fixed key space cardinality for Map lookups inside the pure-JS CPU reference pass. */
const CPU_REF_MAP_KEY_CARDINALITY = 500;
/** Record array length serialized/parsed per JSON round inside the CPU reference pass. */
const CPU_REF_JSON_RECORDS = 80;
/** JSON stringify+parse cycles per CPU reference pass. */
const CPU_REF_JSON_ROUNDS = 12;
/** Minimum runner scale factor guarding against excessive amplification on ultra-fast hosts. */
const DEFAULT_MIN_RUNNER_SCALE_FACTOR = 0.5;
/**
 * Maximum runner scale factor cap preventing a slow or degenerating host from masking code regressions.
 * Grounded in Dec 2026 CI SQL observations (worst contended red run 4943.89ms vs clean CI 3556.65ms = 1.39x;
 * even at 1.45x max cap, a 2x code regression on current 1.50x CI yields 3.00x / 1.45 = 2.07x > 1.75x FAIL).
 */
const DEFAULT_MAX_RUNNER_SCALE_FACTOR = 1.45;
/** Default max allowed post-run reference drift ratio (post / pre) before failing for lingering contamination. */
const DEFAULT_MAX_POST_DRIFT_RATIO = 1.5;
/** Minimum CPU post-minus-pre drift (ms) before enforcing post-run drift ratio (avoids sub-ms jitter noise). */
const DEFAULT_MIN_CPU_DRIFT_DELTA_MS = 5;
/** Minimum DB post-minus-pre drift (ms) before enforcing post-run drift ratio (avoids fast-socket noise). */
const DEFAULT_MIN_DB_DRIFT_DELTA_MS = 20;
/** Baseline percentage threshold at which a run is marked IMPROVED relative to baseline. */
const IMPROVED_DELTA_PERCENT_THRESHOLD = -10;
/** Percentage conversion multiplier (`(ratio - 1) * 100`). */
const PERCENT_SCALE = 100;
/** Decimal precision scale factor (10 = 1 decimal place) for delta percentages. */
const ONE_DECIMAL_SCALE = 10;
/** Rounding precision scale (10000 = 4 decimal places) for runner scale factors. */
const SCALE_FACTOR_ROUND_SCALE = 10_000;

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

export interface RunnerCalibrationOptions {
    /** Number of unmeasured warmup batches before timing (default: 1). */
    WarmupTrials?: number;
    /** Number of pure-JS CPU trials per bracket (default: 5). */
    CpuTrials?: number;
    /** Number of raw-DB ping trials per bracket (default: 3). */
    DbTrials?: number;
    /** Sequential raw pings executed inside each DB trial (default: 15). */
    DbPingsPerTrial?: number;
    /** Millisecond floor per calibration trial (default: 0.05). */
    MinSampleMs?: number;
    /** Optional high-resolution millisecond clock override for deterministic unit testing. */
    Clock?: () => number;
    /** Optional CPU batch override for unit testing. */
    RunCpuBatch?: () => number;
    /** Optional neutral raw-database ping callback (must bypass framework/ORM/agent layers). */
    PingDb?: () => Promise<unknown>;
}

export interface RunnerBracketSample {
    Label: string;
    CpuMedianMs: number;
    DbMedianMs: number | null;
}

export interface RunnerCalibrationProfile {
    ReferenceCpuMs: number;
    ReferenceDbMs: number;
    CpuWeight: number;
    DbWeight: number;
    MinScaleFactor?: number;
    MaxScaleFactor?: number;
    /** When true, throws loudly if no DB ping samples were captured instead of falling back to CPU-only. */
    RequireDbCalibration?: boolean;
}

export interface RunnerCalibrationSummary {
    CpuMedianMs: number;
    DbMedianMs: number | null;
    CpuRatio: number;
    DbRatio: number | null;
    DbFallbackUsed: boolean;
    RawWeightedScale: number;
    ScaleFactor: number;
    Brackets: RunnerBracketSample[];
}

export interface PostDriftCheckOptions {
    MaxDriftRatio?: number;
    MinCpuDeltaMs?: number;
    MinDbDeltaMs?: number;
}

export interface PostDriftCheckResult {
    Passed: boolean;
    CpuDriftRatio: number;
    DbDriftRatio: number | null;
    MaxDriftRatio: number;
    Reasons: string[];
}

export interface CalibratedOverheadInput {
    RawMs: number;
    ScaleFactor: number;
    BaselineMs: number;
    WarnMultiplier: number;
    FailMultiplier: number;
    MinFailDeltaMs?: number;
    MinWarnDeltaMs?: number;
    MinScaleFactor?: number;
    MaxScaleFactor?: number;
    StrictTiming?: boolean;
}

export interface CalibratedOverheadEvaluation {
    RawMs: number;
    ScaleFactor: number;
    CalibratedMs: number;
    BaselineMs: number;
    CalibratedFactor: number;
    DeltaVsBaselinePercent: number;
    WarnMultiplier: number;
    FailMultiplier: number;
    Status: 'IMPROVED' | 'PASS' | 'WARN' | 'FAIL';
}

interface CpuRefRecord {
    Id: number;
    Tag: string;
    Values: number[];
}

function buildNeutralJsonPayload(): { Records: CpuRefRecord[] } {
    const records: CpuRefRecord[] = [];
    for (let i = 0; i < CPU_REF_JSON_RECORDS; i++) {
        records.push({ Id: i, Tag: `ref_${i % 13}`, Values: [i, i + 1, (i * 3) % 17] });
    }
    return { Records: records };
}

function runNeutralCpuPass(payload: { Records: CpuRefRecord[] }): number {
    const table = new Map<string, CpuRefRecord>();
    let checksum = 0;
    for (let i = 0; i < CPU_REF_MAP_OPS; i++) {
        const key = `k_${i % CPU_REF_MAP_KEY_CARDINALITY}`;
        table.set(key, { Id: i, Tag: `t_${i % 17}`, Values: [i, i + 1, i + 2] });
        const hit = table.get(`k_${(i * 7) % CPU_REF_MAP_KEY_CARDINALITY}`);
        if (hit) {
            checksum += hit.Values[1];
        }
    }
    for (let r = 0; r < CPU_REF_JSON_ROUNDS; r++) {
        const parsed = JSON.parse(JSON.stringify(payload)) as { Records: CpuRefRecord[] };
        checksum += parsed.Records.length;
    }
    return checksum;
}

/**
 * Fixed pure-JavaScript CPU reference workload with zero MemberJunction imports.
 * Measures raw V8 CPU/memory speed without reacting to framework code regressions.
 */
export function RunNeutralCpuBatch(): number {
    const payload = buildNeutralJsonPayload();
    let total = 0;
    for (let p = 0; p < CPU_REF_PASSES_PER_BATCH; p++) {
        total += runNeutralCpuPass(payload);
    }
    return total;
}

/**
 * Measures the host JS runner speed via median over neutral pure-JS trials.
 */
export function MeasureRunnerCpuMs(options: RunnerCalibrationOptions = {}): number {
    const warmup = Math.max(0, options.WarmupTrials ?? DEFAULT_CALIBRATION_WARMUP_TRIALS);
    const trials = Math.max(1, options.CpuTrials ?? DEFAULT_CALIBRATION_CPU_TRIALS);
    const minSampleMs = options.MinSampleMs ?? DEFAULT_MIN_SAMPLE_MS;
    const clock = options.Clock ?? (() => performance.now());
    const runBatch = options.RunCpuBatch ?? RunNeutralCpuBatch;

    for (let w = 0; w < warmup; w++) {
        runBatch();
    }

    const samples: number[] = [];
    for (let t = 0; t < trials; t++) {
        const start = clock();
        runBatch();
        const elapsed = Math.round((clock() - start) * TIMING_ROUND_SCALE) / TIMING_ROUND_SCALE;
        samples.push(Math.max(minSampleMs, elapsed));
    }
    return Number(ComputeMedian(samples).toFixed(2));
}

/**
 * Measures raw database roundtrip latency via `PingDb` outside MJ ORM/agent abstractions.
 */
export async function MeasureRunnerDbMs(options: RunnerCalibrationOptions): Promise<number | null> {
    if (!options.PingDb) {
        return null;
    }
    const warmup = Math.max(0, options.WarmupTrials ?? DEFAULT_CALIBRATION_DB_WARMUP_PINGS);
    const trials = Math.max(1, options.DbTrials ?? DEFAULT_CALIBRATION_DB_TRIALS);
    const pingsPerTrial = Math.max(1, options.DbPingsPerTrial ?? DEFAULT_CALIBRATION_DB_PINGS_PER_TRIAL);
    const minSampleMs = options.MinSampleMs ?? DEFAULT_MIN_SAMPLE_MS;
    const clock = options.Clock ?? (() => performance.now());

    for (let w = 0; w < warmup; w++) {
        await options.PingDb();
    }

    const samples: number[] = [];
    for (let t = 0; t < trials; t++) {
        const start = clock();
        for (let p = 0; p < pingsPerTrial; p++) {
            await options.PingDb();
        }
        const elapsed = Math.round((clock() - start) * TIMING_ROUND_SCALE) / TIMING_ROUND_SCALE;
        samples.push(Math.max(minSampleMs, elapsed));
    }
    return Number(ComputeMedian(samples).toFixed(2));
}

/**
 * Captures one paired CPU + DB runner calibration bracket outside benchmarked agent execution.
 */
export async function MeasureCalibrationBracket(
    label: string,
    options: RunnerCalibrationOptions = {},
): Promise<RunnerBracketSample> {
    const cpuMedianMs = MeasureRunnerCpuMs(options);
    const dbMedianMs = await MeasureRunnerDbMs(options);
    return {
        Label: label,
        CpuMedianMs: cpuMedianMs,
        DbMedianMs: dbMedianMs,
    };
}

function computeMean(values: readonly number[]): number {
    let sum = 0;
    for (const v of values) {
        sum += v;
    }
    return sum / values.length;
}

/**
 * Aggregates pre-run calibration brackets into a bounded runner speed scale factor relative to
 * the baseline file's measured reference anchors. Never hides regressions behind an uncapped divisor,
 * and never silently masks a missing DB ping as CPU speed without warning or failing.
 */
export function SummarizeCalibrationBrackets(
    brackets: readonly RunnerBracketSample[],
    profile: RunnerCalibrationProfile,
): RunnerCalibrationSummary {
    if (brackets.length === 0) {
        throw new Error('SummarizeCalibrationBrackets requires at least one bracket');
    }
    const minScale = profile.MinScaleFactor ?? DEFAULT_MIN_RUNNER_SCALE_FACTOR;
    const maxScale = Math.max(minScale, profile.MaxScaleFactor ?? DEFAULT_MAX_RUNNER_SCALE_FACTOR);
    const cpuMedianMs = Number(computeMean(brackets.map((b) => b.CpuMedianMs)).toFixed(2));
    const dbValues = brackets.map((b) => b.DbMedianMs).filter((v): v is number => v !== null);
    const dbMedianMs = dbValues.length > 0 ? Number(computeMean(dbValues).toFixed(2)) : null;

    const cpuRatio = Number((cpuMedianMs / Math.max(DEFAULT_MIN_SAMPLE_MS, profile.ReferenceCpuMs)).toFixed(4));
    let dbRatio: number | null = null;
    let dbFallbackUsed = false;
    let rawWeighted: number;

    if (dbMedianMs !== null) {
        dbRatio = Number((dbMedianMs / Math.max(DEFAULT_MIN_SAMPLE_MS, profile.ReferenceDbMs)).toFixed(4));
        rawWeighted = profile.CpuWeight * cpuRatio + profile.DbWeight * dbRatio;
    } else {
        if (profile.RequireDbCalibration) {
            throw new Error(
                'DB calibration pings are unavailable (ExecuteSQL missing or failed); refusing silent CPU-only fallback for agent overhead scaling.',
            );
        }
        dbFallbackUsed = true;
        console.warn(
            '[benchmark-timing] DB calibration pings unavailable (DbMedianMs=null); falling back to CPU-only runner scaling.',
        );
        rawWeighted = cpuRatio;
    }

    const roundedRaw = Math.round(rawWeighted * SCALE_FACTOR_ROUND_SCALE) / SCALE_FACTOR_ROUND_SCALE;
    const scaleFactor = Math.min(maxScale, Math.max(minScale, roundedRaw));

    return {
        CpuMedianMs: cpuMedianMs,
        DbMedianMs: dbMedianMs,
        CpuRatio: cpuRatio,
        DbRatio: dbRatio,
        DbFallbackUsed: dbFallbackUsed,
        RawWeightedScale: roundedRaw,
        ScaleFactor: scaleFactor,
        Brackets: [...brackets],
    };
}

/**
 * Verifies post-run reference CPU and DB samples did not drift upward from pre-run samples beyond
 * `MaxDriftRatio` — catching leaks, un-awaited saves, or pool/GC degradation triggered by measured runs.
 */
export function ValidatePostRunCalibrationDrift(
    pre: RunnerBracketSample,
    post: RunnerBracketSample,
    options: PostDriftCheckOptions = {},
): PostDriftCheckResult {
    const maxDriftRatio = options.MaxDriftRatio ?? DEFAULT_MAX_POST_DRIFT_RATIO;
    const minCpuDelta = options.MinCpuDeltaMs ?? DEFAULT_MIN_CPU_DRIFT_DELTA_MS;
    const minDbDelta = options.MinDbDeltaMs ?? DEFAULT_MIN_DB_DRIFT_DELTA_MS;
    const reasons: string[] = [];

    const cpuDelta = Number((post.CpuMedianMs - pre.CpuMedianMs).toFixed(2));
    const cpuDriftRatio = Number((post.CpuMedianMs / Math.max(DEFAULT_MIN_SAMPLE_MS, pre.CpuMedianMs)).toFixed(4));
    if (cpuDriftRatio > maxDriftRatio && cpuDelta > minCpuDelta) {
        reasons.push(
            `post-run CPU drifted ${cpuDriftRatio}x (${pre.CpuMedianMs}ms -> ${post.CpuMedianMs}ms, +${cpuDelta}ms > max ${maxDriftRatio}x)`,
        );
    }

    let dbDriftRatio: number | null = null;
    if (pre.DbMedianMs !== null && post.DbMedianMs !== null) {
        const dbDelta = Number((post.DbMedianMs - pre.DbMedianMs).toFixed(2));
        dbDriftRatio = Number((post.DbMedianMs / Math.max(DEFAULT_MIN_SAMPLE_MS, pre.DbMedianMs)).toFixed(4));
        if (dbDriftRatio > maxDriftRatio && dbDelta > minDbDelta) {
            reasons.push(
                `post-run DB drifted ${dbDriftRatio}x (${pre.DbMedianMs}ms -> ${post.DbMedianMs}ms, +${dbDelta}ms > max ${maxDriftRatio}x)`,
            );
        }
    } else if (pre.DbMedianMs !== null && post.DbMedianMs === null) {
        reasons.push('post-run DB ping failed/became unavailable after measured agent run');
    }

    return {
        Passed: reasons.length === 0,
        CpuDriftRatio: cpuDriftRatio,
        DbDriftRatio: dbDriftRatio,
        MaxDriftRatio: maxDriftRatio,
        Reasons: reasons,
    };
}

/**
 * Normalizes a raw aggregate timing measurement by the measured runner scale factor and judges
 * it against unchanged baseline thresholds.
 */
export function EvaluateCalibratedOverheadGate(input: CalibratedOverheadInput): CalibratedOverheadEvaluation {
    const minScale = input.MinScaleFactor ?? DEFAULT_MIN_RUNNER_SCALE_FACTOR;
    const maxScale = Math.max(minScale, input.MaxScaleFactor ?? DEFAULT_MAX_RUNNER_SCALE_FACTOR);
    const effectiveScale = Math.min(maxScale, Math.max(minScale, input.ScaleFactor));
    const calibratedMs = Number((input.RawMs / effectiveScale).toFixed(2));
    const baseMs = Math.max(1, input.BaselineMs);
    const calibratedFactor = Number((calibratedMs / baseMs).toFixed(2));
    const deltaPct = Number(
        Math.round((((calibratedMs - baseMs) / baseMs) * PERCENT_SCALE) * ONE_DECIMAL_SCALE) / ONE_DECIMAL_SCALE,
    );
    const warnPct = Number(
        Math.round(((input.WarnMultiplier - 1) * PERCENT_SCALE) * ONE_DECIMAL_SCALE) / ONE_DECIMAL_SCALE,
    );
    const minFailDeltaMs = input.MinFailDeltaMs ?? 0;
    const minWarnDeltaMs = input.MinWarnDeltaMs ?? 0;

    let status: CalibratedOverheadEvaluation['Status'] = 'PASS';
    if (deltaPct <= IMPROVED_DELTA_PERCENT_THRESHOLD) {
        status = 'IMPROVED';
    } else if (calibratedMs > baseMs * input.FailMultiplier && calibratedMs - baseMs > minFailDeltaMs) {
        status = 'FAIL';
    } else if (deltaPct > warnPct && calibratedMs - baseMs > minWarnDeltaMs) {
        status = input.StrictTiming ? 'FAIL' : 'WARN';
    }

    return {
        RawMs: Number(input.RawMs.toFixed(2)),
        ScaleFactor: effectiveScale,
        CalibratedMs: calibratedMs,
        BaselineMs: input.BaselineMs,
        CalibratedFactor: calibratedFactor,
        DeltaVsBaselinePercent: deltaPct,
        WarnMultiplier: input.WarnMultiplier,
        FailMultiplier: input.FailMultiplier,
        Status: status,
    };
}
