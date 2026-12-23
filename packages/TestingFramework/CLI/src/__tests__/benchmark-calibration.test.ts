import { describe, it, expect } from 'vitest';
import {
    BuildAgentRunDiagnostics,
    ExtractFailedAgentRunErrorMessage,
    type TestRunResult,
} from '@memberjunction/testing-engine';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { BuildNoModelFoundMessage } from '../../../../AI/Prompts/src/no-model-found-message';
import {
    PerfBaselineStore,
    type MachineProfile,
} from '@memberjunction/testing-integration';
import {
    ClassifyBenchmarkOutcome,
    ComputeBenchmarkVarianceCalibration,
    EvaluateBenchmarkExitCode,
    ExtractDiagnosticsFromTestResults,
    FormatBenchmarkReport,
    ResolveBenchmarkConfig,
    type BenchmarkExecutionSummary,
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
        testName: 'Bench Test',
        status: 'Failed',
        score: 0,
        passedChecks: 0,
        failedChecks: 1,
        totalChecks: 1,
        oracleResults: [],
        targetType: 'Integration',
        targetLogId: 'run-1',
        durationMs: 100,
        totalCost: 0,
        startedAt: new Date('2026-12-08T00:00:00.000Z'),
        completedAt: new Date('2026-12-08T00:00:00.100Z'),
        ...overrides,
    };
}

describe('benchmark calibration & inconclusive verdict', () => {
    describe('ResolveBenchmarkConfig', () => {
        it('resolves --calibrate and --advisory flags', () => {
            const cfg = ResolveBenchmarkConfig('Perf Suite', { Calibrate: 5, Advisory: true });
            expect(cfg.CalibrateRuns).toBe(5);
            expect(cfg.ShadowMode).toBe(true);
        });

        it('rejects invalid --calibrate values', () => {
            expect(() => ResolveBenchmarkConfig('Perf Suite', { Calibrate: 0 })).toThrow(/Invalid --calibrate/);
            expect(() => ResolveBenchmarkConfig('Perf Suite', { Calibrate: -2 })).toThrow(/Invalid --calibrate/);
            expect(() => ResolveBenchmarkConfig('Perf Suite', { Calibrate: 2.5 })).toThrow(/Invalid --calibrate/);
        });
    });

    describe('ClassifyBenchmarkOutcome', () => {
        it('returns pass (exit 0) when execution and comparison succeed', () => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: true,
                ComparisonPassed: true,
                CompareEnabled: true,
            });
            expect(result).toEqual({ Verdict: 'pass', ExitCode: 0, AdvisoryOnly: false });
        });

        it('returns regression (exit 1) when not in advisory mode', () => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: true,
                ComparisonPassed: false,
                CompareEnabled: true,
                ShadowMode: false,
            });
            expect(result.Verdict).toBe('regression');
            expect(result.ExitCode).toBe(1);
            expect(result.AdvisoryOnly).toBe(false);
        });

        it('returns regression (exit 0, AdvisoryOnly: true) in shadow/advisory mode', () => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: true,
                ComparisonPassed: false,
                CompareEnabled: true,
                ShadowMode: true,
            });
            expect(result.Verdict).toBe('regression');
            expect(result.ExitCode).toBe(0);
            expect(result.AdvisoryOnly).toBe(true);
            expect(EvaluateBenchmarkExitCode(true, false, true, true, true)).toBe(0);
        });

        it('exits 1 on hard test failure or skip-gate failure even in advisory mode', () => {
            expect(
                ClassifyBenchmarkOutcome({
                    ExecutionPassed: false,
                    ComparisonPassed: true,
                    CompareEnabled: true,
                    ShadowMode: true,
                }).ExitCode
            ).toBe(1);
            expect(
                ClassifyBenchmarkOutcome({
                    ExecutionPassed: true,
                    ComparisonPassed: true,
                    CompareEnabled: true,
                    SkipGatePassed: false,
                    ShadowMode: true,
                }).ExitCode
            ).toBe(1);
        });

        it.each([
            ['HTTP 401 status code', { HttpStatusCodes: [401] }, 'provider-auth-401'],
            ['HTTP 401 message', { ErrorMessages: ['Provider responded with 401 Unauthorized'] }, 'provider-auth-401'],
            ['HTTP 429 status code', { HttpStatusCodes: [429] }, 'provider-rate-limit-429'],
            ['HTTP 429 rate limit message', { ErrorMessages: ['Too Many Requests: rate limit exceeded'] }, 'provider-rate-limit-429'],
            ['HTTP 500 status code', { HttpStatusCodes: [500] }, 'provider-server-5xx'],
            ['HTTP 503 status code', { HttpStatusCodes: [503] }, 'provider-server-5xx'],
            ['HTTP 502 message', { ErrorMessages: ['502 Bad Gateway from upstream provider'] }, 'provider-server-5xx'],
            ['ETIMEDOUT message', { ErrorMessages: ['request failed: ETIMEDOUT'] }, 'network-timeout'],
            ['ECONNRESET message', { ErrorMessages: ['read ECONNRESET'] }, 'network-timeout'],
            ['fetch failed message', { ErrorMessages: ['TypeError: fetch failed'] }, 'network-timeout'],
            ['missing vendor API key', { ErrorMessages: ['Missing vendor API key AI_VENDOR_API_KEY__OPENAI'] }, 'missing-credentials'],
            ['missing credentials', { ErrorMessages: ['Credentials are not configured for provider'] }, 'missing-credentials'],
            ['model substitution', { ExpectedModel: 'claude-sonnet-4-6', ActualModel: 'claude-haiku-4-5' }, 'model-substitution'],
            ['judge execution error field', { JudgeError: 'Judge crashed with OOM' }, 'judge-error'],
            ['judge error message', { ErrorMessages: ['Judge execution error while scoring'] }, 'judge-error'],
            ['malformed judge output flag', { MalformedJudgeOutput: true }, 'malformed-judge-output'],
            ['malformed judge output message', { ErrorMessages: ['Malformed judge output: unexpected token'] }, 'malformed-judge-output'],
        ] as const)('classifies %s as inconclusive (exit 2) with retry-or-alert-ops', (_label, extra, expectedReason) => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: false,
                CompareEnabled: true,
                ShadowMode: true,
                ...extra,
            });
            expect(result.Verdict).toBe('inconclusive');
            expect(result.ExitCode).toBe(2);
            expect(result.InconclusiveReason).toBe(expectedReason);
            expect(result.RecommendedAction).toBe('retry-or-alert-ops');
            expect(result.AdvisoryOnly).toBe(false);
        });

        it('does not treat matching ExpectedModel and ActualModel as model substitution', () => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: true,
                ComparisonPassed: true,
                CompareEnabled: true,
                ExpectedModel: 'claude-sonnet-4-6',
                ActualModel: 'claude-sonnet-4-6',
            });
            expect(result.Verdict).toBe('pass');
            expect(result.ExitCode).toBe(0);
        });

        it.each([
            ['RateLimit', 'provider-rate-limit-429'],
            ['Authentication', 'provider-auth-401'],
            ['NoCredentials', 'missing-credentials'],
            ['ServiceUnavailable', 'provider-server-5xx'],
            ['InternalServerError', 'provider-server-5xx'],
            ['NetworkError', 'network-timeout'],
        ] as const)('classifies structured AIErrorType %s as %s (exit 2)', (aiErrorType, expectedReason) => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                AIErrorTypes: [aiErrorType],
            });
            expect(result.Verdict).toBe('inconclusive');
            expect(result.ExitCode).toBe(2);
            expect(result.InconclusiveReason).toBe(expectedReason);
        });

        it.each([
            ['Expected 500 rows but got 499'],
            ['Expected restricted user to receive 401, got 200'],
            ['should have thrown Unauthorized but succeeded'],
            ['cleanup of 512 records failed'],
        ])('F-4: does NOT misclassify %s as inconclusive', (message) => {
            const result = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                ErrorMessages: [message],
            });
            expect(result.Verdict).toBe('regression');
            expect(result.ExitCode).toBe(1);
            expect(result.InconclusiveReason).toBeUndefined();
        });
    });

    describe('ComputeBenchmarkVarianceCalibration', () => {
        it('computes mean, sample StdDev, min, max, median, maxObservedDrop, and validates stable runs', () => {
            const result = ComputeBenchmarkVarianceCalibration([90, 91, 90, 91]);
            expect(result.SampleCount).toBe(4);
            expect(result.Mean).toBeCloseTo(90.5, 6);
            expect(result.StdDev).toBeCloseTo(Math.sqrt(1 / 3), 6);
            expect(result.Min).toBe(90);
            expect(result.Max).toBe(91);
            expect(result.Median).toBeCloseTo(90.5, 6);
            expect(result.MaxObservedDrop).toBe(1);
            expect(result.HeadlineDropThreshold).toBe(3);
            expect(result.CriticalDropThreshold).toBe(2);
            expect(result.HeadlineFalsePositiveRate).toBe(0);
            expect(result.CriticalFalsePositiveRate).toBe(0);
            expect(result.ThresholdValidated).toBe(true);
        });

        it('computes exact odd median and flags ThresholdValidated=false when FP rate > 5%', () => {
            const result = ComputeBenchmarkVarianceCalibration([95, 90, 94]);
            expect(result.SampleCount).toBe(3);
            expect(result.Median).toBe(94);
            expect(result.MaxObservedDrop).toBe(5);
            // Ordered pairs with drop >= 3: (95,90), (94,90) out of 6 pairs = 1/3
            expect(result.HeadlineFalsePositiveRate).toBeCloseTo(2 / 6, 6);
            expect(result.CriticalFalsePositiveRate).toBeCloseTo(2 / 6, 6);
            expect(result.ThresholdValidated).toBe(false);
        });

        it('returns ThresholdValidated=false when SampleCount < 3 even with zero variance', () => {
            expect(ComputeBenchmarkVarianceCalibration([]).ThresholdValidated).toBe(false);
            expect(ComputeBenchmarkVarianceCalibration([90]).ThresholdValidated).toBe(false);
            expect(ComputeBenchmarkVarianceCalibration([90, 90]).ThresholdValidated).toBe(false);
        });

        it('respects custom HeadlineDropThreshold and CriticalDropThreshold', () => {
            const result = ComputeBenchmarkVarianceCalibration([95, 92, 94], {
                HeadlineDropThreshold: 6,
                CriticalDropThreshold: 4,
            });
            expect(result.HeadlineFalsePositiveRate).toBe(0);
            expect(result.CriticalFalsePositiveRate).toBe(0);
            expect(result.ThresholdValidated).toBe(true);
        });

        it('rejects non-finite scores and negative thresholds', () => {
            expect(() => ComputeBenchmarkVarianceCalibration([90, Number.NaN])).toThrow(/Invalid calibration score/);
            expect(() => ComputeBenchmarkVarianceCalibration([90, 91], { HeadlineDropThreshold: -1 })).toThrow(
                /Invalid HeadlineDropThreshold/
            );
            expect(() => ComputeBenchmarkVarianceCalibration([90, 91], { CriticalDropThreshold: -1 })).toThrow(
                /Invalid CriticalDropThreshold/
            );
        });
    });

    describe('ExtractDiagnosticsFromTestResults', () => {
        it('F-6: extracts typed BenchmarkDiagnosticInfo fields without probing untyped oracle.details', () => {
            const diagnostics = ExtractDiagnosticsFromTestResults([
                makeTestRun({
                    status: 'Error',
                    errorMessage: 'Upstream returned HTTP 503',
                    diagnostics: {
                        HttpStatusCode: 503,
                        AIErrorType: 'ServiceUnavailable',
                        IsExecutionError: true,
                    },
                    oracleResults: [
                        {
                            oracleType: 'llm-judge',
                            passed: false,
                            score: 0,
                            message: 'Judge execution error',
                            diagnostics: {
                                ExpectedModel: 'model-a',
                                ActualModel: 'model-b',
                                JudgeError: 'JSON parse failure',
                                MalformedJudgeOutput: true,
                                IsExecutionError: true,
                            },
                        },
                    ],
                }),
            ]);
            expect(diagnostics.ErrorMessages).toEqual(['Upstream returned HTTP 503']);
            expect(diagnostics.HttpStatusCodes).toEqual([503]);
            expect(diagnostics.AIErrorTypes).toEqual(['ServiceUnavailable']);
            expect(diagnostics.ExpectedModel).toBe('model-a');
            expect(diagnostics.ActualModel).toBe('model-b');
            expect(diagnostics.JudgeError).toBe('JSON parse failure');
            expect(diagnostics.MalformedJudgeOutput).toBe(true);
        });

        it('F-4: ignores assertion messages, judge rationales, and passing run messages in text fallback', () => {
            const failedAssertion = ExtractDiagnosticsFromTestResults([
                makeTestRun({
                    status: 'Failed',
                    errorMessage: 'Expected 500 rows but got 499',
                    oracleResults: [
                        {
                            oracleType: 'exact-match',
                            passed: false,
                            score: 0,
                            message: 'Expected restricted user to receive 401, got 200',
                        },
                        {
                            oracleType: 'llm-judge',
                            passed: false,
                            score: 0.4,
                            message: 'Criterion failed: response ignored the rate limit policy',
                        },
                    ],
                }),
            ]);
            expect(failedAssertion.ErrorMessages).toEqual([]);
            const failedClass = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                ...failedAssertion,
            });
            expect(failedClass.Verdict).toBe('regression');
            expect(failedClass.ExitCode).toBe(1);

            const passedWithCleanupMsg = ExtractDiagnosticsFromTestResults([
                makeTestRun({
                    status: 'Passed',
                    score: 1,
                    errorMessage: 'cleanup of 512 records failed',
                }),
            ]);
            expect(passedWithCleanupMsg.ErrorMessages).toEqual([]);
            const passedClass = ClassifyBenchmarkOutcome({
                ExecutionPassed: true,
                ComparisonPassed: true,
                CompareEnabled: true,
                ...passedWithCleanupMsg,
            });
            expect(passedClass.Verdict).toBe('pass');
            expect(passedClass.ExitCode).toBe(0);
        });
    });

    describe('F-6 / F-1 / F-2: end-to-end failed agent run -> ExtractDiagnosticsFromTestResults -> ClassifyBenchmarkOutcome', () => {
        const realNoModelFoundMessage = BuildNoModelFoundMessage('Test Prompt', {
            modelsConsidered: [
                {
                    model: { Name: 'Claude Sonnet 4' },
                    vendor: { Name: 'Anthropic' },
                    available: false,
                    driverClass: 'AnthropicLLM',
                },
            ],
        });

        it.each([
            ['real BuildNoModelFoundMessage', realNoModelFoundMessage, 'missing-credentials'],
            ['real No credentials found', 'No credentials found for any model-vendor combination. Tried: gpt-4o/OpenAI', 'missing-credentials'],
            ['SDK 429 Rate limit reached', '429 Rate limit reached for gpt-4o in organization org-123', 'provider-rate-limit-429'],
            ['SDK 429 exceeded your current quota', '429 You exceeded your current quota, please check your plan and billing details.', 'provider-rate-limit-429'],
            ['SDK 429 rate_limit_error JSON', '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}', 'provider-rate-limit-429'],
            ['SDK 429 rate_limit_error only', '429 {"type":"error","error":{"type":"rate_limit_error"}}', 'provider-rate-limit-429'],
            ['SDK 401 Incorrect API key provided', '401 Incorrect API key provided: sk-test...', 'provider-auth-401'],
            ['SDK 503 overloaded_error JSON', '503 {"type":"error","error":{"type":"overloaded_error"}}', 'provider-server-5xx'],
            ['prefixed 502 Bad Gateway', 'Prompt execution failed: 502 Bad Gateway', 'provider-server-5xx'],
            ['provider 429 HTTP', 'Provider returned HTTP 429 Too Many Requests', 'provider-rate-limit-429'],
            ['timeout', 'TypeError: fetch failed ETIMEDOUT', 'network-timeout'],
        ] as const)('classifies failed agent run (%s) as inconclusive (exit 2)', (_label, errText, expectedReason) => {
            const failedAgentRun = {
                Success: false,
                Status: 'Failed',
                ErrorMessage: errText,
                Steps: [],
            } as unknown as MJAIAgentRunEntity;

            const diagnostics = BuildAgentRunDiagnostics([failedAgentRun]);
            const errorMessage = ExtractFailedAgentRunErrorMessage([failedAgentRun]);
            const testResult = makeTestRun({
                status: 'Failed',
                errorMessage,
                diagnostics,
                oracleResults: [
                    {
                        oracleType: 'trace-no-errors',
                        passed: false,
                        score: 0,
                        message: 'Agent run failed',
                    },
                ],
            });

            const extracted = ExtractDiagnosticsFromTestResults([testResult]);
            const outcome = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                TestResults: [testResult],
                ...extracted,
            });
            expect(outcome.Verdict).toBe('inconclusive');
            expect(outcome.ExitCode).toBe(2);
            expect(outcome.InconclusiveReason).toBe(expectedReason);
        });

        it('classifies structured errorInfo persisted in step.OutputData as inconclusive (exit 2) without text fallback', () => {
            const failedAgentRun = {
                Success: false,
                Status: 'Failed',
                ErrorMessage: null,
                Steps: [
                    {
                        Success: false,
                        Status: 'Failed',
                        ErrorMessage: 'Opaque failure',
                        OutputData: JSON.stringify({
                            errorInfo: {
                                httpStatusCode: 429,
                                errorType: 'RateLimit',
                            },
                            context: {
                                success: false,
                                durationMs: 42,
                                errorMessage: 'Opaque failure',
                            },
                        }),
                    },
                ],
            } as unknown as MJAIAgentRunEntity;

            const testResult = makeTestRun({
                status: 'Failed',
                errorMessage: ExtractFailedAgentRunErrorMessage([failedAgentRun]),
                diagnostics: BuildAgentRunDiagnostics([failedAgentRun]),
            });

            const extracted = ExtractDiagnosticsFromTestResults([testResult]);
            const outcome = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                TestResults: [testResult],
                ...extracted,
            });
            expect(outcome.Verdict).toBe('inconclusive');
            expect(outcome.ExitCode).toBe(2);
            expect(outcome.InconclusiveReason).toBe('provider-rate-limit-429');
        });

        it('keeps successful agent run with failing assertion/judge prose as regression (exit 1)', () => {
            const completedAgentRun = {
                Success: true,
                Status: 'Completed',
                ErrorMessage: 'Ignored warning: HTTP 429 during optional telemetry',
                Steps: [],
            } as unknown as MJAIAgentRunEntity;

            const testResult = makeTestRun({
                status: 'Failed',
                errorMessage: ExtractFailedAgentRunErrorMessage([completedAgentRun]),
                diagnostics: BuildAgentRunDiagnostics([completedAgentRun]),
                oracleResults: [
                    {
                        oracleType: 'llm-judge',
                        passed: false,
                        score: 0.2,
                        message: 'Expected 500 rows; answer ignored rate limit policy',
                    },
                ],
            });

            const extracted = ExtractDiagnosticsFromTestResults([testResult]);
            const outcome = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                TestResults: [testResult],
                ...extracted,
            });
            expect(outcome.Verdict).toBe('regression');
            expect(outcome.ExitCode).toBe(1);
        });
    });

    describe('F-9: per-test classification in mixed suites', () => {
        it('returns regression (exit 1) when test A hits 429 and test B fails a real assertion', () => {
            const testA429 = makeTestRun({
                testId: 'test-a',
                testName: 'Test A (429)',
                status: 'Error',
                errorMessage: 'Provider returned HTTP 429 Too Many Requests',
                diagnostics: {
                    HttpStatusCode: 429,
                    AIErrorType: 'RateLimit',
                    IsExecutionError: true,
                },
            });
            const testBAssertion = makeTestRun({
                testId: 'test-b',
                testName: 'Test B (assertion)',
                status: 'Failed',
                oracleResults: [
                    {
                        oracleType: 'exact-match',
                        passed: false,
                        score: 0,
                        message: 'Expected 42, got 41',
                    },
                ],
            });

            const aggregated = ExtractDiagnosticsFromTestResults([testA429, testBAssertion]);
            const outcome = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                TestResults: [testA429, testBAssertion],
                ...aggregated,
            });
            expect(outcome.Verdict).toBe('regression');
            expect(outcome.ExitCode).toBe(1);
            expect(outcome.Reason).toContain('Test B (assertion)');
        });

        it('returns inconclusive (exit 2) when every failed test has its own inconclusive signal', () => {
            const passing = makeTestRun({
                testId: 'test-ok',
                testName: 'Test OK',
                status: 'Passed',
                score: 1,
                failedChecks: 0,
                passedChecks: 1,
            });
            const testA429 = makeTestRun({
                testId: 'test-a',
                testName: 'Test A (429)',
                status: 'Error',
                diagnostics: { HttpStatusCode: 429, AIErrorType: 'RateLimit', IsExecutionError: true },
            });
            const testBTimeout = makeTestRun({
                testId: 'test-b',
                testName: 'Test B (timeout)',
                status: 'Timeout',
                errorMessage: 'request failed: ETIMEDOUT',
                diagnostics: { IsExecutionError: true },
            });

            const aggregated = ExtractDiagnosticsFromTestResults([passing, testA429, testBTimeout]);
            const outcome = ClassifyBenchmarkOutcome({
                ExecutionPassed: false,
                ComparisonPassed: true,
                CompareEnabled: true,
                TestResults: [passing, testA429, testBTimeout],
                ...aggregated,
            });
            expect(outcome.Verdict).toBe('inconclusive');
            expect(outcome.ExitCode).toBe(2);
            expect(outcome.InconclusiveReason).toBe('provider-rate-limit-429');
        });
    });

    describe('FormatBenchmarkReport advisory/inconclusive/calibration rendering', () => {
        it('renders [ADVISORY], [INCONCLUSIVE], and calibration stats across formats', () => {
            const profile = sampleProfile();
            const comparison = PerfBaselineStore.Compare(
                [{ Name: 'Workspace Load', MedianMs: 42 }],
                PerfBaselineStore.CreateEmptyDocument(),
                profile
            );
            const calibration = ComputeBenchmarkVarianceCalibration([90, 91, 90, 91]);
            const advisorySummary: BenchmarkExecutionSummary = {
                Mode: 'suite',
                TargetName: 'Core Perf',
                RunId: 'r-1',
                Status: 'Completed',
                PassedTests: 1,
                FailedTests: 0,
                TotalTests: 1,
                DurationMs: 100,
                Verdict: 'regression',
                AdvisoryOnly: true,
                ShadowMode: true,
                Calibration: calibration,
                BaselineUpdated: false,
                BaselineFile: './baselines.json',
                HistoryFile: './history.jsonl',
            };

            expect(FormatBenchmarkReport(comparison, advisorySummary, 'console')).toContain('[ADVISORY]');
            expect(FormatBenchmarkReport(comparison, advisorySummary, 'console')).toContain('validated=true');
            expect(FormatBenchmarkReport(comparison, advisorySummary, 'markdown')).toContain('[ADVISORY]');
            expect(FormatBenchmarkReport(comparison, advisorySummary, 'markdown')).toContain('ThresholdValidated=true');
            const jsonAdvisory = JSON.parse(FormatBenchmarkReport(comparison, advisorySummary, 'json')) as {
                Execution: BenchmarkExecutionSummary;
            };
            expect(jsonAdvisory.Execution.AdvisoryOnly).toBe(true);
            expect(jsonAdvisory.Execution.Calibration?.ThresholdValidated).toBe(true);

            const inconclusiveSummary: BenchmarkExecutionSummary = {
                ...advisorySummary,
                Verdict: 'inconclusive',
                AdvisoryOnly: false,
                InconclusiveReason: 'provider-rate-limit-429',
                RecommendedAction: 'retry-or-alert-ops',
            };
            expect(FormatBenchmarkReport(comparison, inconclusiveSummary, 'console')).toContain('[INCONCLUSIVE]');
            expect(FormatBenchmarkReport(comparison, inconclusiveSummary, 'console')).toContain('retry-or-alert-ops');
            expect(FormatBenchmarkReport(comparison, inconclusiveSummary, 'markdown')).toContain('provider-rate-limit-429');
        });
    });
});
