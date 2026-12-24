/**
 * @fileoverview Pure helpers for `mj test benchmark` flag resolution, metric extraction,
 * outcome classification (`pass` / `regression` / `inconclusive`), empirical variance
 * calibration, shadow/advisory gating, and output formatting.
 * @module @memberjunction/testing-cli
 */

import { execFileSync } from 'node:child_process';
import type { BenchmarkDiagnosticInfo, TestRunResult, TestSuiteRunResult } from '@memberjunction/testing-engine';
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
/** Default headline score drop threshold (points on a 0–100 scale) for variance calibration. */
export const DEFAULT_HEADLINE_DROP_THRESHOLD = 3; // Default headline threshold from @cadam11 review #5027665361
/** Default critical score drop threshold (points on a 0–100 scale) for variance calibration. */
export const DEFAULT_CRITICAL_DROP_THRESHOLD = 2; // Default critical threshold from @cadam11 review #5027665361
/** Maximum empirical false-positive rate allowed before threshold validation fails. */
export const MAX_CALIBRATION_FALSE_POSITIVE_RATE = 0.05; // 5% FP ceiling required to validate thresholds
/** Minimum repeated identical-config runs required to validate variance thresholds. */
export const MIN_CALIBRATION_SAMPLE_COUNT = 3; // Minimum sample count for statistical variance estimate

/** High-level benchmark verdict distinguishing real regressions from infrastructure noise. */
export type BenchmarkVerdict = 'pass' | 'regression' | 'inconclusive';

/** Machine-readable reason why a benchmark run was classified as `inconclusive`. */
export type BenchmarkInconclusiveReason =
    | 'provider-auth-401'
    | 'provider-rate-limit-429'
    | 'provider-server-5xx'
    | 'network-timeout'
    | 'missing-credentials'
    | 'model-substitution'
    | 'judge-error'
    | 'malformed-judge-output';

/** Inputs evaluated by {@link ClassifyBenchmarkOutcome}. */
export interface BenchmarkOutcomeClassificationInput {
    ExecutionPassed: boolean;
    ComparisonPassed: boolean;
    CompareEnabled: boolean;
    SkipGatePassed?: boolean;
    ShadowMode?: boolean;
    /** Optional per-test run results so mixed suites classify each failure independently. */
    TestResults?: ReadonlyArray<TestRunResult>;
    ErrorMessages?: readonly string[];
    HttpStatusCodes?: readonly number[];
    AIErrorTypes?: readonly string[];
    ExpectedModel?: string;
    ActualModel?: string;
    JudgeError?: string;
    MalformedJudgeOutput?: boolean;
}

/** Structured outcome classification returned by {@link ClassifyBenchmarkOutcome}. */
export interface BenchmarkOutcomeClassification {
    Verdict: BenchmarkVerdict;
    ExitCode: 0 | 1 | 2;
    InconclusiveReason?: BenchmarkInconclusiveReason;
    RecommendedAction?: 'retry-or-alert-ops';
    AdvisoryOnly: boolean;
    Reason?: string;
}

/** Optional thresholds and exclusion counts for {@link ComputeBenchmarkVarianceCalibration}. */
export interface BenchmarkVarianceCalibrationOptions {
    HeadlineDropThreshold?: number;
    CriticalDropThreshold?: number;
    ExcludedFailedRuns?: number;
    ExcludedInconclusiveRuns?: number;
}

/** Empirical variance calibration summary across N identical-config runs. */
export interface BenchmarkVarianceCalibrationResult {
    SampleCount: number;
    Mean: number;
    StdDev: number;
    Min: number;
    Max: number;
    Median: number;
    MaxObservedDrop: number;
    HeadlineDropThreshold: number;
    CriticalDropThreshold: number;
    HeadlineFalsePositiveRate: number;
    CriticalFalsePositiveRate: number;
    ThresholdValidated: boolean;
    ExcludedFailedRuns?: number;
    ExcludedInconclusiveRuns?: number;
}

/** Structured diagnostic signals extracted from {@link TestRunResult} entries. */
export interface BenchmarkRunDiagnostics {
    ErrorMessages: string[];
    HttpStatusCodes: number[];
    AIErrorTypes: string[];
    ExpectedModel?: string;
    ActualModel?: string;
    JudgeError?: string;
    MalformedJudgeOutput: boolean;
}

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
    CalibrateRuns?: number;
    ShadowMode: boolean;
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
    Verdict?: BenchmarkVerdict;
    InconclusiveReason?: BenchmarkInconclusiveReason;
    RecommendedAction?: 'retry-or-alert-ops';
    AdvisoryOnly?: boolean;
    ShadowMode?: boolean;
    Calibration?: BenchmarkVarianceCalibrationResult;
    BaselineUpdated: boolean;
    BaselineUpdateRefusedReason?: string;
    BaselineFile: string;
    HistoryFile: string;
}

const MISSING_CREDENTIALS_PATTERN =
    /(?:missing|unset|no|invalid\s+empty)\s+(?:vendor\s+)?(?:api[\s_-]?key|credentials)|api[\s_-]?key\s+(?:is\s+)?(?:missing|not\s+set|required|unset)|AI_VENDOR_API_KEY|credentials\s+(?:are\s+)?(?:missing|not\s+configured|unavailable)|no\s+valid\s+api\s+credentials(?:\/keys)?\s+(?:are\s+)?configured|no\s+credentials\s+found|no\s+api[\s_-]?keys?\s+found|no\s+suitable\s+model\s+found/i;
const AUTH_401_PATTERN =
    /(?:^|(?:error|failed):\s+)401(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+401\b|\bstatus(?:\s+code)?[\s:=]+401\b|\b401\s+Unauthorized\b|\bincorrect\s+api[\s_-]?key\s+provided\b|\binvalid[\s_-]+(?:x-)?api[\s_-]?key\b|\bapi[\s_-]?key\s+(?:not\s+valid|is\s+invalid|expired)\b|\bapi_key_(?:invalid|expired)\b|\bauthentication_error\b/i;
const RATE_LIMIT_429_PATTERN =
    /(?:^|(?:error|failed):\s+)429(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+429\b|\bstatus(?:\s+code)?[\s:=]+429\b|\b429\s+Too\s+Many\s+Requests\b|\btoo\s+many\s+requests\b|\brate[\s_-]?limit(?:ed|\s+exceeded|\s+reached|[\s_-]?error)\b|\bquota\s+exceeded\b|\bexceeded\s+(?:your\s+)?(?:current\s+)?quota\b/i;
const SERVER_5XX_PATTERN =
    /(?:^|(?:error|failed):\s+)5\d{2}(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+5\d{2}\b|\bstatus(?:\s+code)?[\s:=]+5\d{2}\b|\b5\d{2}\s+(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b|\b(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b|\boverloaded_error\b/i;
const NETWORK_TIMEOUT_PATTERN =
    /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b|fetch\s+failed|network\s+timeout|request\s+timed?\s+out|socket\s+hang\s+up|aborted\s+due\s+to\s+timeout/i;
const MALFORMED_JUDGE_PATTERN =
    /malformed\s+judge(?:\s+output)?|invalid\s+json\s+(?:from|in)\s+judge|unparseable\s+judge/i;
const JUDGE_ERROR_PATTERN = /judge\s+(?:execution\s+)?(?:error|failed|crashed|exception)/i;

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
    if (flags.Calibrate !== undefined && (!Number.isInteger(flags.Calibrate) || flags.Calibrate < 1)) {
        throw new Error(
            `Invalid --calibrate value '${String(flags.Calibrate)}': expected a positive integer >= 1.`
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
        CalibrateRuns: flags.Calibrate,
        ShadowMode: Boolean(flags.Advisory),
    };
}

/**
 * Detects whether structured fields or diagnostic messages indicate an `inconclusive`
 * infrastructure/provider/judge condition rather than a genuine benchmark regression.
 */
export function DetectInconclusiveReason(
    input: Pick<
        BenchmarkOutcomeClassificationInput,
        | 'ErrorMessages'
        | 'HttpStatusCodes'
        | 'AIErrorTypes'
        | 'ExpectedModel'
        | 'ActualModel'
        | 'JudgeError'
        | 'MalformedJudgeOutput'
    >
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    const modelMismatch = detectModelSubstitution(input.ExpectedModel, input.ActualModel);
    if (modelMismatch) {
        return modelMismatch;
    }
    if (input.MalformedJudgeOutput) {
        return { Reason: 'malformed-judge-output', Detail: 'Judge produced malformed output' };
    }
    if (input.JudgeError && input.JudgeError.trim().length > 0) {
        return { Reason: 'judge-error', Detail: input.JudgeError.trim() };
    }
    const aiErrorMatch = detectInconclusiveAIErrorType(input.AIErrorTypes ?? []);
    if (aiErrorMatch) {
        return aiErrorMatch;
    }
    const statusMatch = detectInconclusiveHttpStatus(input.HttpStatusCodes ?? []);
    if (statusMatch) {
        return statusMatch;
    }
    return detectInconclusiveErrorMessage(input.ErrorMessages ?? []);
}

function detectModelSubstitution(
    expectedModel: string | undefined,
    actualModel: string | undefined
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    const expected = expectedModel?.trim();
    const actual = actualModel?.trim();
    if (expected && actual && expected.toLowerCase() !== actual.toLowerCase()) {
        return {
            Reason: 'model-substitution',
            Detail: `Unexpected model substitution: expected '${expected}', got '${actual}'`,
        };
    }
    return undefined;
}

function detectInconclusiveAIErrorType(
    errorTypes: readonly string[]
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    for (const rawType of errorTypes) {
        const errorType = rawType.trim();
        switch (errorType) {
            case 'NoCredentials':
                return { Reason: 'missing-credentials', Detail: 'Provider credentials unavailable (NoCredentials)' };
            case 'Authentication':
                return { Reason: 'provider-auth-401', Detail: 'Provider authentication failure (Authentication)' };
            case 'RateLimit':
                return { Reason: 'provider-rate-limit-429', Detail: 'Provider rate limit hit (RateLimit)' };
            case 'ServiceUnavailable':
            case 'InternalServerError':
                return { Reason: 'provider-server-5xx', Detail: `Provider server error (${errorType})` };
            case 'NetworkError':
                return { Reason: 'network-timeout', Detail: 'Provider network or timeout error (NetworkError)' };
            default:
                break;
        }
    }
    return undefined;
}

function detectInconclusiveHttpStatus(
    codes: readonly number[]
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    for (const code of codes) {
        if (code === 401) {
            return { Reason: 'provider-auth-401', Detail: 'Provider returned HTTP 401 Unauthorized' };
        }
        if (code === 429) {
            return { Reason: 'provider-rate-limit-429', Detail: 'Provider returned HTTP 429 Rate Limit' };
        }
        if (code >= 500 && code <= 599) {
            return { Reason: 'provider-server-5xx', Detail: `Provider returned HTTP ${code}` };
        }
    }
    return undefined;
}

function detectInconclusiveErrorMessage(
    messages: readonly string[]
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    for (const raw of messages) {
        const message = raw.trim();
        if (!message) {
            continue;
        }
        if (MISSING_CREDENTIALS_PATTERN.test(message)) {
            return { Reason: 'missing-credentials', Detail: message };
        }
        if (AUTH_401_PATTERN.test(message)) {
            return { Reason: 'provider-auth-401', Detail: message };
        }
        if (RATE_LIMIT_429_PATTERN.test(message)) {
            return { Reason: 'provider-rate-limit-429', Detail: message };
        }
        if (SERVER_5XX_PATTERN.test(message)) {
            return { Reason: 'provider-server-5xx', Detail: message };
        }
        if (NETWORK_TIMEOUT_PATTERN.test(message)) {
            return { Reason: 'network-timeout', Detail: message };
        }
        if (MALFORMED_JUDGE_PATTERN.test(message)) {
            return { Reason: 'malformed-judge-output', Detail: message };
        }
        if (JUDGE_ERROR_PATTERN.test(message)) {
            return { Reason: 'judge-error', Detail: message };
        }
    }
    return undefined;
}

function classifyFailedTestsIndividually(
    testResults: ReadonlyArray<TestRunResult>
): BenchmarkOutcomeClassification | undefined {
    const failedTests = testResults.filter(
        (result) => result.status !== 'Passed' && result.status !== 'Skipped'
    );
    if (failedTests.length === 0) {
        return undefined;
    }

    let firstInconclusive: { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined;
    for (const failedTest of failedTests) {
        const testDiagnostics = ExtractDiagnosticsFromTestResults([failedTest]);
        const inconclusive = DetectInconclusiveReason(testDiagnostics);
        if (!inconclusive) {
            return {
                Verdict: 'regression',
                ExitCode: 1,
                AdvisoryOnly: false,
                Reason: `Benchmark test '${failedTest.testName}' failed without an inconclusive infrastructure or judge signal`,
            };
        }
        firstInconclusive = firstInconclusive ?? inconclusive;
    }

    if (firstInconclusive) {
        return {
            Verdict: 'inconclusive',
            ExitCode: 2,
            InconclusiveReason: firstInconclusive.Reason,
            RecommendedAction: 'retry-or-alert-ops',
            AdvisoryOnly: false,
            Reason: firstInconclusive.Detail,
        };
    }
    return undefined;
}

/**
 * Classifies a benchmark run as `'pass'`, `'regression'`, or `'inconclusive'`:
 * - Exit `0`: pass, or baseline regression when `ShadowMode` (advisory) is enabled.
 * - Exit `1`: confirmed test failure (including any failed test without its own inconclusive
 *   signal in a mixed suite), skip-gate failure, or non-advisory regression.
 * - Exit `2`: `inconclusive` infra/provider/judge/model-substitution failure (only when every
 *   failed test is explained by its own inconclusive signal).
 */
export function ClassifyBenchmarkOutcome(
    input: BenchmarkOutcomeClassificationInput
): BenchmarkOutcomeClassification {
    const skipGatePassed = input.SkipGatePassed ?? true;
    const shadowMode = Boolean(input.ShadowMode);

    if (input.TestResults && input.TestResults.length > 0) {
        const perTestFailureClassification = classifyFailedTestsIndividually(input.TestResults);
        if (perTestFailureClassification) {
            return perTestFailureClassification;
        }
        const passingDiagnostics = ExtractDiagnosticsFromTestResults(input.TestResults);
        const passingInconclusive = DetectInconclusiveReason(passingDiagnostics);
        if (passingInconclusive) {
            return {
                Verdict: 'inconclusive',
                ExitCode: 2,
                InconclusiveReason: passingInconclusive.Reason,
                RecommendedAction: 'retry-or-alert-ops',
                AdvisoryOnly: false,
                Reason: passingInconclusive.Detail,
            };
        }
    }

    const inconclusive = DetectInconclusiveReason(input);
    if (inconclusive) {
        return {
            Verdict: 'inconclusive',
            ExitCode: 2,
            InconclusiveReason: inconclusive.Reason,
            RecommendedAction: 'retry-or-alert-ops',
            AdvisoryOnly: false,
            Reason: inconclusive.Detail,
        };
    }

    if (!input.ExecutionPassed || !skipGatePassed) {
        return {
            Verdict: 'regression',
            ExitCode: 1,
            AdvisoryOnly: false,
            Reason: !input.ExecutionPassed
                ? 'One or more benchmark tests failed execution'
                : 'Skip gate failed (disallowed skip or zero executed tests)',
        };
    }

    if (input.CompareEnabled && !input.ComparisonPassed) {
        return {
            Verdict: 'regression',
            ExitCode: shadowMode ? 0 : 1,
            AdvisoryOnly: shadowMode,
            Reason: shadowMode
                ? 'Benchmark regression detected in advisory/shadow mode'
                : 'Benchmark regression detected against baseline',
        };
    }

    return {
        Verdict: 'pass',
        ExitCode: 0,
        AdvisoryOnly: false,
    };
}

/**
 * Computes empirical variance calibration across N repeated identical-config benchmark scores.
 * Uses sample standard deviation (`n - 1` denominator for `n >= 2`) and evaluates the pairwise
 * ordered false-positive rate `P(score_i - score_j >= threshold)` for `i !== j`.
 */
export function ComputeBenchmarkVarianceCalibration(
    scores: readonly number[],
    options: BenchmarkVarianceCalibrationOptions = {}
): BenchmarkVarianceCalibrationResult {
    const headlineThreshold = options.HeadlineDropThreshold ?? DEFAULT_HEADLINE_DROP_THRESHOLD;
    const criticalThreshold = options.CriticalDropThreshold ?? DEFAULT_CRITICAL_DROP_THRESHOLD;

    if (!Number.isFinite(headlineThreshold) || headlineThreshold < 0) {
        throw new Error(`Invalid HeadlineDropThreshold '${headlineThreshold}': expected a non-negative finite number.`);
    }
    if (!Number.isFinite(criticalThreshold) || criticalThreshold < 0) {
        throw new Error(`Invalid CriticalDropThreshold '${criticalThreshold}': expected a non-negative finite number.`);
    }
    for (const score of scores) {
        if (!Number.isFinite(score)) {
            throw new Error(`Invalid calibration score '${score}': all scores must be finite numbers.`);
        }
    }

    const exclusionFields: Pick<
        BenchmarkVarianceCalibrationResult,
        'ExcludedFailedRuns' | 'ExcludedInconclusiveRuns'
    > = {
        ...(options.ExcludedFailedRuns !== undefined ? { ExcludedFailedRuns: options.ExcludedFailedRuns } : {}),
        ...(options.ExcludedInconclusiveRuns !== undefined
            ? { ExcludedInconclusiveRuns: options.ExcludedInconclusiveRuns }
            : {}),
    };

    const sampleCount = scores.length;
    if (sampleCount === 0) {
        return {
            SampleCount: 0,
            Mean: 0,
            StdDev: 0,
            Min: 0,
            Max: 0,
            Median: 0,
            MaxObservedDrop: 0,
            HeadlineDropThreshold: headlineThreshold,
            CriticalDropThreshold: criticalThreshold,
            HeadlineFalsePositiveRate: 0,
            CriticalFalsePositiveRate: 0,
            ThresholdValidated: false,
            ...exclusionFields,
        };
    }

    const sorted = [...scores].sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sampleCount - 1];
    const mean = scores.reduce((sum, s) => sum + s, 0) / sampleCount;
    const variance =
        sampleCount >= 2
            ? scores.reduce((sum, s) => sum + (s - mean) ** 2, 0) / (sampleCount - 1)
            : 0;
    const stdDev = Math.sqrt(variance);
    const mid = Math.floor(sampleCount / 2);
    const median = sampleCount % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const maxObservedDrop = max - min;

    const { HeadlineFpRate, CriticalFpRate } = computePairwiseFalsePositiveRates(
        scores,
        headlineThreshold,
        criticalThreshold
    );
    const thresholdValidated =
        sampleCount >= MIN_CALIBRATION_SAMPLE_COUNT &&
        HeadlineFpRate <= MAX_CALIBRATION_FALSE_POSITIVE_RATE &&
        CriticalFpRate <= MAX_CALIBRATION_FALSE_POSITIVE_RATE;

    return {
        SampleCount: sampleCount,
        Mean: mean,
        StdDev: stdDev,
        Min: min,
        Max: max,
        Median: median,
        MaxObservedDrop: maxObservedDrop,
        HeadlineDropThreshold: headlineThreshold,
        CriticalDropThreshold: criticalThreshold,
        HeadlineFalsePositiveRate: HeadlineFpRate,
        CriticalFalsePositiveRate: CriticalFpRate,
        ThresholdValidated: thresholdValidated,
        ...exclusionFields,
    };
}

function computePairwiseFalsePositiveRates(
    scores: readonly number[],
    headlineThreshold: number,
    criticalThreshold: number
): { HeadlineFpRate: number; CriticalFpRate: number } {
    const n = scores.length;
    if (n < 2) {
        return { HeadlineFpRate: 0, CriticalFpRate: 0 };
    }
    let totalPairs = 0;
    let headlineFp = 0;
    let criticalFp = 0;
    for (let i = 0; i < n; i += 1) {
        for (let j = 0; j < n; j += 1) {
            if (i === j) {
                continue;
            }
            totalPairs += 1;
            const drop = scores[i] - scores[j];
            if (drop >= headlineThreshold) {
                headlineFp += 1;
            }
            if (drop >= criticalThreshold) {
                criticalFp += 1;
            }
        }
    }
    return {
        HeadlineFpRate: headlineFp / totalPairs,
        CriticalFpRate: criticalFp / totalPairs,
    };
}

/**
 * Extracts typed diagnostic signals from {@link TestRunResult} and {@link OracleResult}
 * `diagnostics` fields ({@link BenchmarkDiagnosticInfo}).
 *
 * Text messages are collected strictly from errored or timed-out execution runs
 * (`status === 'Error' | 'Timeout'` or `diagnostics.IsExecutionError === true`), never
 * from failed assertion messages, judge rationales, or passing runs.
 */
export function ExtractDiagnosticsFromTestResults(
    testResults: ReadonlyArray<TestRunResult>
): BenchmarkRunDiagnostics {
    const errorMessages: string[] = [];
    const httpStatusCodes: number[] = [];
    const aiErrorTypes: string[] = [];
    let expectedModel: string | undefined;
    let actualModel: string | undefined;
    let judgeError: string | undefined;
    let malformedJudgeOutput = false;

    const absorb = (diag: BenchmarkDiagnosticInfo | undefined): void => {
        if (!diag) {
            return;
        }
        if (typeof diag.HttpStatusCode === 'number' && Number.isFinite(diag.HttpStatusCode)) {
            httpStatusCodes.push(diag.HttpStatusCode);
        }
        if (typeof diag.AIErrorType === 'string' && diag.AIErrorType.trim().length > 0) {
            aiErrorTypes.push(diag.AIErrorType.trim());
        }
        if (!expectedModel && typeof diag.ExpectedModel === 'string' && diag.ExpectedModel.trim()) {
            expectedModel = diag.ExpectedModel.trim();
        }
        if (!actualModel && typeof diag.ActualModel === 'string' && diag.ActualModel.trim()) {
            actualModel = diag.ActualModel.trim();
        }
        if (!judgeError && typeof diag.JudgeError === 'string' && diag.JudgeError.trim()) {
            judgeError = diag.JudgeError.trim();
        }
        if (diag.MalformedJudgeOutput === true) {
            malformedJudgeOutput = true;
        }
    };

    for (const testResult of testResults) {
        absorb(testResult.diagnostics);
        const isExecutionFailure =
            testResult.status === 'Error' ||
            testResult.status === 'Timeout' ||
            testResult.diagnostics?.IsExecutionError === true;
        if (isExecutionFailure && testResult.errorMessage && testResult.errorMessage.trim().length > 0) {
            errorMessages.push(testResult.errorMessage.trim());
        }
        for (const oracle of testResult.oracleResults ?? []) {
            absorb(oracle.diagnostics);
        }
    }

    return {
        ErrorMessages: errorMessages,
        HttpStatusCodes: httpStatusCodes,
        AIErrorTypes: aiErrorTypes,
        ...(expectedModel ? { ExpectedModel: expectedModel } : {}),
        ...(actualModel ? { ActualModel: actualModel } : {}),
        ...(judgeError ? { JudgeError: judgeError } : {}),
        MalformedJudgeOutput: malformedJudgeOutput,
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
 * Computes the CLI exit code for `mj test benchmark`:
 * - `0`: pass, or regression when `shadowMode` is enabled
 * - `1`: test failure, skip-gate failure, or confirmed regression
 * - `2`: `inconclusive` infrastructure/provider/judge condition
 */
export function EvaluateBenchmarkExitCode(
    executionPassed: boolean,
    comparisonPassed: boolean,
    compareEnabled: boolean,
    skipGatePassed: boolean = true,
    shadowMode: boolean = false
): number {
    return ClassifyBenchmarkOutcome({
        ExecutionPassed: executionPassed,
        ComparisonPassed: comparisonPassed,
        CompareEnabled: compareEnabled,
        SkipGatePassed: skipGatePassed,
        ShadowMode: shadowMode,
    }).ExitCode;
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
        return formatMarkdownReport(comparison, execution);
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

function formatVerdictBadge(execution: BenchmarkExecutionSummary): string {
    if (execution.Verdict === 'inconclusive') {
        return ' [INCONCLUSIVE]';
    }
    if (execution.AdvisoryOnly) {
        return ' [ADVISORY]';
    }
    return '';
}

function formatMarkdownReport(
    comparison: PerfBaselineComparisonResult,
    execution: BenchmarkExecutionSummary
): string {
    const badge = formatVerdictBadge(execution);
    const lines = [
        `# Benchmark Run: ${execution.TargetName}${badge}`,
        ``,
        `- **Mode**: \`${execution.Mode}\` | **Run ID**: \`${execution.RunId}\` | **Status**: **${execution.Status}**`,
        `- **Tests**: ${execution.PassedTests}/${execution.TotalTests} passed (${execution.FailedTests} failed) in ${execution.DurationMs}ms`,
        `- **Baseline File**: \`${execution.BaselineFile}\`${execution.BaselineUpdated ? ' *(updated)*' : ''}`,
        `- **History File**: \`${execution.HistoryFile}\``,
    ];
    if (execution.Verdict) {
        lines.push(`- **Verdict**: \`${execution.Verdict}\`${execution.AdvisoryOnly ? ' (`[ADVISORY]` shadow mode)' : ''}`);
    }
    if (execution.InconclusiveReason) {
        lines.push(
            `- **Inconclusive Reason**: \`${execution.InconclusiveReason}\` | **Recommended Action**: \`${execution.RecommendedAction ?? 'retry-or-alert-ops'}\``
        );
    }
    if (execution.Calibration) {
        const cal = execution.Calibration;
        const excludedNote = formatExcludedRunsNote(cal);
        lines.push(
            `- **Variance Calibration**: n=${cal.SampleCount}, mean=${cal.Mean.toFixed(2)}, σ=${cal.StdDev.toFixed(2)}, range=[${cal.Min.toFixed(2)}, ${cal.Max.toFixed(2)}], median=${cal.Median.toFixed(2)}, maxDrop=${cal.MaxObservedDrop.toFixed(2)}, headlineFP=${(cal.HeadlineFalsePositiveRate * 100).toFixed(1)}%, criticalFP=${(cal.CriticalFalsePositiveRate * 100).toFixed(1)}%, ThresholdValidated=${cal.ThresholdValidated}${excludedNote}`
        );
    }
    lines.push(``, comparison.SummaryMarkdown);
    return lines.join('\n');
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
    const badge = formatVerdictBadge(execution);
    const lines: string[] = [
        '',
        `=== MJ Benchmark: ${execution.TargetName} (${execution.Mode})${badge} ===`,
        `  Run ID   : ${execution.RunId} | Status: ${execution.Status} (${execution.PassedTests}/${execution.TotalTests} passed, ${execution.DurationMs}ms)`,
        `  Baseline : ${execution.BaselineFile}${baselineStatusNote}`,
        `  History  : ${execution.HistoryFile}`,
    ];
    if (execution.Verdict === 'inconclusive') {
        lines.push(
            `  Verdict  : INCONCLUSIVE (${execution.InconclusiveReason ?? 'unknown'}) — recommended action: ${execution.RecommendedAction ?? 'retry-or-alert-ops'}`
        );
    } else if (execution.AdvisoryOnly) {
        lines.push('  Verdict  : [ADVISORY] regression reported in shadow mode (exit 0)');
    }
    if (execution.Calibration) {
        const cal = execution.Calibration;
        const excludedNote = formatExcludedRunsNote(cal);
        lines.push(
            `  Calib    : n=${cal.SampleCount}, mean=${cal.Mean.toFixed(2)}, σ=${cal.StdDev.toFixed(2)}, maxDrop=${cal.MaxObservedDrop.toFixed(2)}, headlineFP=${(cal.HeadlineFalsePositiveRate * 100).toFixed(1)}%, criticalFP=${(cal.CriticalFalsePositiveRate * 100).toFixed(1)}%, validated=${cal.ThresholdValidated}${excludedNote}`
        );
    }
    lines.push('', comparison.SummaryTable, '');
    return lines.join('\n');
}

function formatExcludedRunsNote(cal: BenchmarkVarianceCalibrationResult): string {
    const failed = cal.ExcludedFailedRuns ?? 0;
    const inconclusive = cal.ExcludedInconclusiveRuns ?? 0;
    if (failed === 0 && inconclusive === 0) {
        return '';
    }
    return `, excluded=${failed + inconclusive} (failed=${failed}, inconclusive=${inconclusive})`;
}
