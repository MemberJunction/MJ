import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { TestRunResult, TestSuiteRunResult } from '@memberjunction/testing-engine';
import { PerfBaselineStore, type MachineProfile } from '@memberjunction/testing-integration';

const mockFlushAndExit = vi.fn(async (_code: number) => undefined);
const mockInitializeMJProvider = vi.fn(async () => undefined);
const mockCloseMJProvider = vi.fn(async () => undefined);
const mockGetContextUser = vi.fn(async () => ({ ID: 'u-1', Name: 'System', Email: 'sys@test.local' }));
const mockGetMJProvider = vi.fn(() => ({}));
const mockLoadMJConfig = vi.fn(async () => ({}));
const mockLoadCLIConfig = vi.fn(() => ({}));
const mockCaptureMachineProfile = vi.fn<() => Promise<MachineProfile>>();

const mockEngine = {
    Config: vi.fn(async () => undefined),
    Tests: [] as Array<{ ID: string; Name: string; Configuration?: string }>,
    TestSuiteTests: [] as Array<{ SuiteID: string; TestID: string }>,
    GetTestSuiteByID: vi.fn(),
    GetTestSuiteByName: vi.fn(),
    GetTestByID: vi.fn(),
    GetTestByName: vi.fn(),
    GetTestTypeByID: vi.fn(),
    RunSuite: vi.fn(),
    RunTest: vi.fn(),
};

vi.mock('../lib/mj-provider', () => ({
    InitializeMJProvider: () => mockInitializeMJProvider(),
    CloseMJProvider: () => mockCloseMJProvider(),
    GetContextUser: () => mockGetContextUser(),
    GetMJProvider: () => mockGetMJProvider(),
}));

vi.mock('../utils/config-loader', () => ({
    LoadMJConfig: () => mockLoadMJConfig(),
    LoadCLIConfig: () => mockLoadCLIConfig(),
}));

vi.mock('../utils/flush-and-exit', () => ({
    FlushAndExit: (code: number) => mockFlushAndExit(code),
}));

vi.mock('@memberjunction/testing-engine', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/testing-engine')>();
    return {
        ...actual,
        TestEngine: {
            get Instance() {
                return mockEngine;
            },
        },
    };
});

vi.mock('@memberjunction/testing-integration', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/testing-integration')>();
    return {
        ...actual,
        CaptureMachineProfile: () => mockCaptureMachineProfile(),
    };
});

import { BenchmarkCommand } from '../commands/benchmark';

function makeProfile(key: string, isCI = false, cpuCalibrationMs = 10): MachineProfile {
    return {
        MachineProfileKey: key,
        CpuModel: isCI ? 'AMD EPYC 7763' : 'Apple M5',
        Arch: isCI ? 'x64' : 'arm64',
        PhysicalCores: isCI ? 4 : 16,
        LogicalCores: isCI ? 4 : 16,
        TotalMemoryGB: isCI ? 16 : 64,
        OsPlatform: isCI ? 'linux' : 'darwin',
        OsRelease: '24.3.0',
        NodeVersion: 'v22.14.0',
        IsCI: isCI,
        CiProvider: isCI ? 'github-actions' : 'local',
        CiRunnerLabel: isCI ? 'ubuntu-24.04' : 'local',
        DbEngine: 'sqlserver',
        DbVersion: 'SQL Server 2022',
        DbHostType: isCI ? 'ci-container' : 'local-docker',
        CpuCalibrationMs: cpuCalibrationMs,
        DbRoundtripCalibrationMs: 1.5,
        CapturedAt: '2026-12-08T00:00:00.000Z',
    };
}

function makeTestResult(overrides: Partial<TestRunResult> = {}): TestRunResult {
    return {
        testRunId: 'tr-1',
        testId: 't-1',
        testName: 'Perf Test',
        status: 'Passed',
        score: 1,
        passedChecks: 1,
        failedChecks: 0,
        totalChecks: 1,
        oracleResults: [
            {
                oracleType: 'perf.workspace',
                passed: true,
                score: 1,
                message: 'ok',
                details: {
                    DurationMs: 50,
                    PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 50, SqlStatements: 4, RunViewCalls: 2 }],
                },
            },
        ],
        targetType: 'Integration',
        targetLogId: 'tr-1',
        durationMs: 50,
        totalCost: 0,
        startedAt: new Date(),
        completedAt: new Date(),
        ...overrides,
    };
}

function makeSuiteResult(testResults: TestRunResult[], overrides: Partial<TestSuiteRunResult> = {}): TestSuiteRunResult {
    const passed = testResults.filter((r) => r.status === 'Passed').length;
    const skipped = testResults.filter((r) => r.status === 'Skipped').length;
    const failed = testResults.length - passed - skipped;
    return {
        suiteRunId: 'sr-1',
        suiteId: 's-1',
        suiteName: 'Perf Suite',
        status: failed > 0 ? 'Failed' : 'Completed',
        totalTests: testResults.length,
        passedTests: passed,
        failedTests: failed,
        skippedTests: skipped,
        averageScore: failed > 0 ? 0 : 1,
        totalCost: 0,
        durationMs: 100,
        startedAt: new Date(),
        completedAt: new Date(),
        testResults,
        ...overrides,
    };
}

describe('BenchmarkCommand.Execute', () => {
    const tempDirs: string[] = [];
    const laptopProfile = makeProfile('darwin-arm64-apple-m5-16c-sqlserver22-local', false, 10);
    const ciProfile = makeProfile('linux-x64-gha-4c-sqlserver22-ci', true, 25);

    beforeEach(() => {
        vi.clearAllMocks();
        mockCaptureMachineProfile.mockResolvedValue(laptopProfile);
        mockEngine.Tests = [];
        mockEngine.TestSuiteTests = [];
        mockEngine.GetTestSuiteByID.mockReturnValue(undefined);
        mockEngine.GetTestSuiteByName.mockReturnValue({ ID: 's-1', Name: 'Perf Suite' });
        mockEngine.GetTestByID.mockReturnValue(undefined);
        mockEngine.GetTestByName.mockReturnValue({ ID: 't-1', Name: 'Perf Test', TypeID: 'tt-1' });
        mockEngine.GetTestTypeByID.mockReturnValue(undefined);
    });

    afterEach(() => {
        for (const dir of tempDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function createTmpPaths(): { baselineFile: string; historyFile: string; artifactsDir: string } {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bench-cmd-'));
        tempDirs.push(dir);
        return {
            baselineFile: path.join(dir, 'baselines.json'),
            historyFile: path.join(dir, 'history.jsonl'),
            artifactsDir: path.join(dir, 'artifacts'),
        };
    }

    it('exits 0 on pass, writes artifacts, updates ONLY current profile and preserves sibling profiles', async () => {
        const { baselineFile, historyFile, artifactsDir } = createTmpPaths();
        const seeded = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            ciProfile,
            [{ Name: 'Workspace Load', MedianMs: 180, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'ci00001' }
        );
        PerfBaselineStore.Save(baselineFile, seeded);

        mockEngine.RunSuite.mockResolvedValue(makeSuiteResult([makeTestResult()]));

        await new BenchmarkCommand().Execute(undefined, {
            Suite: 'Perf Suite',
            UpdateBaseline: true,
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
            ArtifactsDir: artifactsDir,
            Commit: 'loc0002',
            format: 'json',
        });

        expect(mockFlushAndExit).toHaveBeenCalledWith(0);
        // RunContextExtras threads MachineProfileKey + MachineProfile to TestEngine
        const runSuiteOpts = mockEngine.RunSuite.mock.calls[0][1] as { RunContextExtras?: { MachineProfileKey?: string } };
        expect(runSuiteOpts.RunContextExtras?.MachineProfileKey).toBe(laptopProfile.MachineProfileKey);

        // Baseline updated for laptop AND preserved CI sibling profile
        const savedDoc = PerfBaselineStore.Load(baselineFile);
        expect(savedDoc.Profiles[laptopProfile.MachineProfileKey].Metrics['Workspace Load'].MedianMs).toBe(50);
        expect(savedDoc.Profiles[ciProfile.MachineProfileKey].Metrics['Workspace Load'].MedianMs).toBe(180);

        // Artifacts and history written cleanly
        expect(fs.existsSync(path.join(artifactsDir, 'latest.json'))).toBe(true);
        expect(fs.existsSync(path.join(artifactsDir, 'latest.md'))).toBe(true);
        const history = PerfBaselineStore.ReadHistory(historyFile);
        expect(history).toHaveLength(1);
        expect(history[0].Passed).toBe(true);
    });

    it('exits 1 on test failure, records Passed: false in history.jsonl, and REFUSES --update-baseline poisoning', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const originalDoc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptopProfile,
            [{ Name: 'Workspace Load', MedianMs: 45, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'good001' }
        );
        PerfBaselineStore.Save(baselineFile, originalDoc);

        mockEngine.RunSuite.mockResolvedValue(
            makeSuiteResult([
                makeTestResult({
                    status: 'Failed',
                    failedChecks: 1,
                    passedChecks: 0,
                    oracleResults: [
                        {
                            oracleType: 'perf.workspace',
                            passed: false,
                            score: 0,
                            message: 'assertion failed',
                            details: { DurationMs: 90, PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 90, SqlStatements: 4 }] },
                        },
                    ],
                }),
            ])
        );

        await new BenchmarkCommand().Execute(undefined, {
            Suite: 'Perf Suite',
            UpdateBaseline: true,
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
            Commit: 'bad0002',
        });

        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
        const history = PerfBaselineStore.ReadHistory(historyFile);
        expect(history).toHaveLength(1);
        expect(history[0].Passed).toBe(false);

        // Original baseline MUST NOT be poisoned by failed run!
        const reloaded = PerfBaselineStore.Load(baselineFile);
        expect(reloaded.Profiles[laptopProfile.MachineProfileKey].Metrics['Workspace Load'].MedianMs).toBe(45);
        expect(reloaded.Profiles[laptopProfile.MachineProfileKey].Metrics['Workspace Load'].SourceCommits).toEqual(['good001']);
    });

    it('exits 1 on Layer 1 structural breach and REFUSES --update-baseline poisoning', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const originalDoc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptopProfile,
            [{ Name: 'Workspace Load', MedianMs: 50, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'good001' }
        );
        PerfBaselineStore.Save(baselineFile, originalDoc);

        // Passing test execution, fast latency, but SQL jumped 4 -> 12!
        mockEngine.RunSuite.mockResolvedValue(
            makeSuiteResult([
                makeTestResult({
                    oracleResults: [
                        {
                            oracleType: 'perf.workspace',
                            passed: true,
                            score: 1,
                            message: 'ok',
                            details: {
                                DurationMs: 48,
                                PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 48, SqlStatements: 12, RunViewCalls: 2 }],
                            },
                        },
                    ],
                }),
            ])
        );

        await new BenchmarkCommand().Execute(undefined, {
            Suite: 'Perf Suite',
            UpdateBaseline: true,
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
            Commit: 'nplus1',
        });

        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
        const reloaded = PerfBaselineStore.Load(baselineFile);
        expect(reloaded.Profiles[laptopProfile.MachineProfileKey].Metrics['Workspace Load'].SqlStatements).toBe(4);
    });

    it('exits 1 on Layer 2 calibrated latency regression', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const originalDoc = PerfBaselineStore.UpdateProfile(
            PerfBaselineStore.CreateEmptyDocument(),
            laptopProfile,
            [{ Name: 'Workspace Load', MedianMs: 50, SqlStatements: 4, RunViewCalls: 2 }],
            { Commit: 'good001' }
        );
        PerfBaselineStore.Save(baselineFile, originalDoc);

        // Same CPU calibration (10ms), latency jumped 50ms -> 200ms (4x, +150ms > 25ms)
        mockEngine.RunSuite.mockResolvedValue(
            makeSuiteResult([
                makeTestResult({
                    oracleResults: [
                        {
                            oracleType: 'perf.workspace',
                            passed: true,
                            score: 1,
                            message: 'ok',
                            details: {
                                DurationMs: 200,
                                PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 200, SqlStatements: 4, RunViewCalls: 2 }],
                            },
                        },
                    ],
                }),
            ])
        );

        await new BenchmarkCommand().Execute(undefined, {
            Suite: 'Perf Suite',
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
        });

        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
    });

    it('exits 1 on all-skipped suite and all-skipped single test (no false-green)', async () => {
        const { baselineFile, historyFile } = createTmpPaths();

        // All-skipped suite
        mockEngine.RunSuite.mockResolvedValue(
            makeSuiteResult([makeTestResult({ status: 'Skipped', oracleResults: [] })])
        );
        await new BenchmarkCommand().Execute(undefined, {
            Suite: 'Perf Suite',
            UpdateBaseline: true,
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
        });
        expect(mockFlushAndExit).toHaveBeenLastCalledWith(1);
        expect(fs.existsSync(baselineFile)).toBe(false); // refused update!

        // All-skipped single test
        mockEngine.RunTest.mockResolvedValue(makeTestResult({ status: 'Skipped', oracleResults: [] }));
        await new BenchmarkCommand().Execute(undefined, {
            Test: 'Perf Test',
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
        });
        expect(mockFlushAndExit).toHaveBeenLastCalledWith(1);
    });

    it('aggregates RepeatCount > 1 iterations into a single median/P90/fail-closed metric before baseline update', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        mockEngine.RunTest.mockResolvedValue([
            makeTestResult({
                testRunId: 'tr-1',
                oracleResults: [
                    {
                        oracleType: 'perf.workspace',
                        passed: true,
                        score: 1,
                        message: 'iter 1',
                        details: { DurationMs: 40, PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 40, SqlStatements: 4, RunViewCalls: 2 }] },
                    },
                ],
            }),
            makeTestResult({
                testRunId: 'tr-2',
                oracleResults: [
                    {
                        oracleType: 'perf.workspace',
                        passed: true,
                        score: 1,
                        message: 'iter 2',
                        details: { DurationMs: 50, PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 50, SqlStatements: 5, RunViewCalls: 2 }] },
                    },
                ],
            }),
            makeTestResult({
                testRunId: 'tr-3',
                oracleResults: [
                    {
                        oracleType: 'perf.workspace',
                        passed: true,
                        score: 1,
                        message: 'iter 3',
                        details: { DurationMs: 80, PerfMetrics: [{ Name: 'Workspace Load', MedianMs: 80, SqlStatements: 4, RunViewCalls: 2 }] },
                    },
                ],
            }),
        ]);

        await new BenchmarkCommand().Execute(undefined, {
            Test: 'Perf Test',
            UpdateBaseline: true,
            BaselineFile: baselineFile,
            HistoryFile: historyFile,
            Commit: 'rep001',
        });

        expect(mockFlushAndExit).toHaveBeenCalledWith(0);
        const savedDoc = PerfBaselineStore.Load(baselineFile);
        const savedMetric = savedDoc.Profiles[laptopProfile.MachineProfileKey].Metrics['Workspace Load'];
        expect(savedMetric.MedianMs).toBe(50);
        expect(savedMetric.P90Ms).toBe(74);
        expect(savedMetric.SpreadRatio).toBe(1.48);
        expect(savedMetric.SqlStatements).toBe(5); // fail-closed max across iterations
        const history = PerfBaselineStore.ReadHistory(historyFile);
        expect(history[0].Rows).toHaveLength(1);
    });

    it('F-5: --calibrate exits 1 when any iteration fails, even if later iterations hit 429 or pass, and excludes broken runs from scores', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        mockEngine.RunTest
            .mockResolvedValueOnce(
                makeTestResult({ testRunId: 'tr-1', status: 'Failed', score: 0, passedChecks: 0, failedChecks: 1 })
            )
            .mockResolvedValueOnce(
                makeTestResult({
                    testRunId: 'tr-2',
                    status: 'Error',
                    score: 0.1,
                    passedChecks: 0,
                    failedChecks: 1,
                    diagnostics: { HttpStatusCode: 429, AIErrorType: 'RateLimit', IsExecutionError: true },
                })
            )
            .mockResolvedValueOnce(
                makeTestResult({ testRunId: 'tr-3', status: 'Passed', score: 0.95 })
            );

        try {
            await new BenchmarkCommand().Execute(undefined, {
                Test: 'Perf Test',
                Calibrate: 3,
                UpdateBaseline: true,
                BaselineFile: baselineFile,
                HistoryFile: historyFile,
                format: 'json',
            });

            expect(mockFlushAndExit).toHaveBeenCalledWith(1);
            expect(fs.existsSync(baselineFile)).toBe(false);

            const output = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
                Execution: {
                    Verdict: string;
                    BaselineUpdated: boolean;
                    Calibration: {
                        SampleCount: number;
                        Mean: number;
                        ExcludedFailedRuns: number;
                        ExcludedInconclusiveRuns: number;
                    };
                };
            };
            expect(output.Execution.BaselineUpdated).toBe(false);
            expect(output.Execution.Verdict).toBe('regression');
            expect(output.Execution.Calibration.SampleCount).toBe(1);
            expect(output.Execution.Calibration.Mean).toBe(95);
            expect(output.Execution.Calibration.ExcludedFailedRuns).toBe(1);
            expect(output.Execution.Calibration.ExcludedInconclusiveRuns).toBe(1);
        } finally {
            logSpy.mockRestore();
            warnSpy.mockRestore();
        }
    });

    it('F-5: --calibrate exits 2 when an iteration is inconclusive (429) and others pass, excluding it from variance scores', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        mockEngine.RunTest
            .mockResolvedValueOnce(
                makeTestResult({
                    testRunId: 'tr-1',
                    status: 'Error',
                    score: 0,
                    passedChecks: 0,
                    failedChecks: 1,
                    diagnostics: { HttpStatusCode: 429, AIErrorType: 'RateLimit', IsExecutionError: true },
                })
            )
            .mockResolvedValueOnce(makeTestResult({ testRunId: 'tr-2', status: 'Passed', score: 0.9 }))
            .mockResolvedValueOnce(makeTestResult({ testRunId: 'tr-3', status: 'Passed', score: 0.92 }));

        try {
            await new BenchmarkCommand().Execute(undefined, {
                Test: 'Perf Test',
                Calibrate: 3,
                UpdateBaseline: true,
                BaselineFile: baselineFile,
                HistoryFile: historyFile,
                format: 'json',
            });

            expect(mockFlushAndExit).toHaveBeenCalledWith(2);
            expect(fs.existsSync(baselineFile)).toBe(false);

            const output = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
                Execution: {
                    Verdict: string;
                    BaselineUpdated: boolean;
                    InconclusiveReason?: string;
                    Calibration: {
                        SampleCount: number;
                        Mean: number;
                        ExcludedFailedRuns: number;
                        ExcludedInconclusiveRuns: number;
                    };
                };
            };
            expect(output.Execution.BaselineUpdated).toBe(false);
            expect(output.Execution.Verdict).toBe('inconclusive');
            expect(output.Execution.InconclusiveReason).toBe('provider-rate-limit-429');
            expect(output.Execution.Calibration.SampleCount).toBe(2);
            expect(output.Execution.Calibration.Mean).toBeCloseTo(91, 6);
            expect(output.Execution.Calibration.ExcludedFailedRuns).toBe(0);
            expect(output.Execution.Calibration.ExcludedInconclusiveRuns).toBe(1);
        } finally {
            logSpy.mockRestore();
            warnSpy.mockRestore();
        }
    });

    it('F-5: --calibrate exits 0 and validates stable passing iterations with zero exclusions', async () => {
        const { baselineFile, historyFile } = createTmpPaths();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        mockEngine.RunTest
            .mockResolvedValueOnce(makeTestResult({ testRunId: 'tr-1', status: 'Passed', score: 0.9 }))
            .mockResolvedValueOnce(makeTestResult({ testRunId: 'tr-2', status: 'Passed', score: 0.91 }))
            .mockResolvedValueOnce(makeTestResult({ testRunId: 'tr-3', status: 'Passed', score: 0.9 }));

        try {
            await new BenchmarkCommand().Execute(undefined, {
                Test: 'Perf Test',
                Calibrate: 3,
                BaselineFile: baselineFile,
                HistoryFile: historyFile,
                format: 'json',
            });

            expect(mockFlushAndExit).toHaveBeenCalledWith(0);
            const output = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
                Execution: {
                    Verdict: string;
                    Calibration: {
                        SampleCount: number;
                        ThresholdValidated: boolean;
                        ExcludedFailedRuns: number;
                        ExcludedInconclusiveRuns: number;
                    };
                };
            };
            expect(output.Execution.Verdict).toBe('pass');
            expect(output.Execution.Calibration.SampleCount).toBe(3);
            expect(output.Execution.Calibration.ThresholdValidated).toBe(true);
            expect(output.Execution.Calibration.ExcludedFailedRuns).toBe(0);
            expect(output.Execution.Calibration.ExcludedInconclusiveRuns).toBe(0);
        } finally {
            logSpy.mockRestore();
        }
    });
});
