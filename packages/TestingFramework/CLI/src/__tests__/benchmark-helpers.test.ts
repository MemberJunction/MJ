import { describe, it, expect } from 'vitest';
import type { TestRunResult, TestSuiteRunResult } from '@memberjunction/testing-engine';
import {
    PerfBaselineStore,
    type MachineProfile,
} from '@memberjunction/testing-integration';
import {
    DEFAULT_BENCHMARK_BASELINE_FILE,
    DEFAULT_BENCHMARK_HISTORY_FILE,
    EvaluateBenchmarkExitCode,
    ExtractBenchmarkMetricsFromSuiteResult,
    ExtractBenchmarkMetricsFromTestResult,
    FormatBenchmarkReport,
    ResolveBenchmarkConfig,
} from '../commands/benchmark-helpers';

function sampleProfile(): MachineProfile {
    return {
        MachineProfileKey: 'darwin-arm64-apple-m5-16c-sqlserver22-local',
        CpuModel: 'Apple M5',
        Arch: 'arm64',
        PhysicalCores: 16,
        LogicalCores: 16,
        TotalMemoryGB: 64,
        OsPlatform: 'darwin',
        OsRelease: '24.3.0',
        NodeVersion: 'v22.14.0',
        IsCI: false,
        CiProvider: 'local',
        CiRunnerLabel: 'local',
        DbEngine: 'sqlserver',
        DbVersion: 'SQL Server 2022',
        DbHostType: 'local-docker',
        CpuCalibrationMs: 10,
        DbRoundtripCalibrationMs: 1.2,
        CapturedAt: '2026-12-08T00:00:00.000Z',
    };
}

function makeTestRun(overrides: Partial<TestRunResult>): TestRunResult {
    return {
        testRunId: 'run-1',
        testId: 'test-1',
        testName: 'Perf Test',
        status: 'Passed',
        score: 1,
        passedChecks: 1,
        failedChecks: 0,
        totalChecks: 1,
        oracleResults: [],
        targetType: 'Integration',
        targetLogId: 'run-1',
        durationMs: 120,
        totalCost: 0,
        startedAt: new Date('2026-12-08T00:00:00.000Z'),
        completedAt: new Date('2026-12-08T00:00:00.120Z'),
        ...overrides,
    };
}

describe('benchmark-helpers', () => {
    describe('ResolveBenchmarkConfig', () => {
        it('resolves positional suite target with defaults', () => {
            const cfg = ResolveBenchmarkConfig('Perf Suite', {});
            expect(cfg.Mode).toBe('suite');
            expect(cfg.Target).toBe('Perf Suite');
            expect(cfg.Compare).toBe(true);
            expect(cfg.UpdateBaseline).toBe(false);
            expect(cfg.BaselineFile).toBe(DEFAULT_BENCHMARK_BASELINE_FILE);
            expect(cfg.HistoryFile).toBe(DEFAULT_BENCHMARK_HISTORY_FILE);
        });

        it('resolves --test mode and explicit file/flag overrides', () => {
            const cfg = ResolveBenchmarkConfig(undefined, {
                Test: 'Workspace Benchmark',
                Compare: false,
                UpdateBaseline: true,
                BaselineFile: './custom/baselines.json',
                HistoryFile: './custom/history.jsonl',
                ArtifactsDir: './custom/artifacts',
                StrictTiming: true,
                Transport: 'server',
            });
            expect(cfg.Mode).toBe('test');
            expect(cfg.Target).toBe('Workspace Benchmark');
            expect(cfg.Compare).toBe(false);
            expect(cfg.UpdateBaseline).toBe(true);
            expect(cfg.BaselineFile).toBe('./custom/baselines.json');
            expect(cfg.HistoryFile).toBe('./custom/history.jsonl');
            expect(cfg.ArtifactsDir).toBe('./custom/artifacts');
            expect(cfg.StrictTiming).toBe(true);
            expect(cfg.Transport).toBe('server');
        });

        it('rejects missing target, simultaneous --suite and --test, or invalid --transport', () => {
            expect(() => ResolveBenchmarkConfig(undefined, {})).toThrow(/Must specify a benchmark target/);
            expect(() => ResolveBenchmarkConfig(undefined, { Suite: 'S1', Test: 'T1' })).toThrow(
                /Cannot specify both --suite and --test/
            );
            expect(() =>
                ResolveBenchmarkConfig('S1', { Transport: 'invalid' as 'server' })
            ).toThrow(/Invalid --transport/);
        });
    });

    describe('Metric extraction', () => {
        it('extracts explicit PerfMetrics and skips Skipped tests in a suite', () => {
            const suiteResult: TestSuiteRunResult = {
                suiteRunId: 'suite-run-1',
                suiteId: 'suite-1',
                suiteName: 'Core Perf Suite',
                status: 'Completed',
                totalTests: 3,
                passedTests: 2,
                failedTests: 0,
                skippedTests: 1,
                averageScore: 1,
                totalCost: 0,
                durationMs: 300,
                startedAt: new Date(),
                completedAt: new Date(),
                testResults: [
                    makeTestRun({
                        testName: 'Dashboard Perf',
                        oracleResults: [
                            {
                                oracleType: 'perf.dashboard',
                                passed: true,
                                score: 1,
                                message: 'ok',
                                details: {
                                    DurationMs: 80,
                                    PerfMetrics: [{ Name: 'Dashboard Load', MedianMs: 55, SqlStatements: 3, RunViewCalls: 1 }],
                                },
                            },
                        ],
                    }),
                    makeTestRun({ testName: 'Skipped Test', status: 'Skipped', durationMs: 0 }),
                    makeTestRun({ testName: 'Raw Timing Test', durationMs: 95, oracleResults: [] }),
                ],
            };

            const metrics = ExtractBenchmarkMetricsFromSuiteResult(suiteResult);
            expect(metrics).toEqual([
                { Name: 'Dashboard Load', Unit: 'ms', MedianMs: 55, SqlStatements: 3, RunViewCalls: 1 },
                { Name: 'Raw Timing Test', Unit: 'ms', MedianMs: 95 },
            ]);
            expect(ExtractBenchmarkMetricsFromTestResult(suiteResult.testResults[0])).toHaveLength(1);
        });
    });

    describe('EvaluateBenchmarkExitCode & FormatBenchmarkReport', () => {
        it('returns non-zero on test failure or regression when compare is enabled', () => {
            expect(EvaluateBenchmarkExitCode(true, true, true)).toBe(0);
            expect(EvaluateBenchmarkExitCode(false, true, true)).toBe(1);
            expect(EvaluateBenchmarkExitCode(true, false, true)).toBe(1);
            expect(EvaluateBenchmarkExitCode(true, false, false)).toBe(0);
        });

        it('formats console, markdown, and json reports cleanly', () => {
            const profile = sampleProfile();
            const comparison = PerfBaselineStore.Compare(
                [{ Name: 'Workspace Load', MedianMs: 42, SqlStatements: 3, RunViewCalls: 1 }],
                PerfBaselineStore.CreateEmptyDocument(),
                profile,
                { Commit: 'abc1234' }
            );
            const summary = {
                Mode: 'suite' as const,
                TargetName: 'Core Perf Suite',
                RunId: 'suite-run-1',
                Status: 'Completed',
                PassedTests: 1,
                FailedTests: 0,
                TotalTests: 1,
                DurationMs: 120,
                BaselineUpdated: false,
                BaselineFile: './benchmark-logs/baselines.json',
                HistoryFile: './benchmark-logs/history.jsonl',
            };

            const consoleOut = FormatBenchmarkReport(comparison, summary, 'console');
            expect(consoleOut).toContain('darwin-arm64-apple-m5-16c-sqlserver22-local');
            expect(consoleOut).toContain('Workspace Load');

            const mdOut = FormatBenchmarkReport(comparison, summary, 'markdown');
            expect(mdOut).toContain('# Benchmark Run: Core Perf Suite');
            expect(mdOut).toContain('| **Workspace Load** |');

            const jsonOut = JSON.parse(FormatBenchmarkReport(comparison, summary, 'json')) as {
                Execution: { RunId: string };
                Comparison: { MachineProfileKey: string };
                TestRunOracleResult: { oracleType: string };
            };
            expect(jsonOut.Execution.RunId).toBe('suite-run-1');
            expect(jsonOut.Comparison.MachineProfileKey).toBe(profile.MachineProfileKey);
            expect(jsonOut.TestRunOracleResult.oracleType).toBe('perf-benchmark');
        });
    });
});
