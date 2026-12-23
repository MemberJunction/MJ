/**
 * @fileoverview Pure helpers for `mj test benchmark` flag resolution, metric extraction, and output formatting.
 * @module @memberjunction/testing-cli
 */

import { execFileSync } from 'node:child_process';
import type { TestRunResult, TestSuiteRunResult } from '@memberjunction/testing-engine';
import {
    AggregateBenchmarkMetrics,
    PerfBaselineStore,
    type PerfBaselineComparisonResult,
    type PerfBenchmarkMetricInput,
} from '@memberjunction/testing-integration';
import type { BenchmarkFlags, OutputFormat } from '../types';

/** Default path to the per-repo multi-profile `baselines.json` file. */
export const DEFAULT_BENCHMARK_BASELINE_FILE = './benchmark-logs/baselines.json';
/** Default path to the append-only benchmark `history.jsonl` log. */
export const DEFAULT_BENCHMARK_HISTORY_FILE = './benchmark-logs/history.jsonl';

/**
 * Validated and normalized configuration derived from `mj test benchmark` arguments and flags.
 */
export interface ResolvedBenchmarkConfig {
    Mode: 'suite' | 'test';
    Target: string;
    Compare: boolean;
    UpdateBaseline: boolean;
    BaselineFile: string;
    HistoryFile: string;
    ArtifactsDir?: string;
    StrictTiming: boolean;
    Commit?: string;
    DbEngine?: 'sqlserver' | 'postgresql';
    DbHostType?: 'local-docker' | 'ci-container' | 'local-native' | 'remote';
    SkipDbCalibration: boolean;
    Transport?: 'server' | 'client' | 'all';
}

/**
 * Execution summary from `TestEngine` paired with the benchmark comparison report.
 */
export interface BenchmarkExecutionSummary {
    Mode: 'suite' | 'test';
    TargetName: string;
    RunId: string;
    Status: string;
    PassedTests: number;
    FailedTests: number;
    SkippedTests?: number;
    TotalTests: number;
    DurationMs: number;
    SkipGatePassed?: boolean;
    BaselineUpdated: boolean;
    BaselineUpdateRefusedReason?: string;
    BaselineFile: string;
    HistoryFile: string;
}

/**
 * Validates and resolves CLI arguments and flags for `mj test benchmark`.
 */
export function ResolveBenchmarkConfig(
    positionalTarget: string | undefined,
    flags: BenchmarkFlags
): ResolvedBenchmarkConfig {
    if (flags.Suite && flags.Test) {
        throw new Error('Cannot specify both --suite and --test; choose one benchmark target.');
    }
    if (
        flags.Transport &&
        flags.Transport !== 'server' &&
        flags.Transport !== 'client' &&
        flags.Transport !== 'all'
    ) {
        throw new Error(
            `Invalid --transport value '${String(flags.Transport)}': expected 'server', 'client', or 'all'.`
        );
    }

    const mode: 'suite' | 'test' = flags.Test ? 'test' : 'suite';
    const target = (flags.Test ?? flags.Suite ?? positionalTarget ?? '').trim();
    if (!target) {
        throw new Error('Must specify a benchmark target via positional <suite>, --suite <name|id>, or --test <name|id>.');
    }

    return {
        Mode: mode,
        Target: target,
        Compare: flags.Compare !== false,
        UpdateBaseline: Boolean(flags.UpdateBaseline),
        BaselineFile: flags.BaselineFile?.trim() || DEFAULT_BENCHMARK_BASELINE_FILE,
        HistoryFile: flags.HistoryFile?.trim() || DEFAULT_BENCHMARK_HISTORY_FILE,
        ArtifactsDir: flags.ArtifactsDir?.trim() || undefined,
        StrictTiming: Boolean(flags.StrictTiming),
        Commit: flags.Commit?.trim() || undefined,
        DbEngine: flags.DbEngine,
        DbHostType: flags.DbHostType,
        SkipDbCalibration: Boolean(flags.SkipDbCalibration),
        Transport: flags.Transport,
    };
}

/**
 * Extracts and aggregates benchmark metrics from every non-skipped test run inside a
 * {@link TestSuiteRunResult}. Repeated metrics with the same `Name` are aggregated into
 * a single median/P90/fail-closed structural entry via {@link AggregateBenchmarkMetrics}.
 */
export function ExtractBenchmarkMetricsFromSuiteResult(
    suiteResult: TestSuiteRunResult
): PerfBenchmarkMetricInput[] {
    return ExtractBenchmarkMetricsFromTestResults(suiteResult.testResults);
}

/**
 * Extracts and aggregates benchmark metrics across one or more {@link TestRunResult} entries
 * (for example, `RepeatCount > 1` iterations of a single test), excluding skipped runs.
 */
export function ExtractBenchmarkMetricsFromTestResults(
    testResults: ReadonlyArray<TestRunResult>
): PerfBenchmarkMetricInput[] {
    const metrics: PerfBenchmarkMetricInput[] = [];
    for (const testResult of testResults) {
        if (testResult.status === 'Skipped') {
            continue;
        }
        metrics.push(...ExtractBenchmarkMetricsFromTestResult(testResult));
    }
    return AggregateBenchmarkMetrics(metrics);
}

/**
 * Extracts benchmark metrics from a single {@link TestRunResult}, preferring structured
 * `PerfMetrics` / `mj-perf-benchmark-v1` payloads recorded on `oracleResults` and falling
 * back to per-check or test durations.
 */
export function ExtractBenchmarkMetricsFromTestResult(
    testResult: TestRunResult
): PerfBenchmarkMetricInput[] {
    return PerfBaselineStore.ExtractMetricsFromOracleResults(
        testResult.oracleResults ?? [],
        testResult.testName,
        testResult.durationMs
    );
}

/**
 * Computes the CLI exit code for `mj test benchmark`: returns `0` only when test execution
 * succeeded, the skip gate passed (at least one test executed with no disallowed skips), and
 * (if comparison is enabled) no Layer 1 structural or Layer 2 calibrated latency regression occurred.
 */
export function EvaluateBenchmarkExitCode(
    executionPassed: boolean,
    comparisonPassed: boolean,
    compareEnabled: boolean,
    skipGatePassed: boolean = true
): number {
    if (!executionPassed || !skipGatePassed) {
        return 1;
    }
    if (compareEnabled && !comparisonPassed) {
        return 1;
    }
    return 0;
}

/**
 * Formats the benchmark execution + comparison report in `console`, `markdown`, or `json` format.
 */
export function FormatBenchmarkReport(
    comparison: PerfBaselineComparisonResult,
    execution: BenchmarkExecutionSummary,
    format: OutputFormat
): string {
    if (format === 'json') {
        const oracleResult = PerfBaselineStore.ToTestRunOracleResult(comparison);
        return JSON.stringify(
            {
                Execution: execution,
                Comparison: comparison,
                TestRunOracleResult: oracleResult,
            },
            null,
            2
        );
    }

    if (format === 'markdown') {
        const lines = [
            `# Benchmark Run: ${execution.TargetName}`,
            ``,
            `- **Mode**: \`${execution.Mode}\` | **Run ID**: \`${execution.RunId}\` | **Status**: **${execution.Status}**`,
            `- **Tests**: ${execution.PassedTests}/${execution.TotalTests} passed (${execution.FailedTests} failed) in ${execution.DurationMs}ms`,
            `- **Baseline File**: \`${execution.BaselineFile}\`${execution.BaselineUpdated ? ' *(updated)*' : ''}`,
            `- **History File**: \`${execution.HistoryFile}\``,
            ``,
            comparison.SummaryMarkdown,
        ];
        return lines.join('\n');
    }

    return formatConsoleReport(comparison, execution);
}

/**
 * Resolves the short git commit SHA from an explicit override or `git rev-parse --short=10 HEAD`.
 */
export function ResolveGitCommitShortSha(override?: string): string | undefined {
    if (override && override.trim().length > 0) {
        return override.trim();
    }
    try {
        const sha = execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        return sha.length > 0 ? sha : undefined;
    } catch {
        return undefined;
    }
}

function formatConsoleReport(
    comparison: PerfBaselineComparisonResult,
    execution: BenchmarkExecutionSummary
): string {
    const baselineStatusNote = execution.BaselineUpdated
        ? ' [UPDATED]'
        : execution.BaselineUpdateRefusedReason
          ? ` [UPDATE REFUSED: ${execution.BaselineUpdateRefusedReason}]`
          : '';
    const lines: string[] = [
        '',
        `=== MJ Benchmark: ${execution.TargetName} (${execution.Mode}) ===`,
        `  Run ID   : ${execution.RunId} | Status: ${execution.Status} (${execution.PassedTests}/${execution.TotalTests} passed, ${execution.DurationMs}ms)`,
        `  Baseline : ${execution.BaselineFile}${baselineStatusNote}`,
        `  History  : ${execution.HistoryFile}`,
        '',
        comparison.SummaryTable,
        '',
    ];
    return lines.join('\n');
}
