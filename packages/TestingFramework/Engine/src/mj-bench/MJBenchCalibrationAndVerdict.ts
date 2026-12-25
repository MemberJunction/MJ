/**
 * @fileoverview Direct MJ Bench verdict classification (`pass` / `regression` / `inconclusive`),
 * structured provider/judge diagnostic extraction, empirical variance calibration (with
 * per-critical-target variance support), and calibration report persistence.
 * @module @memberjunction/testing-engine
 */

import fs from 'node:fs';
import path from 'node:path';
import { SafeJSONParse } from '@memberjunction/global';
import type {
    BenchmarkCalibrationReport,
    BenchmarkDiagnosticInfo,
    BenchmarkInconclusiveReason,
    BenchmarkVarianceCalibrationOptions,
    BenchmarkVarianceCalibrationResult,
    BenchmarkVerdict,
    TestRunResult,
    TestSuiteRunResult,
} from '@memberjunction/testing-engine-base';

/** Default headline score drop threshold (points on a 0–100 scale) for variance calibration. */
export const DEFAULT_HEADLINE_DROP_THRESHOLD = 3; // Default MJ Bench headline threshold

/** Default critical score drop threshold (points on a 0–100 scale) for variance calibration. */
export const DEFAULT_CRITICAL_DROP_THRESHOLD = 2; // Default MJ Bench Tier-1 critical threshold

/** Maximum empirical false-positive rate allowed before threshold validation fails. */
export const MAX_CALIBRATION_FALSE_POSITIVE_RATE = 0.05; // 5% FP ceiling required to validate thresholds

/** Minimum repeated identical-config runs required to validate variance thresholds (56 ordered pairs). */
export const MIN_CALIBRATION_SAMPLE_COUNT = 8; // 8 runs -> 56 ordered pairs to distinguish <=5% FP reliably

/** One-sided 95% normal quantile multiplier for difference of two i.i.d. runs (1.645 * sqrt(2)). */
const TWO_RUN_P95_SIGMA_MULTIPLIER = 2.33; // Normal 95% one-sided threshold for X_1 - X_2

/** One-sided 95% normal quantile multiplier for a single-run tail (1.645). */
const SINGLE_RUN_P95_SIGMA_MULTIPLIER = 1.645; // Normal 95% one-sided critical floor multiplier

/** Empirical percentile used to bound critical false-positive rate <= 5%. */
const EMPIRICAL_P95_QUANTILE = 0.95; // 95th percentile of ordered pairwise drops

/** Two-decimal rounding factor for calibration outputs. */
const CALIBRATION_ROUND_FACTOR = 100; // Standard 0.01 precision on 0..100 benchmark scale

/** Four-decimal rounding factor for false-positive rate outputs. */
const RATE_ROUND_FACTOR = 10_000; // Standard 0.0001 precision for rates

/** Number of git SHA characters embedded in calibration report filenames. */
const CALIBRATION_SHA_LENGTH = 7; // Short git SHA length matching canonical run filenames

/** Directory name under `mj-bench/` storing empirical variance calibration reports. */
export const MJ_BENCH_CALIBRATION_DIR_NAME = 'calibration';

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

/** Result of exporting a calibration report to disk. */
export interface ExportCalibrationReportResult {
    relativePath: string;
    absolutePath: string;
}

/** Filter options for {@link FindValidatedCalibrationReport}. */
export interface FindValidatedCalibrationOptions {
    ConfigSlug?: string;
    BenchmarkVersion?: string;
    HeadlineDropThreshold?: number;
    CriticalDropThreshold?: number;
}

const MISSING_CREDENTIALS_PATTERN =
    /(?:missing|unset|no|invalid\s+empty)\s+(?:vendor\s+)?(?:api[\s_-]?key|credentials)|api[\s_-]?key\s+(?:is\s+)?(?:missing|not\s+set|required|unset)|AI_VENDOR_API_KEY|credentials\s+(?:are\s+)?(?:missing|not\s+configured|unavailable)|no\s+valid\s+api\s+credentials(?:\/keys)?\s+(?:are\s+)?configured|no\s+credentials\s+found|no\s+api[\s_-]?keys?\s+found|no\s+suitable\s+model\s+found/i;
const AUTH_401_PATTERN =
    /(?:^|(?:error|failed):\s+)401(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+401\b|\bstatus(?:\s+code)?[\s:=]+401\b|\b401\s+Unauthorized\b|\bincorrect\s+api[\s_-]?key\s+provided\b|\binvalid[\s_-]+(?:x-)?api[\s_-]?key\b|\bapi[\s_-]?key\s+(?:not\s+valid|is\s+invalid|expired)\b|\bapi_key_(?:invalid|expired)\b|\bauthentication_error\b/i;
const RATE_LIMIT_429_PATTERN =
    /(?:^|(?:error|failed):\s+)429(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+429\b|\bstatus(?:\s+code)?[\s:=]+429\b|\b429\s+Too\s+Many\s+Requests\b|\btoo\s+many\s+requests\b|\brate[\s_-]?limit(?:ed|\s+exceeded|\s+reached|[\s_-]?error)\b|\bquota\s+exceeded\b|\bexceeded\s+(?:your\s+)?(?:current\s+)?quota\b/i;
const SERVER_5XX_PATTERN =
    /(?:^|(?:error|failed):\s+)5\d{2}(?:\s|$)|\bHTTP(?:\/\d(?:\.\d)?)?\s+5\d{2}\b|\bstatus(?:\s+code)?[\s:=]+5\d{2}\b|\b5\d{2}\s+(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout|Overloaded)\b|\boverloaded_error\b/i;
const NETWORK_TIMEOUT_PATTERN =
    /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b|fetch\s+failed|network\s+timeout|request\s+timed?\s+out|socket\s+hang\s+up|aborted\s+due\s+to\s+timeout/i;
const MALFORMED_JUDGE_PATTERN =
    /malformed\s+judge(?:\s+output)?|invalid\s+json\s+(?:from|in)\s+judge|unparseable\s+judge/i;
const JUDGE_ERROR_PATTERN = /judge\s+(?:execution\s+)?(?:error|failed|crashed|exception)/i;

function roundValue(value: number, factor: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * factor) / factor;
}

/**
 * Extracts typed diagnostic signals from {@link TestRunResult} and {@link OracleResult}
 * `diagnostics` fields ({@link BenchmarkDiagnosticInfo}).
 *
 * Model substitution is evaluated strictly within each individual diagnostic object
 * (never cross-pairing `ExpectedModel` from one test/oracle with `ActualModel` from another).
 * Text messages are collected strictly from errored or timed-out execution runs
 * (`status === 'Error' | 'Timeout'` or `diagnostics.IsExecutionError === true`).
 */
export function ExtractDiagnosticsFromTestResults(
    testResults: ReadonlyArray<TestRunResult>,
): BenchmarkRunDiagnostics {
    const errorMessages: string[] = [];
    const httpStatusCodes: number[] = [];
    const aiErrorTypes: string[] = [];
    let expectedModel: string | undefined;
    let actualModel: string | undefined;
    let judgeError: string | undefined;
    let malformedJudgeOutput = false;

    const absorb = (diag: BenchmarkDiagnosticInfo | undefined): void => {
        if (!diag) return;
        if (typeof diag.HttpStatusCode === 'number' && Number.isFinite(diag.HttpStatusCode)) {
            httpStatusCodes.push(diag.HttpStatusCode);
        }
        if (typeof diag.AIErrorType === 'string' && diag.AIErrorType.trim().length > 0) {
            aiErrorTypes.push(diag.AIErrorType.trim());
        }
        // Only record a model substitution pair when BOTH ExpectedModel and ActualModel
        // appear on the SAME diagnostic object and differ (prevents cross-test false pairing).
        if (!expectedModel && !actualModel) {
            const exp = typeof diag.ExpectedModel === 'string' ? diag.ExpectedModel.trim() : '';
            const act = typeof diag.ActualModel === 'string' ? diag.ActualModel.trim() : '';
            if (exp && act && exp.toLowerCase() !== act.toLowerCase()) {
                expectedModel = exp;
                actualModel = act;
            }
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
 * Extracts aggregated diagnostic signals across all test runs inside a list of suite results.
 */
export function ExtractDiagnosticsFromSuiteResults(
    suiteResults: ReadonlyArray<TestSuiteRunResult>,
): BenchmarkRunDiagnostics {
    const allTestResults = suiteResults.flatMap((suite) => suite.testResults ?? []);
    return ExtractDiagnosticsFromTestResults(allTestResults);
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
    >,
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    const modelMismatch = detectModelSubstitution(input.ExpectedModel, input.ActualModel);
    if (modelMismatch) return modelMismatch;

    if (input.MalformedJudgeOutput) {
        return { Reason: 'malformed-judge-output', Detail: 'Judge produced malformed output' };
    }
    if (input.JudgeError && input.JudgeError.trim().length > 0) {
        return { Reason: 'judge-error', Detail: input.JudgeError.trim() };
    }
    const aiErrorMatch = detectInconclusiveAIErrorType(input.AIErrorTypes ?? []);
    if (aiErrorMatch) return aiErrorMatch;

    const statusMatch = detectInconclusiveHttpStatus(input.HttpStatusCodes ?? []);
    if (statusMatch) return statusMatch;

    return detectInconclusiveErrorMessage(input.ErrorMessages ?? []);
}

function detectModelSubstitution(
    expectedModel: string | undefined,
    actualModel: string | undefined,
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
    errorTypes: readonly string[],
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
            case 'Overloaded':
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
    codes: readonly number[],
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
    messages: readonly string[],
): { Reason: BenchmarkInconclusiveReason; Detail: string } | undefined {
    for (const raw of messages) {
        const message = raw.trim();
        if (!message) continue;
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
    testResults: ReadonlyArray<TestRunResult>,
): BenchmarkOutcomeClassification | undefined {
    const failedTests = testResults.filter(
        (result) => result.status !== 'Passed' && result.status !== 'Skipped',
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
    input: BenchmarkOutcomeClassificationInput,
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
 * Classifies a standalone benchmark execution run (without baseline comparison) strictly
 * into `'pass'` or `'inconclusive'`. Individual benchmark tests scoring `< 100%` are normal
 * measurement data — regressions are determined solely by {@link CompareBenchmarkRuns}.
 *
 * A run is marked `'inconclusive'` whenever ANY test or oracle recorded an infrastructure,
 * provider, credential, model-substitution, or judge execution diagnostic.
 */
export function ClassifyStandaloneBenchRun(
    testResults: ReadonlyArray<TestRunResult>,
): { Verdict: 'pass' | 'inconclusive'; InconclusiveReason?: BenchmarkInconclusiveReason; Detail?: string } {
    for (const testResult of testResults) {
        const diag = ExtractDiagnosticsFromTestResults([testResult]);
        const inconclusive = DetectInconclusiveReason(diag);
        if (inconclusive) {
            return {
                Verdict: 'inconclusive',
                InconclusiveReason: inconclusive.Reason,
                Detail: inconclusive.Detail,
            };
        }
    }
    return { Verdict: 'pass' };
}

/**
 * Computes empirical variance calibration across N repeated identical-config benchmark scores.
 * Uses sample standard deviation (`n - 1` denominator for `n >= 2`), evaluates the pairwise
 * ordered false-positive rate `P(score_i - score_j >= threshold)` for `i !== j`, and — when
 * `options.CriticalTargetScoreSeries` is provided — computes `CriticalFalsePositiveRate` and
 * `RecommendedCriticalFloor` from per-critical-target run-to-run drops (`P(any critical target drops >= threshold)`).
 */
export function CalibrateBenchmarkVariance(
    scores: readonly number[],
    options: BenchmarkVarianceCalibrationOptions = {},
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
    const criticalSeries = (options.CriticalTargetScoreSeries ?? []).filter((series) => series.length >= 2);
    for (const series of criticalSeries) {
        for (const s of series) {
            if (!Number.isFinite(s)) {
                throw new Error(`Invalid critical target calibration score '${s}': all scores must be finite numbers.`);
            }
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
            RecommendedHeadlineFloor: headlineThreshold,
            RecommendedCriticalFloor: criticalThreshold,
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

    const headlineStats = computeHeadlinePairwiseStats(scores, headlineThreshold, criticalThreshold);
    const criticalStats =
        criticalSeries.length > 0
            ? computeCriticalTargetPairwiseStats(criticalSeries, criticalThreshold)
            : {
                  CriticalFpRate: headlineStats.CriticalFpRate,
                  P95CriticalDrop: headlineStats.P95OrderedDrop,
                  MaxTargetStdDev: stdDev,
              };

    const thresholdValidated =
        sampleCount >= MIN_CALIBRATION_SAMPLE_COUNT &&
        headlineStats.HeadlineFpRate <= MAX_CALIBRATION_FALSE_POSITIVE_RATE &&
        criticalStats.CriticalFpRate <= MAX_CALIBRATION_FALSE_POSITIVE_RATE;

    const recommendedHeadlineFloor =
        sampleCount >= 2
            ? roundValue(Math.max(TWO_RUN_P95_SIGMA_MULTIPLIER * stdDev, maxObservedDrop), CALIBRATION_ROUND_FACTOR)
            : headlineThreshold;
    const recommendedCriticalFloor =
        sampleCount >= 2
            ? roundValue(
                  Math.max(SINGLE_RUN_P95_SIGMA_MULTIPLIER * criticalStats.MaxTargetStdDev, criticalStats.P95CriticalDrop),
                  CALIBRATION_ROUND_FACTOR,
              )
            : criticalThreshold;

    return {
        SampleCount: sampleCount,
        Mean: roundValue(mean, CALIBRATION_ROUND_FACTOR),
        StdDev: roundValue(stdDev, CALIBRATION_ROUND_FACTOR),
        Min: roundValue(min, CALIBRATION_ROUND_FACTOR),
        Max: roundValue(max, CALIBRATION_ROUND_FACTOR),
        Median: roundValue(median, CALIBRATION_ROUND_FACTOR),
        MaxObservedDrop: roundValue(maxObservedDrop, CALIBRATION_ROUND_FACTOR),
        HeadlineDropThreshold: headlineThreshold,
        CriticalDropThreshold: criticalThreshold,
        HeadlineFalsePositiveRate: roundValue(headlineStats.HeadlineFpRate, RATE_ROUND_FACTOR),
        CriticalFalsePositiveRate: roundValue(criticalStats.CriticalFpRate, RATE_ROUND_FACTOR),
        RecommendedHeadlineFloor: recommendedHeadlineFloor,
        RecommendedCriticalFloor: recommendedCriticalFloor,
        ThresholdValidated: thresholdValidated,
        ...exclusionFields,
    };
}

function computeHeadlinePairwiseStats(
    scores: readonly number[],
    headlineThreshold: number,
    criticalThreshold: number,
): { HeadlineFpRate: number; CriticalFpRate: number; P95OrderedDrop: number } {
    const n = scores.length;
    if (n < 2) {
        return { HeadlineFpRate: 0, CriticalFpRate: 0, P95OrderedDrop: 0 };
    }
    const orderedDrops: number[] = [];
    let headlineFp = 0;
    let criticalFp = 0;
    for (let i = 0; i < n; i += 1) {
        for (let j = 0; j < n; j += 1) {
            if (i === j) continue;
            const drop = scores[i] - scores[j];
            orderedDrops.push(Math.max(0, drop));
            if (drop >= headlineThreshold) headlineFp += 1;
            if (drop >= criticalThreshold) criticalFp += 1;
        }
    }
    orderedDrops.sort((a, b) => a - b);
    const p95Idx = Math.min(
        orderedDrops.length - 1,
        Math.max(0, Math.ceil(EMPIRICAL_P95_QUANTILE * orderedDrops.length) - 1),
    );
    return {
        HeadlineFpRate: headlineFp / orderedDrops.length,
        CriticalFpRate: criticalFp / orderedDrops.length,
        P95OrderedDrop: orderedDrops[p95Idx] ?? 0,
    };
}

/**
 * Computes per-critical-target empirical false-positive rate: for each ordered pair of
 * runs `(i, j)` (`i !== j`), checks whether ANY critical target experienced a drop
 * `series[i] - series[j] >= criticalThreshold`.
 */
function computeCriticalTargetPairwiseStats(
    criticalSeries: ReadonlyArray<readonly number[]>,
    criticalThreshold: number,
): { CriticalFpRate: number; P95CriticalDrop: number; MaxTargetStdDev: number } {
    const runCount = Math.min(...criticalSeries.map((s) => s.length));
    if (runCount < 2) {
        return { CriticalFpRate: 0, P95CriticalDrop: 0, MaxTargetStdDev: 0 };
    }

    let maxTargetStdDev = 0;
    for (const series of criticalSeries) {
        const slice = series.slice(0, runCount);
        const mean = slice.reduce((acc, v) => acc + v, 0) / runCount;
        const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (runCount - 1);
        maxTargetStdDev = Math.max(maxTargetStdDev, Math.sqrt(variance));
    }

    const pairMaxDrops: number[] = [];
    let criticalFp = 0;
    for (let i = 0; i < runCount; i += 1) {
        for (let j = 0; j < runCount; j += 1) {
            if (i === j) continue;
            let worstDrop = 0;
            for (const series of criticalSeries) {
                const drop = series[i] - series[j];
                if (drop > worstDrop) worstDrop = drop;
            }
            pairMaxDrops.push(worstDrop);
            if (worstDrop >= criticalThreshold) {
                criticalFp += 1;
            }
        }
    }

    pairMaxDrops.sort((a, b) => a - b);
    const p95Idx = Math.min(
        pairMaxDrops.length - 1,
        Math.max(0, Math.ceil(EMPIRICAL_P95_QUANTILE * pairMaxDrops.length) - 1),
    );
    return {
        CriticalFpRate: criticalFp / pairMaxDrops.length,
        P95CriticalDrop: pairMaxDrops[p95Idx] ?? 0,
        MaxTargetStdDev: maxTargetStdDev,
    };
}

/**
 * Formats the canonical relative path for an empirical variance calibration report:
 * `mj-bench/calibration/<YYYY-MM-DD>_<config-slug>_<git-sha7>.json`.
 */
export function BuildCalibrationReportRelativePath(
    report: Pick<BenchmarkCalibrationReport, 'generatedAt' | 'configSlug' | 'gitSha'>,
): string {
    const datePart = report.generatedAt.slice(0, 10).replace(/[^0-9-]/g, '') || '1970-01-01';
    const rawSlug = report.configSlug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
    let start = 0;
    let end = rawSlug.length;
    while (start < end && rawSlug[start] === '-') start += 1;
    while (end > start && rawSlug[end - 1] === '-') end -= 1;
    const slug = rawSlug.slice(start, end) || 'unknown-config';
    const sha7 =
        report.gitSha
            .trim()
            .toLowerCase()
            .replace(/[^a-f0-9]/g, '')
            .slice(0, CALIBRATION_SHA_LENGTH) || '0000000';
    return path.posix.join('mj-bench', MJ_BENCH_CALIBRATION_DIR_NAME, `${datePart}_${slug}_${sha7}.json`);
}

/**
 * Atomically writes a {@link BenchmarkCalibrationReport} under `mj-bench/calibration/`.
 */
export function ExportCalibrationReport(
    repoRoot: string,
    report: BenchmarkCalibrationReport,
): ExportCalibrationReportResult {
    const relativePath = BuildCalibrationReportRelativePath(report);
    const absolutePath = path.join(repoRoot, relativePath);
    const dir = path.dirname(absolutePath);
    fs.mkdirSync(dir, { recursive: true });
    const tempPath = path.join(dir, `.${path.basename(absolutePath)}.${process.pid}.${Date.now()}.tmp`);
    try {
        const payload: BenchmarkCalibrationReport = {
            $schema: '../schema/calibration-report.schema.json',
            ...report,
        };
        fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tempPath, absolutePath);
    } catch (error) {
        if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
        }
        throw error;
    }
    return { relativePath, absolutePath };
}

/**
 * Scans `mj-bench/calibration/*.json` and returns the most recent report whose
 * `calibration.ThresholdValidated === true` and matches optional `configSlug`,
 * `benchmarkVersion`, and threshold constraints.
 */
export function FindValidatedCalibrationReport(
    repoRoot: string,
    configSlugOrOptions?: string | FindValidatedCalibrationOptions,
): BenchmarkCalibrationReport | null {
    const opts: FindValidatedCalibrationOptions =
        typeof configSlugOrOptions === 'string'
            ? { ConfigSlug: configSlugOrOptions }
            : (configSlugOrOptions ?? {});
    const calDir = path.join(repoRoot, 'mj-bench', MJ_BENCH_CALIBRATION_DIR_NAME);
    if (!fs.existsSync(calDir)) return null;
    const normalizedSlug = opts.ConfigSlug?.trim().toLowerCase();
    const files = fs
        .readdirSync(calDir)
        .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
        .sort();

    let latestValid: BenchmarkCalibrationReport | null = null;
    for (const file of files) {
        const parsed = SafeJSONParse<BenchmarkCalibrationReport>(
            fs.readFileSync(path.join(calDir, file), 'utf8'),
        );
        if (!parsed?.calibration?.ThresholdValidated || typeof parsed.configSlug !== 'string') continue;
        if (normalizedSlug && parsed.configSlug.trim().toLowerCase() !== normalizedSlug) continue;
        if (opts.BenchmarkVersion && parsed.benchmarkVersion !== opts.BenchmarkVersion) continue;
        if (
            opts.HeadlineDropThreshold !== undefined &&
            parsed.calibration.HeadlineDropThreshold !== opts.HeadlineDropThreshold
        ) {
            continue;
        }
        if (
            opts.CriticalDropThreshold !== undefined &&
            parsed.calibration.CriticalDropThreshold !== opts.CriticalDropThreshold
        ) {
            continue;
        }
        if (!latestValid || parsed.generatedAt.localeCompare(latestValid.generatedAt) >= 0) {
            latestValid = parsed;
        }
    }
    return latestValid;
}
