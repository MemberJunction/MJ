import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BenchmarkCalibrationReport, BenchmarkRunArtifact, TestRunResult } from '@memberjunction/testing-engine-base';
import {
    CalibrateBenchmarkVariance,
    ClassifyBenchmarkOutcome,
    ClassifyStandaloneBenchRun,
    CompareBenchmarkRuns,
    DetectInconclusiveReason,
    ExportBenchmarkRun,
    ExportCalibrationReport,
    ExtractDiagnosticsFromTestResults,
    FindValidatedCalibrationReport,
    MJBenchEngine,
    RegenerateLeaderboards,
} from '../mj-bench';
import { BuildBenchmarkContextExtras } from '../engine/TestEngine';

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir && fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bench-v1-1-'));
    tempDirs.push(dir);
    return dir;
}

function makeRunArtifact(overrides: Partial<BenchmarkRunArtifact> = {}): BenchmarkRunArtifact {
    return {
        schemaVersion: '1.0.0',
        benchmarkRunId: 'run-base-1',
        benchmarkVersion: '1.0.0',
        mjVersion: '6.3.0',
        gitSha: 'abcdef1234567',
        runDate: '2026-12-23T00:00:00.000Z',
        configSlug: 'standard',
        aiConfigurationName: 'Standard',
        configKind: 'blended-config',
        vendor: 'Multi-Vendor',
        modelsUsed: ['Gemini 2.5 Pro', 'Claude Sonnet 4.6'],
        judgeConfigName: 'MJ Bench Judge',
        status: 'complete',
        verdict: 'pass',
        coverageRatio: 1,
        kTrials: 3,
        indices: {
            intelligenceIndex: 84.0,
            reliabilityPassK: 78.0,
            latencyP50Ms: 1200,
            latencyP95Ms: 2200,
            totalCostUsd: 0.45,
            valueScore: 72.0,
        },
        pillarScores: [
            {
                pillarId: 'flagship',
                pillarName: 'Flagship',
                weight: 1,
                tier: 1,
                intelligenceIndex: 84.0,
                reliabilityPassK: 78.0,
                latencyP50Ms: 1200,
                latencyP95Ms: 2200,
                totalCostUsd: 0.45,
                targetCount: 1,
                evaluatedCount: 1,
            },
        ],
        targetScores: [
            {
                targetId: 'agent-sage',
                targetName: 'Sage',
                pillarId: 'flagship',
                kind: 'agent',
                critical: true,
                score: 84.0,
                passK: 78.0,
                latencyP50Ms: 1200,
                latencyP95Ms: 2200,
                totalCostUsd: 0.45,
                trialsExecuted: 3,
                trialsPassed: 3,
            },
        ],
        ...overrides,
    };
}

function makeTestRun(overrides: Partial<TestRunResult>): TestRunResult {
    return {
        testRunId: 'tr-1',
        testId: 't-1',
        testName: 'Sage smoke',
        status: 'Passed',
        score: 1,
        passedChecks: 1,
        failedChecks: 0,
        totalChecks: 1,
        oracleResults: [],
        targetType: 'AI Agent',
        targetLogId: 'log-1',
        durationMs: 1000,
        totalCost: 0.01,
        startedAt: new Date(),
        completedAt: new Date(),
        ...overrides,
    };
}

describe('MJBenchEngine v1.1 verdict classification, calibration, and single-model provenance', () => {
    it('classifies HTTP 401/429/5xx/529, missing credentials, network timeout, model substitution, and judge errors as inconclusive (exit 2)', () => {
        expect(DetectInconclusiveReason({ HttpStatusCodes: [401] })?.Reason).toBe('provider-auth-401');
        expect(DetectInconclusiveReason({ HttpStatusCodes: [429] })?.Reason).toBe('provider-rate-limit-429');
        expect(DetectInconclusiveReason({ HttpStatusCodes: [529] })?.Reason).toBe('provider-server-5xx');
        expect(DetectInconclusiveReason({ AIErrorTypes: ['NoCredentials'] })?.Reason).toBe('missing-credentials');
        expect(DetectInconclusiveReason({ AIErrorTypes: ['NetworkError'] })?.Reason).toBe('network-timeout');
        expect(
            DetectInconclusiveReason({ ExpectedModel: 'Gemini 2.5 Pro', ActualModel: 'GPT 5.4' })?.Reason,
        ).toBe('model-substitution');
        expect(DetectInconclusiveReason({ MalformedJudgeOutput: true })?.Reason).toBe('malformed-judge-output');
        expect(DetectInconclusiveReason({ JudgeError: 'judge prompt failed' })?.Reason).toBe('judge-error');
        // M8: bare prose "Internal Server Error" without HTTP/status code must not trigger 5xx inconclusive
        expect(DetectInconclusiveReason({ ErrorMessages: ['Action returned Internal Server Error'] })).toBeUndefined();
    });

    it('does not falsely pair ExpectedModel from test A with ActualModel from test B (M7)', () => {
        const diag = ExtractDiagnosticsFromTestResults([
            makeTestRun({ testName: 'TestA', diagnostics: { ExpectedModel: 'Gemini 2.5 Pro' } }),
            makeTestRun({ testName: 'TestB', diagnostics: { ActualModel: 'GPT 5.4' } }),
        ]);
        expect(diag.ExpectedModel).toBeUndefined();
        expect(diag.ActualModel).toBeUndefined();
        expect(DetectInconclusiveReason(diag)).toBeUndefined();
    });

    it('classifies standalone bench runs strictly as pass or inconclusive (C1: failing tests are scores, not regressions)', () => {
        const normalWithFailedTests = ClassifyStandaloneBenchRun([
            makeTestRun({ testName: 'HardBenchTest', status: 'Failed', score: 0.4 }),
            makeTestRun({ testName: 'PassingTest', status: 'Passed', score: 1 }),
        ]);
        expect(normalWithFailedTests.Verdict).toBe('pass');

        const withProviderOutage = ClassifyStandaloneBenchRun([
            makeTestRun({ testName: 'PassingTest', status: 'Passed', score: 1 }),
            makeTestRun({
                testName: 'RateLimitedTest',
                status: 'Error',
                diagnostics: { HttpStatusCode: 429, AIErrorType: 'RateLimit', IsExecutionError: true },
            }),
        ]);
        expect(withProviderOutage.Verdict).toBe('inconclusive');
        expect(withProviderOutage.InconclusiveReason).toBe('provider-rate-limit-429');
    });

    it('preserves confirmed regression (exit 1) for mixed runs in ClassifyBenchmarkOutcome', () => {
        const outcome = ClassifyBenchmarkOutcome({
            ExecutionPassed: false,
            ComparisonPassed: true,
            CompareEnabled: false,
            TestResults: [
                makeTestRun({
                    testName: 'RateLimitedTest',
                    status: 'Error',
                    errorMessage: 'HTTP 429 Too Many Requests',
                    diagnostics: { HttpStatusCode: 429, AIErrorType: 'RateLimit', IsExecutionError: true },
                }),
                makeTestRun({
                    testName: 'RealCodeRegression',
                    status: 'Failed',
                    errorMessage: 'Expected agent to call Search action',
                }),
            ],
        });

        expect(outcome.Verdict).toBe('regression');
        expect(outcome.ExitCode).toBe(1);
    });

    it('wires inconclusive (exit 2), baseline inconclusive check (M4), and --advisory shadow mode (exit 0) into CompareBenchmarkRuns', () => {
        const engine = new MJBenchEngine();
        const baseline = makeRunArtifact({ benchmarkRunId: 'run-base' });
        const thresholds = { maxHeadlineDropPoints: 3, maxCriticalDropPoints: 2, failOnTier1Critical: true };

        const regCandidate = makeRunArtifact({
            benchmarkRunId: 'run-reg',
            indices: { ...baseline.indices, intelligenceIndex: 75.0 },
            targetScores: [{ ...baseline.targetScores[0], score: 75.0 }],
        });
        const regResult = engine.CompareRuns(baseline, regCandidate, thresholds);
        expect(regResult.passed).toBe(false);
        expect(regResult.verdict).toBe('regression');
        expect(regResult.exitCode).toBe(1);

        const advResult = engine.CompareRuns(baseline, regCandidate, thresholds, { advisory: true });
        expect(advResult.passed).toBe(false);
        expect(advResult.verdict).toBe('regression');
        expect(advResult.advisoryOnly).toBe(true);
        expect(advResult.exitCode).toBe(0);

        const incCandidate = makeRunArtifact({
            benchmarkRunId: 'run-inc',
            verdict: 'inconclusive',
            inconclusiveReason: 'provider-rate-limit-429',
            inconclusiveDetail: 'Provider returned HTTP 429',
            indices: { ...baseline.indices, intelligenceIndex: 0 },
            targetScores: [{ ...baseline.targetScores[0], score: 0 }],
        });
        const incResult = engine.CompareRuns(baseline, incCandidate, thresholds, { advisory: true });
        expect(incResult.passed).toBe(false);
        expect(incResult.verdict).toBe('inconclusive');
        expect(incResult.inconclusiveReason).toBe('provider-rate-limit-429');
        expect(incResult.recommendedAction).toBe('retry-or-alert-ops');
        expect(incResult.exitCode).toBe(2);

        // M4: inconclusive baseline must also return inconclusive (exit 2)
        const incBaseline = makeRunArtifact({
            benchmarkRunId: 'run-bad-base',
            verdict: 'inconclusive',
            inconclusiveReason: 'provider-server-5xx',
        });
        const baseIncResult = engine.CompareRuns(incBaseline, regCandidate, thresholds);
        expect(baseIncResult.verdict).toBe('inconclusive');
        expect(baseIncResult.exitCode).toBe(2);

        // Unknown inconclusive reason uses "unknown", never mislabeling as "judge-error"
        const unknownInc = engine.CompareRuns(
            baseline,
            makeRunArtifact({ benchmarkRunId: 'run-unk', verdict: 'inconclusive', inconclusiveReason: undefined }),
            thresholds,
        );
        expect(unknownInc.inconclusiveReason).toBe('unknown');
        expect(unknownInc.exitCode).toBe(2);
    });

    it('requires >= 8 runs (M12) and uses per-critical-target variance when supplied (H3)', () => {
        const engine = new MJBenchEngine();
        // N=5 is too small under M12
        const tooSmall5 = engine.CalibrateVariance([84.1, 84.5, 83.9, 84.3, 84.2]);
        expect(tooSmall5.ThresholdValidated).toBe(false);

        // N=8 stable headline + stable critical target -> validated!
        const stable8 = engine.CalibrateVariance(
            [84.1, 84.4, 83.9, 84.3, 84.2, 84.0, 84.3, 84.1],
            {
                HeadlineDropThreshold: 3,
                CriticalDropThreshold: 2,
                CriticalTargetScoreSeries: [[90.0, 90.5, 89.8, 90.2, 90.1, 90.4, 89.9, 90.3]],
                ExcludedFailedRuns: 0,
                ExcludedInconclusiveRuns: 1,
            },
        );
        expect(stable8.SampleCount).toBe(8);
        expect(stable8.HeadlineFalsePositiveRate).toBe(0);
        expect(stable8.CriticalFalsePositiveRate).toBe(0);
        expect(stable8.ThresholdValidated).toBe(true);
        expect(stable8.ExcludedInconclusiveRuns).toBe(1);

        // H3: Stable headline (0% FP) BUT noisy critical target (>5% FP) -> MUST NOT validate!
        const noisyCritical = engine.CalibrateVariance(
            [84.1, 84.4, 83.9, 84.3, 84.2, 84.0, 84.3, 84.1],
            {
                HeadlineDropThreshold: 3,
                CriticalDropThreshold: 2,
                CriticalTargetScoreSeries: [[92, 84, 91, 83, 93, 85, 90, 82]],
            },
        );
        expect(noisyCritical.HeadlineFalsePositiveRate).toBe(0);
        expect(noisyCritical.CriticalFalsePositiveRate).toBeGreaterThan(0.05);
        expect(noisyCritical.ThresholdValidated).toBe(false);
        expect(noisyCritical.RecommendedCriticalFloor).toBeGreaterThan(2);
    });

    it('persists calibration reports under mj-bench/calibration/ and matches version+threshold filters (M1)', () => {
        const root = makeTempDir();
        const cal = CalibrateBenchmarkVariance([85.0, 85.2, 84.9, 85.1, 85.0, 85.3, 84.8, 85.1]);
        const report: BenchmarkCalibrationReport = {
            schemaVersion: '1.0.0',
            generatedAt: '2026-12-23T12:00:00.000Z',
            benchmarkVersion: '1.0.0',
            mjVersion: '6.3.0',
            gitSha: 'abcdef1234567',
            configSlug: 'standard',
            aiConfigurationName: 'Standard',
            configKind: 'blended-config',
            vendor: 'Multi-Vendor',
            scores: [85.0, 85.2, 84.9, 85.1, 85.0, 85.3, 84.8, 85.1],
            calibration: cal,
        };
        const exported = ExportCalibrationReport(root, report);
        expect(exported.relativePath).toBe('mj-bench/calibration/2026-12-23_standard_abcdef1.json');
        expect(fs.existsSync(exported.absolutePath)).toBe(true);

        expect(
            FindValidatedCalibrationReport(root, {
                ConfigSlug: 'standard',
                BenchmarkVersion: '1.0.0',
                HeadlineDropThreshold: 3,
                CriticalDropThreshold: 2,
            })?.calibration.ThresholdValidated,
        ).toBe(true);
        // Mismatched benchmarkVersion or threshold must NOT validate
        expect(
            FindValidatedCalibrationReport(root, { ConfigSlug: 'standard', BenchmarkVersion: '2.0.0' }),
        ).toBeNull();
        expect(
            FindValidatedCalibrationReport(root, { ConfigSlug: 'standard', HeadlineDropThreshold: 5 }),
        ).toBeNull();
    });

    it('exports calibration repeat artifacts into mj-bench/calibration/runs/ without polluting leaderboards (H2)', () => {
        const root = makeTempDir();
        const calExport = ExportBenchmarkRun(
            root,
            makeRunArtifact({ benchmarkRunId: 'cal-r1' }),
            { subDir: 'calibration/runs' },
        );
        expect(calExport.relativePath).toMatch(/^mj-bench\/calibration\/runs\/6\.3\.0\//);
        // RegenerateLeaderboards only scans mj-bench/runs/, so calibration repeats never pollute latest.json
        const board = RegenerateLeaderboards(root);
        expect(board.latest.entries.length).toBe(0);
    });

    it('threads single-model runtime pinning metadata into BuildBenchmarkContextExtras', () => {
        const extras = BuildBenchmarkContextExtras({
            modelOverrideId: '11111111-1111-1111-1111-111111111111',
            modelOverrideName: 'Gemini 2.5 Pro',
            configKind: 'single-model',
            vendor: 'Google',
            modelFamily: 'Gemini',
        });
        expect(extras).toEqual({
            modelOverrideId: '11111111-1111-1111-1111-111111111111',
            modelOverrideName: 'Gemini 2.5 Pro',
            configKind: 'single-model',
            vendor: 'Google',
            modelFamily: 'Gemini',
        });
    });
});
