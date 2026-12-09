import fs from 'node:fs';
import path from 'node:path';
import type { OracleResult } from '@memberjunction/testing-engine-base';
import {
    ComputeCalibratedRatio,
    ComputeMedian,
    ComputePercentile,
    type MachineProfile,
} from './machine-profile';
import type {
    PerfGateThresholds,
    PerfStructuralAssertion,
} from './perf-harness';
import { Assert } from './test-runner';

/** Current schema version for multi-profile `baselines.json` documents. */
export const PERF_BASELINE_DOCUMENT_VERSION = 2;
/** Canonical `OracleResult.oracleType` identifier for persisted benchmark evaluations in `MJ: Test Runs.ResultDetails`. */
export const PERF_BENCHMARK_ORACLE_TYPE = 'perf-benchmark';
/** Discriminator stamped on `OracleResult.details` for structured benchmark payloads. */
export const PERF_BENCHMARK_DETAILS_KIND = 'mj-perf-benchmark-v1';

/** Default warning threshold (percent) for raw and calibrated timing regressions. */
const DEFAULT_WARN_PERCENT = 25;
/** Default raw failure multiplier when using v1-compatible gate fields. */
const DEFAULT_RAW_FAIL_MULTIPLIER = 2.0;
/** Default minimum absolute ms increase required before emitting a WARN. */
const DEFAULT_MIN_WARN_DELTA_MS = 10;
/** Default minimum absolute ms increase required before failing on a local machine. */
const DEFAULT_MIN_FAIL_DELTA_LOCAL_MS = 25;
/** Default minimum absolute ms increase required before failing on a shared CI runner. */
const DEFAULT_MIN_FAIL_DELTA_CI_MS = 50;
/** Default calibrated-ratio failure multiplier on dedicated local hardware (1.75x = +75%). */
const DEFAULT_CALIBRATED_FAIL_MULTIPLIER_LOCAL = 1.75;
/** Default calibrated-ratio failure multiplier on shared CI runners (2.0x = +100%). */
const DEFAULT_CALIBRATED_FAIL_MULTIPLIER_CI = 2.0;
/** Improvement threshold percent (-10% or better is classified as IMPROVED). */
const IMPROVED_DELTA_THRESHOLD_PERCENT = -10;
/** Multiplier to convert ratio delta to percentage points. */
const PERCENT_SCALE = 100;
/** Rounding precision scale (1 decimal place) for percentage deltas. */
const PERCENT_ROUND_SCALE = 10;
/** Rounding precision scale (2 decimal places) for milliseconds. */
const MS_ROUND_SCALE = 100;
/** Rounding precision scale (4 decimal places) for oracle scores (0.0000–1.0000). */
const SCORE_ROUND_SCALE = 10_000;
/** Percentile rank used when computing P90 latency across repeated benchmark iterations. */
const P90_PERCENTILE = 90;

/**
 * Layer 1 structural call-budget tolerances applied when comparing against a matched baseline.
 */
export interface PerfStructuralBudgetThresholds {
    /** Maximum allowed extra SQL statements above baseline before failing Layer 1 (default: 0). */
    MaxSqlStatementDelta: number;
    /** Maximum allowed extra RunView calls above baseline before failing Layer 1 (default: 0). */
    MaxRunViewCallDelta: number;
}

/**
 * Combined Layer 1 structural and Layer 2 calibrated latency gate thresholds for `baselines.json`.
 */
export interface PerfCalibratedGateThresholds extends PerfGateThresholds {
    MaxCalibratedRegressionPercentWarn: number;
    MaxCalibratedRegressionMultiplierFailLocal: number;
    MaxCalibratedRegressionMultiplierFailCI: number;
    StructuralBudgets: PerfStructuralBudgetThresholds;
}

/**
 * Default gate thresholds applied when creating a new multi-profile `baselines.json`
 * or filling missing fields on load.
 */
export const DEFAULT_PERF_CALIBRATED_GATES: PerfCalibratedGateThresholds = {
    MaxTimingRegressionPercentWarn: DEFAULT_WARN_PERCENT,
    MaxTimingRegressionMultiplierFail: DEFAULT_RAW_FAIL_MULTIPLIER,
    MinAbsoluteTimingDeltaMsWarn: DEFAULT_MIN_WARN_DELTA_MS,
    MinAbsoluteTimingDeltaMsFailLocal: DEFAULT_MIN_FAIL_DELTA_LOCAL_MS,
    MinAbsoluteTimingDeltaMsFailCI: DEFAULT_MIN_FAIL_DELTA_CI_MS,
    MaxCalibratedRegressionPercentWarn: DEFAULT_WARN_PERCENT,
    MaxCalibratedRegressionMultiplierFailLocal: DEFAULT_CALIBRATED_FAIL_MULTIPLIER_LOCAL,
    MaxCalibratedRegressionMultiplierFailCI: DEFAULT_CALIBRATED_FAIL_MULTIPLIER_CI,
    StructuralBudgets: {
        MaxSqlStatementDelta: 0,
        MaxRunViewCallDelta: 0,
    },
};

/**
 * Persisted baseline statistics for a single metric under one `MachineProfileKey`.
 */
export interface PerfBaselineMetricEntry {
    MedianMs: number;
    CalibratedRatio: number;
    P90Ms?: number;
    SpreadRatio?: number;
    SqlStatements?: number;
    RunViewCalls?: number;
    SourceCommits: string[];
    UpdatedAt: string;
}

/**
 * All persisted baseline metrics for a single machine-class profile (`MachineProfileKey`).
 */
export interface PerfMachineBaselineProfile {
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    UpdatedAt: string;
    Metrics: Record<string, PerfBaselineMetricEntry>;
}

/**
 * Version 2 multi-profile baseline document (`baselines.json`) keyed by `MachineProfileKey`.
 */
export interface PerfMultiProfileBaselineDocument {
    Version: 2;
    Profiles: Record<string, PerfMachineBaselineProfile>;
    Gates: PerfCalibratedGateThresholds;
}

/**
 * Measured benchmark metric input combining Layer 1 structural counts and Layer 2 latency stats.
 */
export interface PerfBenchmarkMetricInput {
    Name: string;
    Unit?: string;
    MedianMs: number;
    P90Ms?: number;
    SpreadRatio?: number;
    /** Optional pre-computed calibrated ratio; auto-computed from `MedianMs / CpuCalibrationMs` when omitted. */
    CalibratedRatio?: number;
    SqlStatements?: number;
    RunViewCalls?: number;
    /** Explicit Layer 1 hard ceiling enforced even when no baseline exists yet. */
    MaxSqlStatements?: number;
    /** Explicit Layer 1 hard ceiling enforced even when no baseline exists yet. */
    MaxRunViewCalls?: number;
    IsAggregate?: boolean;
    WarnMultiplier?: number;
    FailMultiplier?: number;
}

/**
 * Comparison result for a single metric across Layer 1 (structural) and Layer 2 (calibrated latency).
 */
export interface PerfBaselineComparisonRow {
    Metric: string;
    Unit: string;
    BaselineMedianMs?: number;
    CurrentMedianMs: number;
    RawDeltaPercent?: number;
    BaselineCalibratedRatio?: number;
    CurrentCalibratedRatio: number;
    CalibratedDeltaPercent?: number;
    BaselineP90Ms?: number;
    CurrentP90Ms?: number;
    CurrentSpreadRatio?: number;
    BaselineSqlStatements?: number;
    CurrentSqlStatements?: number;
    BaselineRunViewCalls?: number;
    CurrentRunViewCalls?: number;
    StructuralStatus: 'PASS' | 'FAIL' | 'N/A';
    LatencyStatus: 'IMPROVED' | 'PASS' | 'WARN' | 'FAIL' | 'NO_BASELINE';
    Status: 'IMPROVED' | 'PASS' | 'WARN' | 'FAIL' | 'NO_BASELINE';
    FailureReasons: string[];
}

/**
 * Full comparison summary returned by {@link PerfBaselineStore.Compare}.
 */
export interface PerfBaselineComparisonResult {
    Passed: boolean;
    BaselineStatus: 'MATCHED' | 'NO_BASELINE_FOR_PROFILE';
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    Timestamp: string;
    Commit?: string;
    Rows: PerfBaselineComparisonRow[];
    StructuralFailures: PerfStructuralAssertion[];
    LatencyFailures: PerfBaselineComparisonRow[];
    WarnRows: PerfBaselineComparisonRow[];
    SummaryMarkdown: string;
    SummaryTable: string;
}

/**
 * Structured `OracleResult.details` payload persisted into `MJ: Test Runs.ResultDetails`.
 */
export interface PerfBenchmarkOracleDetails {
    Kind: typeof PERF_BENCHMARK_DETAILS_KIND;
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    BaselineStatus: PerfBaselineComparisonResult['BaselineStatus'];
    Passed: boolean;
    Timestamp: string;
    Commit?: string;
    Metrics: PerfBaselineComparisonRow[];
    StructuralFailures: PerfStructuralAssertion[];
}

/**
 * `OracleResult`-compatible payload for storing benchmark runs inside `MJ: Test Runs`.
 */
export interface PerfBenchmarkOracleResult extends OracleResult {
    // case-violation-ok-legacy-back-compat: narrows OracleResult.details from @memberjunction/testing-engine-base
    details: PerfBenchmarkOracleDetails;
}

/**
 * Single append-only record written to `history.jsonl`.
 */
export interface PerfHistoryEntry {
    Timestamp: string;
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    Commit?: string;
    SuiteName?: string;
    TestName?: string;
    Passed: boolean;
    BaselineStatus: PerfBaselineComparisonResult['BaselineStatus'];
    Rows: PerfBaselineComparisonRow[];
    StructuralFailures: PerfStructuralAssertion[];
    Metadata?: Record<string, string | number | boolean>;
}

/**
 * Options for {@link PerfBaselineStore.Load}.
 */
export interface LoadBaselineStoreOptions {
    /** When `true`, returns an empty v2 document if the file does not exist yet. */
    CreateIfMissing?: boolean;
}

/**
 * Options for {@link PerfBaselineStore.Compare}.
 */
export interface CompareBaselineOptions {
    Commit?: string;
    StrictTiming?: boolean;
    Env?: NodeJS.ProcessEnv;
    StructuralAssertions?: ReadonlyArray<PerfStructuralAssertion>;
}

/**
 * Options for {@link PerfBaselineStore.UpdateProfile}.
 */
export interface UpdateMachineProfileOptions {
    Commit?: string;
    UpdatedAt?: string;
}

/**
 * Optional metadata attached to an appended `history.jsonl` entry.
 */
export interface PerfHistoryMetadata {
    SuiteName?: string;
    TestName?: string;
    /** Optional overall pass override (e.g., `false` when test execution or skip-gate failed). */
    Passed?: boolean;
    Extra?: Record<string, string | number | boolean>;
}

/**
 * Options for {@link PerfBaselineStore.ReadHistory}.
 */
export interface ReadHistoryOptions {
    MachineProfileKey?: string;
    Limit?: number;
}

/**
 * Groups repeated benchmark metric samples by `Name` (e.g. `RepeatCount > 1` iterations)
 * and computes statistical `MedianMs`, `P90Ms`, `SpreadRatio` (`P90Ms / MedianMs`),
 * median `CalibratedRatio` (when all iterations supply one), and fail-closed `Math.max`
 * structural counts (`SqlStatements`, `RunViewCalls`) with strictest ceilings (`Math.min`).
 *
 * Single-occurrence metrics are preserved unchanged so this helper is idempotent.
 */
export function AggregateBenchmarkMetrics(
    metrics: ReadonlyArray<PerfBenchmarkMetricInput>
): PerfBenchmarkMetricInput[] {
    const grouped = new Map<string, PerfBenchmarkMetricInput[]>();
    for (const metric of metrics) {
        const list = grouped.get(metric.Name);
        if (list) {
            list.push(metric);
        } else {
            grouped.set(metric.Name, [metric]);
        }
    }

    const aggregated: PerfBenchmarkMetricInput[] = [];
    for (const items of grouped.values()) {
        if (items.length === 1) {
            aggregated.push(items[0]);
        } else {
            aggregated.push(aggregateMetricGroup(items));
        }
    }
    return aggregated;
}

/**
 * Unified multi-machine performance baseline store, comparator, `history.jsonl` logger,
 * and `MJ: Test Runs.ResultDetails` bridge.
 *
 * Baselines are keyed strictly by `MachineProfileKey` so a local developer machine is
 * never compared against a shared CI runner (or vice versa).
 */
export class PerfBaselineStore {
    /**
     * Creates an empty v2 {@link PerfMultiProfileBaselineDocument} with default gates.
     */
    public static CreateEmptyDocument(
        gates?: Partial<PerfCalibratedGateThresholds>
    ): PerfMultiProfileBaselineDocument {
        return {
            Version: PERF_BASELINE_DOCUMENT_VERSION,
            Profiles: {},
            Gates: mergeGates(gates),
        };
    }

    /**
     * Loads a multi-profile `baselines.json` file from disk.
     */
    public static Load(
        filePath: string,
        options?: LoadBaselineStoreOptions
    ): PerfMultiProfileBaselineDocument {
        if (!fs.existsSync(filePath)) {
            if (options?.CreateIfMissing) {
                return PerfBaselineStore.CreateEmptyDocument();
            }
            throw new Error(`Performance baseline store file not found at ${filePath}`);
        }

        let raw: string;
        try {
            raw = fs.readFileSync(filePath, 'utf8');
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`Failed to read performance baseline store at ${filePath}: ${msg}`);
        }

        if (raw.trim().length === 0) {
            if (options?.CreateIfMissing) {
                return PerfBaselineStore.CreateEmptyDocument();
            }
            throw new Error(`Performance baseline store file at ${filePath} is empty`);
        }

        return parseBaselineStoreJson(raw, filePath);
    }

    /**
     * Persists a {@link PerfMultiProfileBaselineDocument} atomically to `filePath` via a
     * temporary sibling file and `renameSync`, creating parent directories as needed.
     */
    public static Save(filePath: string, doc: PerfMultiProfileBaselineDocument): void {
        const dir = path.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
        try {
            fs.writeFileSync(tmpPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
            fs.renameSync(tmpPath, filePath);
        } catch (err) {
            try {
                if (fs.existsSync(tmpPath)) {
                    fs.unlinkSync(tmpPath);
                }
            } catch {
                // Best-effort cleanup of temp file.
            }
            throw err;
        }
    }

    /**
     * Compares current measured metrics against the matching `machineProfile.MachineProfileKey`
     * entry in `doc`, evaluating both Layer 1 structural call budgets and Layer 2 calibrated
     * latency deltas. Never compares across mismatched machine profiles.
     */
    public static Compare(
        metrics: ReadonlyArray<PerfBenchmarkMetricInput>,
        doc: PerfMultiProfileBaselineDocument,
        machineProfile: MachineProfile,
        options?: CompareBaselineOptions
    ): PerfBaselineComparisonResult {
        const env = options?.Env ?? process.env;
        const strictTiming = options?.StrictTiming ?? env.MJ_PERF_STRICT_TIMING === '1';
        const gates = mergeGates(doc.Gates);
        const matchedProfile = doc.Profiles[machineProfile.MachineProfileKey];
        const baselineStatus: PerfBaselineComparisonResult['BaselineStatus'] = matchedProfile
            ? 'MATCHED'
            : 'NO_BASELINE_FOR_PROFILE';

        const aggregatedMetrics = AggregateBenchmarkMetrics(metrics);
        const structuralFailures: PerfStructuralAssertion[] = collectExplicitStructuralFailures(
            options?.StructuralAssertions
        );
        const rows = aggregatedMetrics.map((metric) =>
            evaluateMetricRow(metric, matchedProfile?.Metrics[metric.Name], machineProfile, gates, strictTiming, structuralFailures)
        );

        const latencyFailures = rows.filter((r) => r.LatencyStatus === 'FAIL');
        const warnRows = rows.filter((r) => r.LatencyStatus === 'WARN');
        const passed = structuralFailures.length === 0 && latencyFailures.length === 0;
        const timestamp = new Date().toISOString();

        const partial = {
            Passed: passed,
            BaselineStatus: baselineStatus,
            MachineProfileKey: machineProfile.MachineProfileKey,
            MachineProfile: machineProfile,
            Timestamp: timestamp,
            Commit: options?.Commit,
            Rows: rows,
            StructuralFailures: structuralFailures,
            LatencyFailures: latencyFailures,
            WarnRows: warnRows,
        };

        return {
            ...partial,
            SummaryMarkdown: formatComparisonMarkdown(partial),
            SummaryTable: formatComparisonTable(partial),
        };
    }

    /**
     * Immutably updates ONLY the baseline profile matching `machineProfile.MachineProfileKey`,
     * leaving all other machine-class profiles untouched.
     */
    public static UpdateProfile(
        doc: PerfMultiProfileBaselineDocument,
        machineProfile: MachineProfile,
        metrics: ReadonlyArray<PerfBenchmarkMetricInput>,
        options?: UpdateMachineProfileOptions
    ): PerfMultiProfileBaselineDocument {
        const now = options?.UpdatedAt ?? new Date().toISOString();
        const existingProfile = doc.Profiles[machineProfile.MachineProfileKey];
        const nextMetrics: Record<string, PerfBaselineMetricEntry> = {
            ...(existingProfile?.Metrics ?? {}),
        };

        const aggregatedMetrics = AggregateBenchmarkMetrics(metrics);
        for (const metric of aggregatedMetrics) {
            assertValidMetricForPersistence(metric, machineProfile);
            const prior = existingProfile?.Metrics[metric.Name];
            const commits = appendSourceCommit(prior?.SourceCommits ?? [], options?.Commit);
            const calibratedRatio = resolveCalibratedRatio(metric, machineProfile);

            nextMetrics[metric.Name] = {
                MedianMs: roundMs(metric.MedianMs),
                CalibratedRatio: calibratedRatio,
                ...(metric.P90Ms !== undefined ? { P90Ms: roundMs(metric.P90Ms) } : {}),
                ...(metric.SpreadRatio !== undefined ? { SpreadRatio: roundMs(metric.SpreadRatio) } : {}),
                ...(metric.SqlStatements !== undefined ? { SqlStatements: metric.SqlStatements } : {}),
                ...(metric.RunViewCalls !== undefined ? { RunViewCalls: metric.RunViewCalls } : {}),
                SourceCommits: commits,
                UpdatedAt: now,
            };
        }

        const clonedProfiles: Record<string, PerfMachineBaselineProfile> = {};
        for (const [key, profile] of Object.entries(doc.Profiles)) {
            clonedProfiles[key] = { ...profile, Metrics: { ...profile.Metrics } };
        }
        clonedProfiles[machineProfile.MachineProfileKey] = {
            MachineProfileKey: machineProfile.MachineProfileKey,
            MachineProfile: { ...machineProfile },
            UpdatedAt: now,
            Metrics: nextMetrics,
        };

        return {
            Version: PERF_BASELINE_DOCUMENT_VERSION,
            Profiles: clonedProfiles,
            Gates: mergeGates(doc.Gates),
        };
    }

    /**
     * Appends one JSONL entry to `historyPath` for longitudinal trend tracking.
     */
    public static AppendHistory(
        historyPath: string,
        comparison: PerfBaselineComparisonResult,
        metadata?: PerfHistoryMetadata
    ): PerfHistoryEntry {
        fs.mkdirSync(path.dirname(historyPath), { recursive: true });
        const entry: PerfHistoryEntry = {
            Timestamp: comparison.Timestamp,
            MachineProfileKey: comparison.MachineProfileKey,
            MachineProfile: comparison.MachineProfile,
            ...(comparison.Commit ? { Commit: comparison.Commit } : {}),
            ...(metadata?.SuiteName ? { SuiteName: metadata.SuiteName } : {}),
            ...(metadata?.TestName ? { TestName: metadata.TestName } : {}),
            Passed: metadata?.Passed ?? comparison.Passed,
            BaselineStatus: comparison.BaselineStatus,
            Rows: comparison.Rows,
            StructuralFailures: comparison.StructuralFailures,
            ...(metadata?.Extra ? { Metadata: metadata.Extra } : {}),
        };
        fs.appendFileSync(historyPath, JSON.stringify(entry) + '\n', 'utf8');
        return entry;
    }

    /**
     * Reads append-only `history.jsonl` entries, optionally filtering by `MachineProfileKey`
     * and returning the trailing `Limit` entries.
     */
    public static ReadHistory(
        historyPath: string,
        options?: ReadHistoryOptions
    ): PerfHistoryEntry[] {
        if (!fs.existsSync(historyPath)) {
            return [];
        }
        const raw = fs.readFileSync(historyPath, 'utf8');
        const entries: PerfHistoryEntry[] = [];
        const lines = raw.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed) {
                continue;
            }
            try {
                const parsed = JSON.parse(trimmed) as PerfHistoryEntry;
                if (!parsed || typeof parsed !== 'object') {
                    continue;
                }
                if (options?.MachineProfileKey && parsed.MachineProfileKey !== options.MachineProfileKey) {
                    continue;
                }
                entries.push(parsed);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                console.warn(`PerfBaselineStore.ReadHistory: skipping corrupt JSONL line ${i + 1} in ${historyPath}: ${msg}`);
            }
        }
        if (typeof options?.Limit === 'number' && Number.isFinite(options.Limit) && options.Limit >= 0) {
            if (options.Limit === 0) {
                return [];
            }
            if (entries.length > options.Limit) {
                return entries.slice(entries.length - options.Limit);
            }
        }
        return entries;
    }

    /**
     * Converts a {@link PerfBaselineComparisonResult} into an `OracleResult`-compatible object
     * suitable for direct storage in `MJ: Test Runs.ResultDetails`.
     */
    public static ToTestRunOracleResult(
        comparison: PerfBaselineComparisonResult,
        options?: { OracleType?: string }
    ): PerfBenchmarkOracleResult {
        const totalUnits = comparison.Rows.length + comparison.StructuralFailures.length;
        const failedUnits =
            comparison.Rows.filter((r) => r.Status === 'FAIL').length + comparison.StructuralFailures.length;
        const rawScore = totalUnits === 0 ? (comparison.Passed ? 1 : 0) : Math.max(0, (totalUnits - failedUnits) / totalUnits);
        const score = Math.round(rawScore * SCORE_ROUND_SCALE) / SCORE_ROUND_SCALE;

        const statusLabel = comparison.Passed ? 'PASSED' : 'FAILED';
        const message =
            `[${statusLabel}] profile=${comparison.MachineProfileKey} ` +
            `baseline=${comparison.BaselineStatus} metrics=${comparison.Rows.length} ` +
            `structuralFailures=${comparison.StructuralFailures.length} ` +
            `latencyFailures=${comparison.LatencyFailures.length}`;

        return {
            oracleType: options?.OracleType ?? PERF_BENCHMARK_ORACLE_TYPE,
            passed: comparison.Passed,
            score,
            message,
            details: {
                Kind: PERF_BENCHMARK_DETAILS_KIND,
                MachineProfileKey: comparison.MachineProfileKey,
                MachineProfile: comparison.MachineProfile,
                BaselineStatus: comparison.BaselineStatus,
                Passed: comparison.Passed,
                Timestamp: comparison.Timestamp,
                ...(comparison.Commit ? { Commit: comparison.Commit } : {}),
                Metrics: comparison.Rows,
                StructuralFailures: comparison.StructuralFailures,
            },
        };
    }

    /**
     * Extracts {@link PerfBenchmarkMetricInput} samples from `OracleResult[]` stored on a
     * `TestRunResult`. Prefers explicit `PerfMetrics` or `mj-perf-benchmark-v1` payloads when
     * present, falling back to per-check `DurationMs` or the test's total duration.
     */
    public static ExtractMetricsFromOracleResults(
        oracleResults: ReadonlyArray<OracleResult>,
        fallbackTestName?: string,
        fallbackDurationMs?: number
    ): PerfBenchmarkMetricInput[] {
        const explicit: PerfBenchmarkMetricInput[] = [];
        const durationFallbacks: PerfBenchmarkMetricInput[] = [];

        for (const oracle of oracleResults) {
            const details = oracle.details as Record<string, unknown> | undefined;
            if (!details || typeof details !== 'object') {
                continue;
            }
            if (details.Skipped === true) {
                continue;
            }
            if (Array.isArray(details.PerfMetrics)) {
                for (const item of details.PerfMetrics) {
                    const parsed = parseMetricInputCandidate(item);
                    if (parsed) {
                        explicit.push(parsed);
                    }
                }
                continue;
            }
            if (details.Kind === PERF_BENCHMARK_DETAILS_KIND && Array.isArray(details.Metrics)) {
                for (const row of details.Metrics as PerfBaselineComparisonRow[]) {
                    explicit.push({
                        Name: row.Metric,
                        Unit: row.Unit,
                        MedianMs: row.CurrentMedianMs,
                        P90Ms: row.CurrentP90Ms,
                        SpreadRatio: row.CurrentSpreadRatio,
                        CalibratedRatio: row.CurrentCalibratedRatio,
                        SqlStatements: row.CurrentSqlStatements,
                        RunViewCalls: row.CurrentRunViewCalls,
                    });
                }
                continue;
            }
            if (typeof details.DurationMs === 'number' && Number.isFinite(details.DurationMs)) {
                const metricName = fallbackTestName ? `${fallbackTestName} :: ${oracle.oracleType}` : oracle.oracleType;
                durationFallbacks.push({
                    Name: metricName,
                    Unit: 'ms',
                    MedianMs: details.DurationMs,
                });
            }
        }

        if (explicit.length > 0) {
            return explicit;
        }
        if (durationFallbacks.length > 0) {
            return durationFallbacks;
        }
        if (fallbackTestName && fallbackDurationMs !== undefined) {
            return [{ Name: fallbackTestName, Unit: 'ms', MedianMs: fallbackDurationMs }];
        }
        return [];
    }

    /**
     * Throws a formatted assertion error if either Layer 1 structural checks or Layer 2
     * calibrated latency checks failed.
     */
    public static AssertComparisonPassed(comparison: PerfBaselineComparisonResult): void {
        if (comparison.StructuralFailures.length > 0) {
            const summary = comparison.StructuralFailures.map((f) => `${f.Name}: ${f.Message}`).join('; ');
            Assert(false, `Layer 1 structural budget regression (${comparison.StructuralFailures.length}): ${summary}`);
        }
        if (comparison.LatencyFailures.length > 0) {
            const summary = comparison.LatencyFailures.map(
                (r) =>
                    `${r.Metric} (current=${r.CurrentMedianMs}${r.Unit}, ratio=${r.CurrentCalibratedRatio}, ` +
                    `baselineRatio=${r.BaselineCalibratedRatio ?? 'n/a'}, delta=${r.CalibratedDeltaPercent ?? 0}%)`
            ).join('; ');
            Assert(
                false,
                `Layer 2 calibrated latency regression on profile '${comparison.MachineProfileKey}' ` +
                    `(${comparison.LatencyFailures.length}): ${summary}`
            );
        }
    }
}

function mergeGates(partial?: Partial<PerfCalibratedGateThresholds>): PerfCalibratedGateThresholds {
    return {
        ...DEFAULT_PERF_CALIBRATED_GATES,
        ...(partial ?? {}),
        StructuralBudgets: {
            ...DEFAULT_PERF_CALIBRATED_GATES.StructuralBudgets,
            ...(partial?.StructuralBudgets ?? {}),
        },
    };
}

function parseBaselineStoreJson(raw: string, filePath: string): PerfMultiProfileBaselineDocument {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to parse performance baseline store JSON at ${filePath}: ${msg}`);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid performance baseline store at ${filePath}: expected JSON object`);
    }
    const candidate = parsed as Partial<PerfMultiProfileBaselineDocument>;
    if (
        candidate.Version !== PERF_BASELINE_DOCUMENT_VERSION ||
        !candidate.Profiles ||
        typeof candidate.Profiles !== 'object' ||
        Array.isArray(candidate.Profiles)
    ) {
        throw new Error(
            `Unsupported baseline store format at ${filePath} (expected Version: ${PERF_BASELINE_DOCUMENT_VERSION} with Profiles map). ` +
                `For legacy v1 perf-baseline.json files, use PerfBenchmarkHarness.LoadBaselineDocument().`
        );
    }

    validateProfilesMap(candidate.Profiles as Record<string, unknown>, filePath);

    return {
        Version: PERF_BASELINE_DOCUMENT_VERSION,
        Profiles: candidate.Profiles,
        Gates: mergeGates(candidate.Gates),
    };
}

function validateProfilesMap(profiles: Record<string, unknown>, filePath: string): void {
    for (const [profileKey, rawProfile] of Object.entries(profiles)) {
        if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
            throw new Error(`Corrupt baseline profile '${profileKey}' in ${filePath}: expected object`);
        }
        const profile = rawProfile as Record<string, unknown>;
        if (!profile.Metrics || typeof profile.Metrics !== 'object' || Array.isArray(profile.Metrics)) {
            throw new Error(`Corrupt baseline profile '${profileKey}' in ${filePath}: Metrics must be an object`);
        }
        for (const [metricName, rawMetric] of Object.entries(profile.Metrics as Record<string, unknown>)) {
            validateBaselineMetricEntry(rawMetric, profileKey, metricName, filePath);
        }
    }
}

function validateBaselineMetricEntry(
    rawMetric: unknown,
    profileKey: string,
    metricName: string,
    filePath: string
): void {
    if (!rawMetric || typeof rawMetric !== 'object' || Array.isArray(rawMetric)) {
        throw new Error(`Corrupt metric '${metricName}' in profile '${profileKey}' (${filePath}): expected object`);
    }
    const entry = rawMetric as Record<string, unknown>;
    if (!isFiniteNonNegative(entry.MedianMs) || !isFiniteNonNegative(entry.CalibratedRatio)) {
        throw new Error(
            `Corrupt metric '${metricName}' in profile '${profileKey}' (${filePath}): MedianMs and CalibratedRatio must be finite non-negative numbers`
        );
    }
    const optionalNumericFields = ['P90Ms', 'SpreadRatio', 'SqlStatements', 'RunViewCalls'] as const;
    for (const field of optionalNumericFields) {
        if (entry[field] !== undefined && !isFiniteNonNegative(entry[field])) {
            throw new Error(
                `Corrupt metric '${metricName}' in profile '${profileKey}' (${filePath}): ${field} must be a finite non-negative number`
            );
        }
    }
}

function collectExplicitStructuralFailures(
    assertions?: ReadonlyArray<PerfStructuralAssertion>
): PerfStructuralAssertion[] {
    if (!assertions) {
        return [];
    }
    return assertions.filter((a) => !a.Passed);
}

function evaluateMetricRow(
    metric: PerfBenchmarkMetricInput,
    baseline: PerfBaselineMetricEntry | undefined,
    machineProfile: MachineProfile,
    gates: PerfCalibratedGateThresholds,
    strictTiming: boolean,
    structuralFailures: PerfStructuralAssertion[]
): PerfBaselineComparisonRow {
    const unit = metric.Unit ?? 'ms';
    const failureReasons: string[] = [];
    const structuralStatus = evaluateStructuralBudgets(metric, baseline, gates, failureReasons, structuralFailures);

    const invalidTiming = validateTimingInputs(metric, machineProfile);
    if (invalidTiming) {
        failureReasons.push(invalidTiming);
        return {
            Metric: metric.Name,
            Unit: unit,
            ...(baseline ? { BaselineMedianMs: baseline.MedianMs } : {}),
            CurrentMedianMs: Number.isFinite(metric.MedianMs) ? roundMs(metric.MedianMs) : NaN,
            ...(baseline ? { BaselineCalibratedRatio: baseline.CalibratedRatio } : {}),
            CurrentCalibratedRatio: NaN,
            ...(baseline?.SqlStatements !== undefined ? { BaselineSqlStatements: baseline.SqlStatements } : {}),
            ...(metric.SqlStatements !== undefined ? { CurrentSqlStatements: metric.SqlStatements } : {}),
            ...(baseline?.RunViewCalls !== undefined ? { BaselineRunViewCalls: baseline.RunViewCalls } : {}),
            ...(metric.RunViewCalls !== undefined ? { CurrentRunViewCalls: metric.RunViewCalls } : {}),
            StructuralStatus: structuralStatus,
            LatencyStatus: 'FAIL',
            Status: 'FAIL',
            FailureReasons: failureReasons,
        };
    }

    const currentMedianMs = roundMs(metric.MedianMs);
    const currentRatio = resolveCalibratedRatio(metric, machineProfile);
    const latencyEval = evaluateCalibratedLatency(metric, baseline, currentMedianMs, currentRatio, machineProfile.IsCI, gates, strictTiming, failureReasons);
    const status = combineRowStatus(structuralStatus, latencyEval.Status);

    return {
        Metric: metric.Name,
        Unit: unit,
        ...(baseline ? { BaselineMedianMs: baseline.MedianMs } : {}),
        CurrentMedianMs: currentMedianMs,
        ...(latencyEval.RawDeltaPercent !== undefined ? { RawDeltaPercent: latencyEval.RawDeltaPercent } : {}),
        ...(baseline ? { BaselineCalibratedRatio: baseline.CalibratedRatio } : {}),
        CurrentCalibratedRatio: currentRatio,
        ...(latencyEval.CalibratedDeltaPercent !== undefined
            ? { CalibratedDeltaPercent: latencyEval.CalibratedDeltaPercent }
            : {}),
        ...(baseline?.P90Ms !== undefined ? { BaselineP90Ms: baseline.P90Ms } : {}),
        ...(isFiniteNonNegative(metric.P90Ms) ? { CurrentP90Ms: roundMs(metric.P90Ms) } : {}),
        ...(isFiniteNonNegative(metric.SpreadRatio) ? { CurrentSpreadRatio: roundMs(metric.SpreadRatio) } : {}),
        ...(baseline?.SqlStatements !== undefined ? { BaselineSqlStatements: baseline.SqlStatements } : {}),
        ...(metric.SqlStatements !== undefined ? { CurrentSqlStatements: metric.SqlStatements } : {}),
        ...(baseline?.RunViewCalls !== undefined ? { BaselineRunViewCalls: baseline.RunViewCalls } : {}),
        ...(metric.RunViewCalls !== undefined ? { CurrentRunViewCalls: metric.RunViewCalls } : {}),
        StructuralStatus: structuralStatus,
        LatencyStatus: latencyEval.Status,
        Status: status,
        FailureReasons: failureReasons,
    };
}

function evaluateStructuralBudgets(
    metric: PerfBenchmarkMetricInput,
    baseline: PerfBaselineMetricEntry | undefined,
    gates: PerfCalibratedGateThresholds,
    failureReasons: string[],
    structuralFailures: PerfStructuralAssertion[]
): 'PASS' | 'FAIL' | 'N/A' {
    let checkedAny = false;
    let failed = false;

    if (metric.SqlStatements !== undefined) {
        checkedAny = true;
        if (!isFiniteNonNegative(metric.SqlStatements)) {
            failed = true;
            const msg = `Invalid SqlStatements measurement (${String(metric.SqlStatements)}): must be finite and >= 0`;
            failureReasons.push(msg);
            structuralFailures.push({ Name: `${metric.Name} [SQL invalid]`, Passed: false, Message: msg });
        } else {
            if (metric.MaxSqlStatements !== undefined && metric.SqlStatements > metric.MaxSqlStatements) {
                failed = true;
                const msg = `SQL statements (${metric.SqlStatements}) exceeded ceiling (${metric.MaxSqlStatements})`;
                failureReasons.push(msg);
                structuralFailures.push({ Name: `${metric.Name} [SQL ceiling]`, Passed: false, Message: msg });
            }
            if (baseline?.SqlStatements !== undefined) {
                const allowedSql = baseline.SqlStatements + gates.StructuralBudgets.MaxSqlStatementDelta;
                if (metric.SqlStatements > allowedSql) {
                    failed = true;
                    const msg = `SQL statements regressed from ${baseline.SqlStatements} to ${metric.SqlStatements} (allowed <= ${allowedSql})`;
                    failureReasons.push(msg);
                    structuralFailures.push({ Name: `${metric.Name} [SQL budget]`, Passed: false, Message: msg });
                }
            }
        }
    }

    if (metric.RunViewCalls !== undefined) {
        checkedAny = true;
        if (!isFiniteNonNegative(metric.RunViewCalls)) {
            failed = true;
            const msg = `Invalid RunViewCalls measurement (${String(metric.RunViewCalls)}): must be finite and >= 0`;
            failureReasons.push(msg);
            structuralFailures.push({ Name: `${metric.Name} [RunView invalid]`, Passed: false, Message: msg });
        } else {
            if (metric.MaxRunViewCalls !== undefined && metric.RunViewCalls > metric.MaxRunViewCalls) {
                failed = true;
                const msg = `RunView calls (${metric.RunViewCalls}) exceeded ceiling (${metric.MaxRunViewCalls})`;
                failureReasons.push(msg);
                structuralFailures.push({ Name: `${metric.Name} [RunView ceiling]`, Passed: false, Message: msg });
            }
            if (baseline?.RunViewCalls !== undefined) {
                const allowedRv = baseline.RunViewCalls + gates.StructuralBudgets.MaxRunViewCallDelta;
                if (metric.RunViewCalls > allowedRv) {
                    failed = true;
                    const msg = `RunView calls regressed from ${baseline.RunViewCalls} to ${metric.RunViewCalls} (allowed <= ${allowedRv})`;
                    failureReasons.push(msg);
                    structuralFailures.push({ Name: `${metric.Name} [RunView budget]`, Passed: false, Message: msg });
                }
            }
        }
    }

    if (!checkedAny) {
        return 'N/A';
    }
    return failed ? 'FAIL' : 'PASS';
}

function evaluateCalibratedLatency(
    metric: PerfBenchmarkMetricInput,
    baseline: PerfBaselineMetricEntry | undefined,
    currentMedianMs: number,
    currentRatio: number,
    isCI: boolean,
    gates: PerfCalibratedGateThresholds,
    strictTiming: boolean,
    failureReasons: string[]
): {
    Status: PerfBaselineComparisonRow['LatencyStatus'];
    RawDeltaPercent?: number;
    CalibratedDeltaPercent?: number;
} {
    if (!baseline) {
        return { Status: 'NO_BASELINE' };
    }
    if (!isFiniteNonNegative(baseline.MedianMs) || !isFiniteNonNegative(baseline.CalibratedRatio)) {
        failureReasons.push('Corrupt non-finite or negative baseline latency values');
        return { Status: 'FAIL' };
    }

    const minFailDeltaMs = isCI ? gates.MinAbsoluteTimingDeltaMsFailCI : gates.MinAbsoluteTimingDeltaMsFailLocal;
    if (baseline.MedianMs === 0 || baseline.CalibratedRatio === 0) {
        return evaluateZeroBaselineLatency(baseline.MedianMs, currentMedianMs, minFailDeltaMs, gates.MinAbsoluteTimingDeltaMsWarn, strictTiming, failureReasons);
    }

    const rawDeltaPct = computeDeltaPercent(baseline.MedianMs, currentMedianMs);
    const calibratedDeltaPct = computeDeltaPercent(baseline.CalibratedRatio, currentRatio);
    const absDeltaMs = currentMedianMs - baseline.MedianMs;

    const failMult =
        metric.FailMultiplier ??
        (isCI ? gates.MaxCalibratedRegressionMultiplierFailCI : gates.MaxCalibratedRegressionMultiplierFailLocal);
    const warnPct =
        metric.WarnMultiplier !== undefined
            ? roundPercent((metric.WarnMultiplier - 1) * PERCENT_SCALE)
            : gates.MaxCalibratedRegressionPercentWarn;

    let status: PerfBaselineComparisonRow['LatencyStatus'] = 'PASS';
    if (calibratedDeltaPct <= IMPROVED_DELTA_THRESHOLD_PERCENT && rawDeltaPct <= 0) {
        status = 'IMPROVED';
    } else if (currentRatio > baseline.CalibratedRatio * failMult && absDeltaMs > minFailDeltaMs) {
        status = 'FAIL';
        failureReasons.push(
            `Calibrated ratio regressed +${calibratedDeltaPct}% (${baseline.CalibratedRatio} -> ${currentRatio}, +${roundMs(absDeltaMs)}ms)`
        );
    } else if (calibratedDeltaPct > warnPct && absDeltaMs > gates.MinAbsoluteTimingDeltaMsWarn) {
        status = strictTiming ? 'FAIL' : 'WARN';
        if (strictTiming) {
            failureReasons.push(
                `Strict timing gate: calibrated ratio regressed +${calibratedDeltaPct}% (+${roundMs(absDeltaMs)}ms)`
            );
        }
    }

    return { Status: status, RawDeltaPercent: rawDeltaPct, CalibratedDeltaPercent: calibratedDeltaPct };
}

function evaluateZeroBaselineLatency(
    baselineMedianMs: number,
    currentMedianMs: number,
    minFailDeltaMs: number,
    minWarnDeltaMs: number,
    strictTiming: boolean,
    failureReasons: string[]
): {
    Status: PerfBaselineComparisonRow['LatencyStatus'];
    RawDeltaPercent?: number;
    CalibratedDeltaPercent?: number;
} {
    const absDeltaMs = currentMedianMs - baselineMedianMs;
    if (absDeltaMs > minFailDeltaMs) {
        failureReasons.push(
            `Zero-baseline latency regression: baseline was ${baselineMedianMs}ms, current is ${currentMedianMs}ms (exceeds ${minFailDeltaMs}ms fail floor)`
        );
        return { Status: 'FAIL' };
    }
    if (absDeltaMs > minWarnDeltaMs) {
        const status = strictTiming ? 'FAIL' : 'WARN';
        if (strictTiming) {
            failureReasons.push(
                `Strict timing gate (zero baseline): current ${currentMedianMs}ms exceeds ${minWarnDeltaMs}ms warn floor`
            );
        }
        return { Status: status };
    }
    return { Status: 'PASS' };
}

function combineRowStatus(
    structural: PerfBaselineComparisonRow['StructuralStatus'],
    latency: PerfBaselineComparisonRow['LatencyStatus']
): PerfBaselineComparisonRow['Status'] {
    if (structural === 'FAIL' || latency === 'FAIL') {
        return 'FAIL';
    }
    return latency;
}

function resolveCalibratedRatio(metric: PerfBenchmarkMetricInput, profile: MachineProfile): number {
    if (metric.CalibratedRatio !== undefined && isFiniteNonNegative(metric.CalibratedRatio)) {
        return metric.CalibratedRatio;
    }
    return ComputeCalibratedRatio(metric.MedianMs, profile.CpuCalibrationMs);
}

function isFiniteNonNegative(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validateTimingInputs(metric: PerfBenchmarkMetricInput, profile: MachineProfile): string | null {
    if (!isFiniteNonNegative(metric.MedianMs)) {
        return `Invalid MedianMs measurement (${String(metric.MedianMs)}): must be finite and >= 0`;
    }
    if (metric.CalibratedRatio !== undefined && !isFiniteNonNegative(metric.CalibratedRatio)) {
        return `Invalid CalibratedRatio measurement (${String(metric.CalibratedRatio)}): must be finite and >= 0`;
    }
    if (!isFiniteNonNegative(profile.CpuCalibrationMs)) {
        return `Invalid MachineProfile.CpuCalibrationMs (${String(profile.CpuCalibrationMs)}): must be finite and >= 0`;
    }
    return null;
}

function assertValidMetricForPersistence(metric: PerfBenchmarkMetricInput, profile: MachineProfile): void {
    const timingErr = validateTimingInputs(metric, profile);
    if (timingErr) {
        throw new RangeError(`Cannot persist invalid benchmark metric '${metric.Name}': ${timingErr}`);
    }
    if (metric.SqlStatements !== undefined && !isFiniteNonNegative(metric.SqlStatements)) {
        throw new RangeError(`Cannot persist invalid SqlStatements for '${metric.Name}': ${String(metric.SqlStatements)}`);
    }
    if (metric.RunViewCalls !== undefined && !isFiniteNonNegative(metric.RunViewCalls)) {
        throw new RangeError(`Cannot persist invalid RunViewCalls for '${metric.Name}': ${String(metric.RunViewCalls)}`);
    }
}

function aggregateMetricGroup(items: ReadonlyArray<PerfBenchmarkMetricInput>): PerfBenchmarkMetricInput {
    const first = items[0];
    const medians = items.map((m) => m.MedianMs);
    const hasInvalidMedian = medians.some((v) => !isFiniteNonNegative(v));
    const medianMs = hasInvalidMedian ? medians.find((v) => !isFiniteNonNegative(v))! : roundMs(ComputeMedian(medians));
    const p90Ms = hasInvalidMedian ? undefined : roundMs(ComputePercentile(medians, P90_PERCENTILE));
    const spreadRatio =
        !hasInvalidMedian && p90Ms !== undefined && medianMs > 0 ? roundMs(p90Ms / medianMs) : undefined;

    const allHaveRatio = items.every((m) => isFiniteNonNegative(m.CalibratedRatio));
    const calibratedRatio = allHaveRatio
        ? ComputeMedian(items.map((m) => m.CalibratedRatio as number))
        : undefined;

    const sqlCounts = items.map((m) => m.SqlStatements).filter((v): v is number => v !== undefined);
    const rvCounts = items.map((m) => m.RunViewCalls).filter((v): v is number => v !== undefined);
    const maxSqlCeilings = items.map((m) => m.MaxSqlStatements).filter((v): v is number => isFiniteNonNegative(v));
    const maxRvCeilings = items.map((m) => m.MaxRunViewCalls).filter((v): v is number => isFiniteNonNegative(v));
    const warnMults = items.map((m) => m.WarnMultiplier).filter((v): v is number => isFiniteNonNegative(v));
    const failMults = items.map((m) => m.FailMultiplier).filter((v): v is number => isFiniteNonNegative(v));

    return {
        Name: first.Name,
        Unit: first.Unit ?? 'ms',
        MedianMs: medianMs,
        ...(p90Ms !== undefined ? { P90Ms: p90Ms } : {}),
        ...(spreadRatio !== undefined ? { SpreadRatio: spreadRatio } : {}),
        ...(calibratedRatio !== undefined ? { CalibratedRatio: calibratedRatio } : {}),
        ...(sqlCounts.length > 0 ? { SqlStatements: failClosedMax(sqlCounts) } : {}),
        ...(rvCounts.length > 0 ? { RunViewCalls: failClosedMax(rvCounts) } : {}),
        ...(maxSqlCeilings.length > 0 ? { MaxSqlStatements: Math.min(...maxSqlCeilings) } : {}),
        ...(maxRvCeilings.length > 0 ? { MaxRunViewCalls: Math.min(...maxRvCeilings) } : {}),
        ...(items.some((m) => m.IsAggregate === true) ? { IsAggregate: true } : {}),
        ...(warnMults.length > 0 ? { WarnMultiplier: Math.min(...warnMults) } : {}),
        ...(failMults.length > 0 ? { FailMultiplier: Math.min(...failMults) } : {}),
    };
}

function failClosedMax(values: ReadonlyArray<number>): number {
    const invalid = values.find((v) => !isFiniteNonNegative(v));
    if (invalid !== undefined) {
        return invalid;
    }
    return Math.max(...values);
}

function computeDeltaPercent(baseline: number, current: number): number {
    if (baseline <= 0) {
        return 0;
    }
    return roundPercent(((current - baseline) / baseline) * PERCENT_SCALE);
}

function roundPercent(value: number): number {
    return Math.round(value * PERCENT_ROUND_SCALE) / PERCENT_ROUND_SCALE;
}

function roundMs(value: number): number {
    return Math.round(value * MS_ROUND_SCALE) / MS_ROUND_SCALE;
}

function appendSourceCommit(existing: ReadonlyArray<string>, commit?: string): string[] {
    const next = [...existing];
    if (commit && next[next.length - 1] !== commit) {
        next.push(commit);
    }
    return next;
}

function parseMetricInputCandidate(candidate: unknown): PerfBenchmarkMetricInput | null {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        return null;
    }
    const obj = candidate as Record<string, unknown>;
    if (typeof obj.Name !== 'string' || !isFiniteNonNegative(obj.MedianMs)) {
        return null;
    }
    return {
        Name: obj.Name,
        Unit: typeof obj.Unit === 'string' ? obj.Unit : 'ms',
        MedianMs: obj.MedianMs,
        ...(isFiniteNonNegative(obj.P90Ms) ? { P90Ms: obj.P90Ms } : {}),
        ...(isFiniteNonNegative(obj.SpreadRatio) ? { SpreadRatio: obj.SpreadRatio } : {}),
        ...(isFiniteNonNegative(obj.CalibratedRatio) ? { CalibratedRatio: obj.CalibratedRatio } : {}),
        ...(isFiniteNonNegative(obj.SqlStatements) ? { SqlStatements: obj.SqlStatements } : {}),
        ...(isFiniteNonNegative(obj.RunViewCalls) ? { RunViewCalls: obj.RunViewCalls } : {}),
        ...(isFiniteNonNegative(obj.MaxSqlStatements) ? { MaxSqlStatements: obj.MaxSqlStatements } : {}),
        ...(isFiniteNonNegative(obj.MaxRunViewCalls) ? { MaxRunViewCalls: obj.MaxRunViewCalls } : {}),
        ...(typeof obj.IsAggregate === 'boolean' ? { IsAggregate: obj.IsAggregate } : {}),
        ...(isFiniteNonNegative(obj.WarnMultiplier) ? { WarnMultiplier: obj.WarnMultiplier } : {}),
        ...(isFiniteNonNegative(obj.FailMultiplier) ? { FailMultiplier: obj.FailMultiplier } : {}),
    };
}

function formatDeltaCell(value?: number): string {
    if (value === undefined) {
        return 'n/a';
    }
    return `${value > 0 ? '+' : ''}${value}%`;
}

function formatCountTransition(baseline?: number, current?: number): string {
    if (current === undefined) {
        return '—';
    }
    if (baseline === undefined) {
        return String(current);
    }
    return `${baseline}->${current}`;
}

function formatComparisonMarkdown(input: {
    Passed: boolean;
    BaselineStatus: PerfBaselineComparisonResult['BaselineStatus'];
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    Timestamp: string;
    Commit?: string;
    Rows: ReadonlyArray<PerfBaselineComparisonRow>;
    StructuralFailures: ReadonlyArray<PerfStructuralAssertion>;
}): string {
    const mp = input.MachineProfile;
    const dbCal = mp.DbRoundtripCalibrationMs !== undefined ? `, DB SELECT 1 median ${mp.DbRoundtripCalibrationMs}ms` : '';
    const lines: string[] = [
        `# Performance Benchmark Comparison`,
        ``,
        `- **Status**: **${input.Passed ? 'PASS' : 'FAIL'}**`,
        `- **Machine Profile Key**: \`${input.MachineProfileKey}\``,
        `- **Hardware**: ${mp.CpuModel} (${mp.PhysicalCores}p/${mp.LogicalCores}l cores, ${mp.TotalMemoryGB} GB, ${mp.OsPlatform}/${mp.Arch}, Node ${mp.NodeVersion})`,
        `- **Environment**: ${mp.IsCI ? `CI (${mp.CiProvider} / ${mp.CiRunnerLabel})` : 'Local'} | **DB**: ${mp.DbEngine} (${mp.DbVersion}, ${mp.DbHostType})`,
        `- **Calibration**: CPU ${mp.CpuCalibrationMs}ms${dbCal}`,
        `- **Baseline Match**: \`${input.BaselineStatus}\`${input.Commit ? ` | **Commit**: \`${input.Commit}\`` : ''}`,
        `- **Timestamp**: \`${input.Timestamp}\``,
        ``,
        `| Metric | Baseline (ms) | Current (ms) | Raw Δ | Calibrated Ratio (base→cur) | Cal Δ | SQL | RunView | Status |`,
        `|---|---:|---:|---:|---:|---:|---:|---:|---|`,
    ];

    for (const row of input.Rows) {
        const baseMs = row.BaselineMedianMs !== undefined ? String(row.BaselineMedianMs) : '—';
        const ratioCell =
            row.BaselineCalibratedRatio !== undefined
                ? `${row.BaselineCalibratedRatio}→${row.CurrentCalibratedRatio}`
                : String(row.CurrentCalibratedRatio);
        lines.push(
            `| **${row.Metric}** | ${baseMs} | **${row.CurrentMedianMs}** | ${formatDeltaCell(row.RawDeltaPercent)} | ` +
                `${ratioCell} | ${formatDeltaCell(row.CalibratedDeltaPercent)} | ` +
                `${formatCountTransition(row.BaselineSqlStatements, row.CurrentSqlStatements)} | ` +
                `${formatCountTransition(row.BaselineRunViewCalls, row.CurrentRunViewCalls)} | **${row.Status}** |`
        );
    }

    if (input.StructuralFailures.length > 0) {
        lines.push('', '## Layer 1 Structural Failures', '');
        for (const failure of input.StructuralFailures) {
            lines.push(`- **${failure.Name}**: ${failure.Message}`);
        }
    }

    lines.push('');
    return lines.join('\n');
}

function formatComparisonTable(input: {
    Passed: boolean;
    BaselineStatus: PerfBaselineComparisonResult['BaselineStatus'];
    MachineProfileKey: string;
    MachineProfile: MachineProfile;
    Rows: ReadonlyArray<PerfBaselineComparisonRow>;
    StructuralFailures: ReadonlyArray<PerfStructuralAssertion>;
}): string {
    const mp = input.MachineProfile;
    const dbCal = mp.DbRoundtripCalibrationMs !== undefined ? ` | DB probe=${mp.DbRoundtripCalibrationMs}ms` : '';
    const headerLines = [
        `Machine Profile: ${input.MachineProfileKey} [${input.BaselineStatus}]`,
        `  Hardware : ${mp.CpuModel} (${mp.PhysicalCores}c/${mp.LogicalCores}t, ${mp.TotalMemoryGB}GB, ${mp.OsPlatform}/${mp.Arch}, ${mp.NodeVersion})`,
        `  Runtime  : ${mp.IsCI ? `CI (${mp.CiProvider})` : 'local'} | DB=${mp.DbEngine} (${mp.DbHostType}) | CPU cal=${mp.CpuCalibrationMs}ms${dbCal}`,
    ];

    const columns = ['Metric', 'Base ms', 'Cur ms', 'Raw Δ', 'Cal Ratio', 'Cal Δ', 'SQL', 'RunView', 'Status'];
    const tableRows = input.Rows.map((row) => [
        row.Metric,
        row.BaselineMedianMs !== undefined ? String(row.BaselineMedianMs) : '—',
        String(row.CurrentMedianMs),
        formatDeltaCell(row.RawDeltaPercent),
        row.BaselineCalibratedRatio !== undefined
            ? `${row.BaselineCalibratedRatio}->${row.CurrentCalibratedRatio}`
            : String(row.CurrentCalibratedRatio),
        formatDeltaCell(row.CalibratedDeltaPercent),
        formatCountTransition(row.BaselineSqlStatements, row.CurrentSqlStatements),
        formatCountTransition(row.BaselineRunViewCalls, row.CurrentRunViewCalls),
        row.Status,
    ]);

    const widths = columns.map((col, idx) =>
        Math.max(col.length, ...tableRows.map((r) => r[idx].length))
    );
    const padRow = (cells: string[]): string =>
        cells.map((cell, idx) => cell.padEnd(widths[idx])).join('  ');
    const divider = widths.map((w) => '─'.repeat(w)).join('  ');

    const lines = [
        ...headerLines,
        '',
        padRow(columns),
        divider,
        ...tableRows.map(padRow),
    ];

    if (input.StructuralFailures.length > 0) {
        lines.push('', 'Layer 1 Structural Failures:');
        for (const f of input.StructuralFailures) {
            lines.push(`  ✗ ${f.Name}: ${f.Message}`);
        }
    }

    lines.push('', `Result: ${input.Passed ? 'PASSED' : 'FAILED'}`);
    return lines.join('\n');
}
