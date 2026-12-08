import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import type { MachineProfile } from '../machine-profile';
import {
    PERF_BENCHMARK_DETAILS_KIND,
    PERF_BENCHMARK_ORACLE_TYPE,
    PerfBaselineStore,
    type PerfBenchmarkMetricInput,
} from '../perf-baseline-store';
import { PerfBenchmarkHarness } from '../perf-harness';

function makeLaptopProfile(cpuCalibrationMs = 10): MachineProfile {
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
        CpuCalibrationMs: cpuCalibrationMs,
        DbRoundtripCalibrationMs: 1.5,
        CapturedAt: '2026-12-08T00:00:00.000Z',
    };
}

function makeCiProfile(cpuCalibrationMs = 25): MachineProfile {
    return {
        MachineProfileKey: 'linux-x64-gha-4c-pg16-ci',
        CpuModel: 'AMD EPYC 7763',
        Arch: 'x64',
        PhysicalCores: 4,
        LogicalCores: 4,
        TotalMemoryGB: 16,
        OsPlatform: 'linux',
        OsRelease: '6.8.0',
        NodeVersion: 'v22.14.0',
        IsCI: true,
        CiProvider: 'github-actions',
        CiRunnerLabel: 'ubuntu-24.04',
        DbEngine: 'postgresql',
        DbVersion: 'PostgreSQL 16.4',
        DbHostType: 'ci-container',
        CpuCalibrationMs: cpuCalibrationMs,
        DbRoundtripCalibrationMs: 4.0,
        CapturedAt: '2026-12-08T00:00:00.000Z',
    };
}

describe('PerfBaselineStore', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        for (const dir of tempDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('updates and persists multi-profile baselines.json immutably without clobbering sibling profiles', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-perf-store-'));
        tempDirs.push(tmpDir);
        const baselinePath = path.join(tmpDir, 'baselines.json');

        const laptop = makeLaptopProfile(10);
        const ci = makeCiProfile(25);

        const empty = PerfBaselineStore.Load(baselinePath, { CreateIfMissing: true });
        expect(empty.Version).toBe(2);
        expect(Object.keys(empty.Profiles)).toHaveLength(0);

        const withLaptop = PerfBaselineStore.UpdateProfile(
            empty,
            laptop,
            [{ Name: 'Workspace Load', MedianMs: 50, P90Ms: 62, SpreadRatio: 1.24, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'aaa1111' }
        );
        const withBoth = PerfBaselineStore.UpdateProfile(
            withLaptop,
            ci,
            [{ Name: 'Workspace Load', MedianMs: 140, P90Ms: 180, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'bbb2222' }
        );

        // Second laptop update appends new commit without duplicating identical consecutive commits
        const laptopUpdatedAgain = PerfBaselineStore.UpdateProfile(
            withBoth,
            laptop,
            [{ Name: 'Workspace Load', MedianMs: 48, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'ccc3333' }
        );

        PerfBaselineStore.Save(baselinePath, laptopUpdatedAgain);
        const reloaded = PerfBaselineStore.Load(baselinePath);

        expect(Object.keys(reloaded.Profiles).sort()).toEqual([
            'darwin-arm64-apple-m5-16c-sqlserver22-local',
            'linux-x64-gha-4c-pg16-ci',
        ]);
        expect(reloaded.Profiles[laptop.MachineProfileKey].Metrics['Workspace Load'].MedianMs).toBe(48);
        expect(reloaded.Profiles[laptop.MachineProfileKey].Metrics['Workspace Load'].CalibratedRatio).toBe(4.8);
        expect(reloaded.Profiles[laptop.MachineProfileKey].Metrics['Workspace Load'].SourceCommits).toEqual([
            'aaa1111',
            'ccc3333',
        ]);
        // CI profile untouched by laptop update
        expect(reloaded.Profiles[ci.MachineProfileKey].Metrics['Workspace Load'].MedianMs).toBe(140);
        expect(reloaded.Profiles[ci.MachineProfileKey].Metrics['Workspace Load'].CalibratedRatio).toBe(5.6);
        expect(reloaded.Profiles[ci.MachineProfileKey].Metrics['Workspace Load'].SourceCommits).toEqual(['bbb2222']);
    });

    it('isolates baselines across machine classes so a laptop baseline NEVER falsely fails a CI runner', () => {
        const laptop = makeLaptopProfile(10);
        const ci = makeCiProfile(25);

        const doc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptop,
            [{ Name: 'Workspace Load', MedianMs: 40, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'aaa1111' }
        );

        // CI runner is 5x slower in raw ms than the laptop — MUST NOT fail because CI has no baseline yet!
        const ciComparison = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 220, SqlStatements: 4, RunViewCalls: 2 }],
            doc,
            ci
        );

        expect(ciComparison.BaselineStatus).toBe('NO_BASELINE_FOR_PROFILE');
        expect(ciComparison.Passed).toBe(true);
        expect(ciComparison.Rows[0].Status).toBe('NO_BASELINE');
        expect(ciComparison.LatencyFailures).toHaveLength(0);
        expect(ciComparison.StructuralFailures).toHaveLength(0);
    });

    it('flags Layer 1 structural call-budget regressions (SQL statements, RunView calls, explicit ceilings)', () => {
        const laptop = makeLaptopProfile(10);
        const ci = makeCiProfile(25);

        const doc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptop,
            [{ Name: 'Workspace Load', MedianMs: 100, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'aaa1111' }
        );

        // Fast latency (80ms vs 100ms), but N+1 regression jumped SQL 4 -> 9 and RunView 2 -> 5!
        const regressed = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 80, SqlStatements: 9, RunViewCalls: 5 }],
            doc,
            laptop
        );

        expect(regressed.Passed).toBe(false);
        expect(regressed.Rows[0].StructuralStatus).toBe('FAIL');
        expect(regressed.Rows[0].LatencyStatus).toBe('IMPROVED');
        expect(regressed.Rows[0].Status).toBe('FAIL');
        expect(regressed.StructuralFailures).toHaveLength(2);
        expect(() => PerfBaselineStore.AssertComparisonPassed(regressed)).toThrow(
            /Layer 1 structural budget regression/
        );

        // Even when no baseline exists for CI, explicit hard ceilings STILL enforce Layer 1!
        const ciCeilingFail = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 220, SqlStatements: 12, MaxSqlStatements: 6 }],
            doc,
            ci
        );
        expect(ciCeilingFail.BaselineStatus).toBe('NO_BASELINE_FOR_PROFILE');
        expect(ciCeilingFail.Passed).toBe(false);
        expect(ciCeilingFail.StructuralFailures).toHaveLength(1);
    });

    it('flags Layer 2 calibrated latency regressions and normalizes hardware contention via same-run calibration', () => {
        const laptopBase = makeLaptopProfile(10);
        const doc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptopBase,
            [{ Name: 'Workspace Load', MedianMs: 100, SqlStatements: 4, RunViewCalls: 2 }], // calibratedRatio = 10.0
            { Commit: 'aaa1111' }
        );

        // Scenario A: Same CPU speed (10ms), work slowed from 100ms -> 220ms (ratio 10 -> 22, >1.75x & +120ms > 25ms) => FAIL
        const genuineRegression = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 220, SqlStatements: 4, RunViewCalls: 2 }],
            doc,
            makeLaptopProfile(10)
        );
        expect(genuineRegression.Passed).toBe(false);
        expect(genuineRegression.Rows[0].LatencyStatus).toBe('FAIL');
        expect(genuineRegression.LatencyFailures).toHaveLength(1);
        expect(() => PerfBaselineStore.AssertComparisonPassed(genuineRegression)).toThrow(
            /Layer 2 calibrated latency regression/
        );

        // Scenario B: Noisy background load doubled CPU calibration (10ms -> 20ms) AND doubled raw ms (100ms -> 200ms).
        // Calibrated ratio stays 200 / 20 = 10.0 (0% calibrated regression!) => PASS!
        const contendedHost = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 200, SqlStatements: 4, RunViewCalls: 2 }],
            doc,
            makeLaptopProfile(20)
        );
        expect(contendedHost.Passed).toBe(true);
        expect(contendedHost.Rows[0].CalibratedDeltaPercent).toBe(0);
        expect(contendedHost.Rows[0].LatencyStatus).toBe('PASS');

        // Scenario C: StrictTiming promotes WARN (+40%, +40ms) to FAIL
        const warnRun = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 140, SqlStatements: 4, RunViewCalls: 2 }],
            doc,
            makeLaptopProfile(10)
        );
        expect(warnRun.Passed).toBe(true);
        expect(warnRun.Rows[0].LatencyStatus).toBe('WARN');

        const strictRun = PerfBaselineStore.Compare(
            [{ Name: 'Workspace Load', MedianMs: 140, SqlStatements: 4, RunViewCalls: 2 }],
            doc,
            makeLaptopProfile(10),
            { StrictTiming: true }
        );
        expect(strictRun.Passed).toBe(false);
        expect(strictRun.Rows[0].LatencyStatus).toBe('FAIL');
    });

    it('appends and filters history.jsonl by MachineProfileKey and writes multi-profile artifacts', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-perf-history-'));
        tempDirs.push(tmpDir);
        const historyPath = path.join(tmpDir, 'history.jsonl');

        const laptop = makeLaptopProfile(10);
        const ci = makeCiProfile(25);
        const doc = PerfBaselineStore.CreateEmptyDocument();

        const laptopEval = PerfBenchmarkHarness.EvaluateMultiProfile(
            [{ Name: 'Query Path', MedianMs: 42, SqlStatements: 2 }],
            doc,
            laptop,
            { Commit: 'c1' }
        );
        const ciEval = PerfBenchmarkHarness.EvaluateMultiProfile(
            [{ Name: 'Query Path', MedianMs: 115, SqlStatements: 2 }],
            doc,
            ci,
            { Commit: 'c2' }
        );

        PerfBaselineStore.AppendHistory(historyPath, laptopEval, { SuiteName: 'Perf Suite' });
        PerfBaselineStore.AppendHistory(historyPath, ciEval, { SuiteName: 'Perf Suite' });

        expect(PerfBaselineStore.ReadHistory(historyPath)).toHaveLength(2);
        const laptopOnly = PerfBaselineStore.ReadHistory(historyPath, {
            MachineProfileKey: laptop.MachineProfileKey,
        });
        expect(laptopOnly).toHaveLength(1);
        expect(laptopOnly[0].Commit).toBe('c1');

        const artifactPaths = PerfBenchmarkHarness.WriteMultiProfileArtifacts(
            path.join(tmpDir, 'artifacts'),
            laptopEval,
            { SuiteName: 'Perf Suite', Extra: { App: 'Core' } }
        );
        expect(fs.existsSync(artifactPaths.LatestJsonPath)).toBe(true);
        expect(fs.readFileSync(artifactPaths.LatestMarkdownPath, 'utf8')).toContain(laptop.MachineProfileKey);
        expect(fs.existsSync(artifactPaths.HistoryJsonlPath)).toBe(true);
    });

    it('round-trips structured MJ: Test Runs ResultDetails oracle payloads and extracts metrics', () => {
        const laptop = makeLaptopProfile(10);
        const doc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptop,
            [{ Name: 'Entity Save', MedianMs: 30, SqlStatements: 3, RunViewCalls: 1 }],
            { Commit: 'abc1234' }
        );

        const comparison = PerfBaselineStore.Compare(
            [{ Name: 'Entity Save', MedianMs: 28, SqlStatements: 3, RunViewCalls: 1 }],
            doc,
            laptop,
            { Commit: 'def5678' }
        );

        const oracle = PerfBaselineStore.ToTestRunOracleResult(comparison);
        expect(oracle.oracleType).toBe(PERF_BENCHMARK_ORACLE_TYPE);
        expect(oracle.passed).toBe(true);
        expect(oracle.score).toBe(1);
        expect(oracle.details.Kind).toBe(PERF_BENCHMARK_DETAILS_KIND);
        expect(oracle.details.MachineProfileKey).toBe(laptop.MachineProfileKey);

        // Round-trip extraction from persisted ResultDetails array
        const extractedFromOracle = PerfBaselineStore.ExtractMetricsFromOracleResults([oracle]);
        expect(extractedFromOracle).toHaveLength(1);
        expect(extractedFromOracle[0].Name).toBe('Entity Save');
        expect(extractedFromOracle[0].MedianMs).toBe(28);
        expect(extractedFromOracle[0].SqlStatements).toBe(3);

        // Extraction from IntegrationTestDriver check details.PerfMetrics
        const checkMetric: PerfBenchmarkMetricInput = {
            Name: 'Dashboard Load',
            MedianMs: 65,
            SqlStatements: 5,
            RunViewCalls: 2,
        };
        const extractedFromCheck = PerfBaselineStore.ExtractMetricsFromOracleResults([
            {
                oracleType: 'perf.dashboard',
                passed: true,
                score: 1,
                message: 'Dashboard benchmark',
                details: { DurationMs: 90, PerfMetrics: [checkMetric] },
            },
        ]);
        expect(extractedFromCheck).toEqual([{ ...checkMetric, Unit: 'ms' }]);

        // Fallback to per-check DurationMs when no explicit PerfMetrics emitted
        const extractedFallback = PerfBaselineStore.ExtractMetricsFromOracleResults(
            [
                {
                    oracleType: 'server-cache.S1',
                    passed: true,
                    score: 1,
                    message: 'S1',
                    details: { DurationMs: 44 },
                },
            ],
            'Cache Test'
        );
        expect(extractedFallback).toEqual([{ Name: 'Cache Test :: server-cache.S1', Unit: 'ms', MedianMs: 44 }]);
    });
});
