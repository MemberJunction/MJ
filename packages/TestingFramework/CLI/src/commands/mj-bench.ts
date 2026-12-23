/**
 * @fileoverview MJ Bench CLI command implementations (`mj test bench run|export|leaderboard|compare|calibrate`).
 * @module @memberjunction/testing-cli
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import {
    BuildBenchmarkConfigSlug,
    BuildBenchmarkRunRelativePath,
    CalibrateBenchmarkVariance,
    ClassifyStandaloneBenchRun,
    CompareBenchmarkRuns,
    ComputeBenchmarkIndices,
    DEFAULT_CRITICAL_DROP_THRESHOLD,
    DEFAULT_HEADLINE_DROP_THRESHOLD,
    ExportBenchmarkRun,
    MIN_CALIBRATION_SAMPLE_COUNT,
    ExportCalibrationReport,
    ExtractMJBenchTargetId,
    FindBaselineInLeaderboard,
    LoadBenchmarkConfigsIndex,
    LoadBenchmarkDefinition,
    MJ_BENCH_DIR_NAME,
    MJ_BENCH_SCHEMA_VERSION,
    RegenerateLeaderboards,
    TestEngine,
    VerifyBenchmarkConfigMatch,
    type TargetScoreInput,
    type TestSuiteRunResult,
} from '@memberjunction/testing-engine';
import {
    InferModelVendorAndFamily,
    ResolveBenchmarkConfigKind,
    type BenchmarkCalibrationReport,
    type BenchmarkComparison,
    type BenchmarkConfigKind,
    type BenchmarkDefinition,
    type BenchmarkInconclusiveReason,
    type BenchmarkRunArtifact,
    type BenchmarkTargetDefinition,
    type BenchmarkVerdict,
    type Leaderboard,
    type LeaderboardEntry,
    type RunContextDetails,
} from '@memberjunction/testing-engine-base';
import { CloseMJProvider, GetContextUser, GetMJProvider, InitializeMJProvider } from '../lib/mj-provider';
import { FlushAndExit } from '../utils/flush-and-exit';

/** Default trials per target when `--k` is omitted. */
export const DEFAULT_MJ_BENCH_K_TRIALS = 3; // Matches standard MJ Bench pass^3 reliability protocol

/** Default repeated run count when `mj test bench calibrate` omits `--runs`. */
export const DEFAULT_MJ_BENCH_CALIBRATE_RUNS = 8; // Matches MIN_CALIBRATION_SAMPLE_COUNT (56 ordered pairs)

/** Default relative path to the immutable v1.0 benchmark definition manifest. */
export const DEFAULT_MJ_BENCH_DEFINITION = path.join(MJ_BENCH_DIR_NAME, 'definitions', 'mj-bench-v1.0.json');

/** Default suite prefix used to discover MJ Bench suites in the database. */
export const DEFAULT_MJ_BENCH_SUITE_PREFIX = 'MJ Bench';

/** Options for `mj test bench run`. */
export interface MJBenchRunOptions {
    Configs?: string;
    Models?: string;
    Families?: string;
    K: number;
    Definition?: string;
    OutputDir?: string;
    DryRun?: boolean;
    TimeoutMs?: number;
    MaxCostUsd?: number;
    SuitePrefix?: string;
    JudgeConfig?: string;
    SkipExport?: boolean;
    SkipLeaderboard?: boolean;
    ManifestPath?: string;
    MjVersion?: string;
    GitSha?: string;
    CalibrateRuns?: number;
    Advisory?: boolean;
}

/** Options for `mj test bench export`. */
export interface MJBenchExportOptions {
    Definition?: string;
    OutputDir?: string;
    MjVersion?: string;
    SuiteRunIds?: string[];
    SkipLeaderboard?: boolean;
    Force?: boolean;
}

/** Options for `mj test bench leaderboard`. */
export interface MJBenchLeaderboardOptions {
    OutputDir?: string;
    Format?: 'table' | 'json';
    IncludePartial?: boolean;
    IncludeInconclusive?: boolean;
}

/** Options for `mj test bench compare`. */
export interface MJBenchCompareOptions {
    Baseline: string;
    Candidate: string;
    Definition?: string;
    ConfigSlug?: string;
    Format?: 'text' | 'json';
    Advisory?: boolean;
    /** When true, returns pass (exit 0, baselineMissing: true) if the candidate slug is not yet in a baseline leaderboard. */
    AllowMissingBaseline?: boolean;
}

/** Options for `mj test bench calibrate`. */
export interface MJBenchCalibrateOptions {
    Config?: string;
    Model?: string;
    Family?: string;
    Runs?: number;
    K?: number;
    Artifacts?: string[];
    FromDir?: string;
    ConfigSlug?: string;
    Definition?: string;
    OutputDir?: string;
    SuitePrefix?: string;
    JudgeConfig?: string;
    DryRun?: boolean;
    TimeoutMs?: number;
    MaxCostUsd?: number;
    Format?: 'text' | 'json';
    SkipExport?: boolean;
    MjVersion?: string;
    GitSha?: string;
}

/** How a test run was matched to a benchmark definition target. */
export type BenchmarkTargetMatchSource = 'explicit-id' | 'suite-name' | 'name-exact' | 'name-boundary';

/** Structured match result from {@link MatchBenchmarkTargetWithSource}. */
export interface BenchmarkTargetMatch {
    Target: BenchmarkTargetDefinition;
    Source: BenchmarkTargetMatchSource;
}

/** Structured result of mapping test suite results onto benchmark definition targets. */
export interface BuildTargetScoresResult {
    TargetScores: TargetScoreInput[];
    UnmatchedTests: string[];
    IncompleteTargets: string[];
    NameFallbackWarnings: string[];
}

interface AIConfigRow {
    ID: string;
    Name: string;
    Status: string | null;
}

interface AIModelRow {
    ID: string;
    Name: string;
    APIName: string | null;
    IsActive: boolean | null;
}

interface AIConfigParamRow {
    ConfigurationID: string;
    Name: string;
    Value: string | null;
}

interface DeclaredConfigMeta {
    primaryModels: string[];
    fallbackModels: string[];
    decisionModels: string[];
    configKind?: BenchmarkConfigKind;
    vendor?: string;
    modelFamily?: string;
}

interface ResolvedBenchTarget {
    kind: BenchmarkConfigKind;
    slug: string;
    displayName: string;
    aiConfigurationId?: string;
    aiConfigurationName: string;
    modelOverrideId?: string;
    modelOverrideName?: string;
    expectedModels?: string[];
    vendor?: string;
    modelFamily?: string;
}

interface SuiteRunRow {
    ID: string;
    SuiteID: string;
    Suite: string | null;
    StartedAt: string | Date | null;
    RunContextDetails: string | null;
    Status: string | null;
    SkippedTests: number | null;
}

interface TestRunRow {
    ID: string;
    TestID: string | null;
    TestSuiteRunID: string | null;
    Test: string | null;
    Status: string | null;
    Score: number | null;
    DurationSeconds: number | null;
    CostUSD: number | null;
    TargetType: string | null;
}

interface TestMetadataRow {
    ID: string;
    Configuration: string | null;
    Tags: string | null;
}

interface JudgeTelemetryResult {
    resolvedJudgeModels: string[];
    judgeModelWarnings: string[];
}

interface TrialRecord {
    testKey: string;
    score: number;
    passed: boolean;
    durationMs: number;
    cost: number;
    runId: string;
}

/**
 * Parses a comma-separated list of configuration names or slugs, trimming blanks
 * while preserving order and de-duplicating case-insensitively.
 */
export function ParseBenchConfigList(raw: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(trimmed);
    }
    return out;
}

/**
 * Combines repeatable flag arrays and comma-separated strings into a deduplicated ordered list.
 */
export function ParseBenchTargetList(
    commaSeparated?: string,
    repeated?: readonly string[],
): string[] {
    const combined: string[] = [];
    if (commaSeparated?.trim()) {
        combined.push(...ParseBenchConfigList(commaSeparated));
    }
    for (const entry of repeated ?? []) {
        combined.push(...ParseBenchConfigList(entry));
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of combined) {
        const key = item.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

/**
 * Resolves the root directory containing `mj-bench/`, defaulting to `process.cwd()`.
 */
export function ResolveBenchRepoRoot(explicitOutputDir?: string): string {
    if (!explicitOutputDir) return process.cwd();
    const resolved = path.resolve(explicitOutputDir);
    if (path.basename(resolved) === MJ_BENCH_DIR_NAME) {
        return path.dirname(resolved);
    }
    return resolved;
}

/**
 * Resolves the current git commit SHA (falls back to `'0000000'` when git is unavailable).
 */
export function ResolveBenchGitSha(): string {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '0000000';
    }
}

/**
 * Reads the repository MJ version from root `package.json` when present.
 */
export function ResolveBenchMjVersion(repoRoot: string, override?: string): string {
    if (override?.trim()) return override.trim();
    const pkgPath = path.join(repoRoot, 'package.json');
    if (fs.existsSync(pkgPath)) {
        const parsed = SafeJSONParse<{ version?: string }>(fs.readFileSync(pkgPath, 'utf8'));
        if (parsed?.version) return parsed.version;
    }
    return '0.0.0';
}

function percentile(values: readonly number[], pct: number): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return sorted[idx];
}

function escapeRegExp(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWordBoundary(haystack: string, needle: string): boolean {
    if (!needle) return false;
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`, 'i');
    return pattern.test(haystack);
}

function computeSingleTestPassK(passed: number, executed: number, k: number): number {
    if (executed < k || passed < k || k <= 0) return 0;
    let ratio = 1;
    for (let i = 0; i < k; i++) {
        ratio *= (passed - i) / (executed - i);
    }
    return ratio * 100;
}

/**
 * Derives the effective `kTrials` count from actual executed non-skipped trials per test
 * (using the mode; breaking ties in favor of the larger count).
 */
export function DeriveKTrialCount(suiteResults: readonly TestSuiteRunResult[]): number {
    const countsByTest = new Map<string, number>();
    for (const suite of suiteResults) {
        for (const tr of suite.testResults) {
            if (tr.status === 'Skipped') continue;
            const key = `${tr.testId || tr.testName.trim().toLowerCase()}`;
            countsByTest.set(key, (countsByTest.get(key) ?? 0) + 1);
        }
    }
    if (countsByTest.size === 0) return 1;

    const frequency = new Map<number, number>();
    for (const count of countsByTest.values()) {
        frequency.set(count, (frequency.get(count) ?? 0) + 1);
    }

    let bestK = 1;
    let bestFreq = 0;
    for (const [k, freq] of frequency) {
        if (freq > bestFreq || (freq === bestFreq && k > bestK)) {
            bestK = k;
            bestFreq = freq;
        }
    }
    return Math.max(1, bestK);
}

/**
 * Resolves a test run result to a benchmark target with strict priority and reports how it matched.
 */
export function MatchBenchmarkTargetWithSource(
    testName: string,
    suiteName: string,
    targets: readonly BenchmarkTargetDefinition[],
    explicitTargetId?: string,
): BenchmarkTargetMatch | undefined {
    const normalizedExplicit = explicitTargetId?.trim().toLowerCase();
    if (normalizedExplicit) {
        const byId = targets.find((t) => t.id.trim().toLowerCase() === normalizedExplicit);
        if (byId) return { Target: byId, Source: 'explicit-id' };
    }

    const normalizedSuite = suiteName.trim().toLowerCase();
    if (normalizedSuite) {
        const bySuite = targets.find((t) => t.suiteName && t.suiteName.trim().toLowerCase() === normalizedSuite);
        if (bySuite) return { Target: bySuite, Source: 'suite-name' };
    }

    const normalizedTest = testName.trim().toLowerCase();
    if (!normalizedTest) return undefined;

    const exact = targets.find(
        (t) =>
            t.id.trim().toLowerCase() === normalizedTest ||
            t.name.trim().toLowerCase() === normalizedTest,
    );
    if (exact) return { Target: exact, Source: 'name-exact' };

    let best: BenchmarkTargetDefinition | undefined;
    let bestLength = 0;
    for (const target of targets) {
        const candidateName = target.name.trim().toLowerCase();
        if (candidateName.length > bestLength && matchesWordBoundary(normalizedTest, candidateName)) {
            best = target;
            bestLength = candidateName.length;
        }
    }
    return best ? { Target: best, Source: 'name-boundary' } : undefined;
}

/**
 * Resolves a test run result to a benchmark target with strict priority.
 */
export function MatchBenchmarkTarget(
    testName: string,
    suiteName: string,
    targets: readonly BenchmarkTargetDefinition[],
    explicitTargetId?: string,
): BenchmarkTargetDefinition | undefined {
    return MatchBenchmarkTargetWithSource(testName, suiteName, targets, explicitTargetId)?.Target;
}

/**
 * Maps suite run results into normalized per-target scores aligned with the benchmark definition.
 */
export function BuildTargetScoresFromSuiteResults(
    definition: BenchmarkDefinition,
    suiteResults: readonly TestSuiteRunResult[],
    requiredK: number = 1,
): BuildTargetScoresResult {
    const k = Math.max(1, Math.floor(requiredK));
    const allTargets = definition.pillars.flatMap((p) => p.targets);
    const targetTestKeys = new Map<string, Set<string>>();
    const grouped = new Map<string, TrialRecord[]>();
    const unmatchedSet = new Set<string>();
    const fallbackWarningSet = new Set<string>();

    for (const suite of suiteResults) {
        for (const tr of suite.testResults) {
            const match = MatchBenchmarkTargetWithSource(
                tr.testName,
                suite.suiteName,
                allTargets,
                tr.mjBenchTargetId,
            );
            if (!match) {
                if (tr.status !== 'Skipped' && tr.testName.trim()) {
                    unmatchedSet.add(tr.testName.trim());
                }
                continue;
            }
            const matchedTarget = match.Target;
            if (match.Source === 'name-exact' || match.Source === 'name-boundary') {
                fallbackWarningSet.add(
                    `Test '${tr.testName}' matched target '${matchedTarget.id}' via ${match.Source} fallback; set Configuration.mjBenchTargetId, Tag 'mj-bench:${matchedTarget.id}', or canonical suiteName.`,
                );
            }

            const testKey = tr.testId?.trim() || tr.testName.trim().toLowerCase();
            const registeredKeys = targetTestKeys.get(matchedTarget.id) ?? new Set<string>();
            registeredKeys.add(testKey);
            targetTestKeys.set(matchedTarget.id, registeredKeys);

            if (tr.status === 'Skipped') continue;

            const list = grouped.get(matchedTarget.id) ?? [];
            list.push({
                testKey,
                score: tr.score * 100,
                passed: tr.status === 'Passed',
                durationMs: tr.durationMs,
                cost: tr.totalCost,
                runId: tr.testRunId,
            });
            grouped.set(matchedTarget.id, list);
        }
    }

    const targetScores: TargetScoreInput[] = [];
    const incompleteTargets: string[] = [];

    for (const [targetId, registeredKeys] of targetTestKeys) {
        const trials = grouped.get(targetId) ?? [];
        const byTest = new Map<string, TrialRecord[]>();
        for (const trial of trials) {
            const list = byTest.get(trial.testKey) ?? [];
            list.push(trial);
            byTest.set(trial.testKey, list);
        }

        let incomplete = false;
        const perTestPassK: number[] = [];
        for (const testKey of registeredKeys) {
            const testTrials = byTest.get(testKey) ?? [];
            if (testTrials.length < k) {
                incomplete = true;
                perTestPassK.push(0);
            } else {
                const testPassed = testTrials.filter((t) => t.passed).length;
                perTestPassK.push(computeSingleTestPassK(testPassed, testTrials.length, k));
            }
        }
        if (incomplete) {
            incompleteTargets.push(targetId);
        }

        const avgScore = trials.length > 0 ? trials.reduce((acc, t) => acc + t.score, 0) / trials.length : 0;
        const avgPassK = perTestPassK.length > 0
            ? perTestPassK.reduce((acc, v) => acc + v, 0) / perTestPassK.length
            : 0;
        const passedCount = trials.filter((t) => t.passed).length;
        const durations = trials.map((t) => t.durationMs);

        targetScores.push({
            targetId,
            score: avgScore,
            passK: avgPassK,
            latencyP50Ms: percentile(durations, 50),
            latencyP95Ms: percentile(durations, 95),
            totalCostUsd: trials.reduce((acc, t) => acc + t.cost, 0),
            trialsExecuted: trials.length,
            trialsPassed: passedCount,
            ...(incomplete ? { incomplete: true } : {}),
            testRunIds: trials.map((t) => t.runId),
        });
    }

    return {
        TargetScores: targetScores,
        UnmatchedTests: [...unmatchedSet].sort((a, b) => a.localeCompare(b)),
        IncompleteTargets: incompleteTargets,
        NameFallbackWarnings: [...fallbackWarningSet].sort((a, b) => a.localeCompare(b)),
    };
}

function formatConfigKindShort(kind?: BenchmarkConfigKind): string {
    switch (kind) {
        case 'single-model':
            return 'Single';
        case 'model-family':
            return 'Family';
        case 'blended-config':
        default:
            return 'Blended';
    }
}

/**
 * Formats an MJ Bench leaderboard into a crisp monospaced table.
 */
export function FormatLeaderboardTable(leaderboard: Leaderboard): string {
    if (leaderboard.entries.length === 0) {
        return `MJ Bench Leaderboard v${leaderboard.version} — no benchmark runs recorded yet.`;
    }
    const header = [
        'Rank'.padEnd(5),
        'Config'.padEnd(28),
        'Kind'.padEnd(8),
        'Vendor'.padEnd(13),
        'MJ Ver'.padEnd(12),
        'Intel'.padStart(7),
        'Pass^k'.padStart(8),
        'p50ms'.padStart(8),
        'p95ms'.padStart(8),
        'Cost'.padStart(9),
        'Value'.padStart(7),
        'Pareto',
    ].join(' ');
    const divider = '-'.repeat(header.length);
    const rows = leaderboard.entries.map((entry) => {
        const verdictSuffix = entry.verdict === 'inconclusive' ? ' [INCONCLUSIVE]' : '';
        return [
            String(entry.rank).padEnd(5),
            entry.aiConfigurationName.slice(0, 27).padEnd(28),
            formatConfigKindShort(entry.configKind).padEnd(8),
            (entry.vendor ?? '—').slice(0, 12).padEnd(13),
            entry.mjVersion.slice(0, 11).padEnd(12),
            entry.intelligenceIndex.toFixed(1).padStart(7),
            `${entry.reliabilityPassK.toFixed(1)}%`.padStart(8),
            Math.round(entry.latencyP50Ms).toString().padStart(8),
            Math.round(entry.latencyP95Ms).toString().padStart(8),
            `$${entry.totalCostUsd.toFixed(3)}`.padStart(9),
            entry.valueScore.toFixed(1).padStart(7),
            `${entry.paretoOptimal ? '★ #1' : `#${entry.paretoRank}`}${verdictSuffix}`,
        ].join(' ');
    });
    return [header, divider, ...rows].join('\n');
}

/**
 * Formats a benchmark regression comparison result for CLI output.
 */
export function FormatComparisonReport(comparison: BenchmarkComparison): string {
    let status: string;
    if (comparison.baselineMissing) {
        status = 'NEW (no baseline)';
    } else if (comparison.verdict === 'inconclusive') {
        status = `INCONCLUSIVE (${comparison.inconclusiveReason ?? 'unknown'})`;
    } else if (comparison.advisoryOnly) {
        status = 'ADVISORY REGRESSION (shadow mode, exit 0)';
    } else if (comparison.passed) {
        status = 'PASS';
    } else {
        status = 'FAIL';
    }
    const sign = comparison.headlineDeltaPoints >= 0 ? '+' : '';
    const lines = [
        `MJ Bench Compare: ${status}`,
        `  Verdict:   ${comparison.verdict} (exit ${comparison.exitCode})`,
        `  Baseline:  ${comparison.baselineLabel} (${comparison.baselineIntelligenceIndex.toFixed(2)})`,
        `  Candidate: ${comparison.candidateLabel} (${comparison.candidateIntelligenceIndex.toFixed(2)})`,
        `  Delta:     ${sign}${comparison.headlineDeltaPoints.toFixed(2)} pts (max drop: ${comparison.maxHeadlineDropPoints} pts)`,
        `  Tier-1 Critical Regressions: ${comparison.tier1CriticalRegressions.length}${comparison.maxCriticalDropPoints !== undefined ? ` (tolerance: ${comparison.maxCriticalDropPoints} pts)` : ''}`,
    ];
    if (comparison.verdict === 'inconclusive') {
        lines.push(
            `  Inconclusive Reason: ${comparison.inconclusiveReason ?? 'unknown'} — recommended action: ${comparison.recommendedAction ?? 'retry-or-alert-ops'}`,
        );
    }
    if (comparison.missingTargets && comparison.missingTargets.length > 0) {
        lines.push(`  Missing Targets: ${comparison.missingTargets.join(', ')}`);
    }
    if (comparison.failureReasons.length > 0) {
        lines.push('  Failures:');
        for (const reason of comparison.failureReasons) {
            lines.push(`    - ${reason}`);
        }
    }
    return lines.join('\n');
}

/**
 * Formats an empirical variance calibration report for CLI output.
 */
export function FormatCalibrationReport(report: BenchmarkCalibrationReport): string {
    const cal = report.calibration;
    const status = cal.ThresholdValidated ? 'VALIDATED' : 'NOT VALIDATED (stay in --advisory shadow mode)';
    const lines = [
        `MJ Bench Empirical Variance Calibration: ${status}`,
        `  Target:            ${report.aiConfigurationName} (${report.configSlug})`,
        `  Sample Count:      ${cal.SampleCount} (excluded failed=${cal.ExcludedFailedRuns ?? 0}, inconclusive=${cal.ExcludedInconclusiveRuns ?? 0})`,
        `  Mean ± StdDev (σ): ${cal.Mean.toFixed(2)} ± ${cal.StdDev.toFixed(2)}`,
        `  Range / Median:    [${cal.Min.toFixed(2)}, ${cal.Max.toFixed(2)}] (median ${cal.Median.toFixed(2)})`,
        `  Max Observed Drop: ${cal.MaxObservedDrop.toFixed(2)} pts`,
        `  Headline FP Rate:  ${(cal.HeadlineFalsePositiveRate * 100).toFixed(1)}% (threshold=${cal.HeadlineDropThreshold} pts, recommended floor=${cal.RecommendedHeadlineFloor.toFixed(2)} pts)`,
        `  Critical FP Rate:  ${(cal.CriticalFalsePositiveRate * 100).toFixed(1)}% (threshold=${cal.CriticalDropThreshold} pts, recommended floor=${cal.RecommendedCriticalFloor.toFixed(2)} pts)`,
        `  ThresholdValid:    ${cal.ThresholdValidated}`,
    ];
    return lines.join('\n');
}

/**
 * Loads either a `BenchmarkRunArtifact` or a `Leaderboard` entry from a JSON file path.
 * Never falls back to an unrelated configuration when `configSlug` is not found in a leaderboard.
 */
export function LoadComparableRun(
    filePath: string,
    configSlug?: string,
): BenchmarkRunArtifact | LeaderboardEntry {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8')) as
        | BenchmarkRunArtifact
        | Leaderboard;
    if ('entries' in parsed) {
        if (parsed.entries.length === 0) {
            throw new Error(`Leaderboard '${filePath}' contains no entries to compare against.`);
        }
        const slug = configSlug?.trim() ?? '';
        if (!slug) {
            throw new Error(`No baseline found for config '': specify --config-slug when comparing against a leaderboard.`);
        }
        const entry = FindBaselineInLeaderboard(parsed, slug);
        if (!entry) {
            throw new Error(`No baseline found for config '${slug}' in '${filePath}'.`);
        }
        return entry;
    }
    return parsed;
}

function collectCriticalTargetIds(definition: BenchmarkDefinition): string[] {
    const ids: string[] = [];
    for (const pillar of definition.pillars) {
        for (const target of pillar.targets) {
            if (target.critical) {
                ids.push(target.id);
            }
        }
    }
    return ids;
}

function parseModelNameArray(raw: string | null): string[] {
    if (!raw) return [];
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function parseStringParam(raw: string | null): string | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        const parsed = SafeJSONParse<unknown>(trimmed);
        if (typeof parsed === 'string' && parsed.trim()) return parsed.trim();
    }
    return trimmed;
}

function parseConfigKindParam(raw: string | null): BenchmarkConfigKind | undefined {
    const parsed = parseStringParam(raw);
    if (parsed === 'single-model' || parsed === 'model-family' || parsed === 'blended-config') {
        return parsed;
    }
    return undefined;
}

function normalizeFamilyQuery(rawFamily: string): string {
    const trimmed = rawFamily.trim();
    if (/^family:/i.test(trimmed) || /^family-/i.test(trimmed)) {
        return trimmed;
    }
    return `Family: ${trimmed}`;
}

function collectJsonArtifactsFromDir(dirPath: string): string[] {
    if (!fs.existsSync(dirPath)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectJsonArtifactsFromDir(full));
        } else if (entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')) {
            results.push(full);
        }
    }
    return results.sort();
}

/**
 * Orchestrates `mj test bench run|export|leaderboard|compare|calibrate`.
 */
export class MJBenchCommand {
    /**
     * Executes an MJ Bench matrix run across any combination of AI Configurations (`--configs`),
     * Model Family presets (`--family`), and direct single-model overrides (`--model` / `--models`).
     */
    public async Run(options: MJBenchRunOptions): Promise<void> {
        const res = await this.executeRunMatrix(options, true);
        if (!options.DryRun) {
            await FlushAndExit(res.ExitCode);
        }
    }

    private async executeRunMatrix(
        options: MJBenchRunOptions,
        printCalibrationSummary: boolean,
    ): Promise<{ WrittenArtifacts: string[]; CalibrationReports: BenchmarkCalibrationReport[]; ExitCode: 0 | 1 | 2 }> {
        const repoRoot = ResolveBenchRepoRoot(options.OutputDir);
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);

        const configNames = ParseBenchConfigList(options.Configs ?? '');
        const familyNames = ParseBenchConfigList(options.Families ?? '').map(normalizeFamilyQuery);
        const modelNames = ParseBenchConfigList(options.Models ?? '');
        const allConfigQueries = [...configNames, ...familyNames];

        if (allConfigQueries.length === 0 && modelNames.length === 0) {
            throw new Error('At least one target must be supplied via --configs, --family, or --model/--models.');
        }
        if (options.CalibrateRuns !== undefined && (!Number.isInteger(options.CalibrateRuns) || options.CalibrateRuns < 1)) {
            throw new Error(`Invalid --calibrate value '${String(options.CalibrateRuns)}': expected an integer >= 1.`);
        }
        if (options.CalibrateRuns !== undefined && options.CalibrateRuns < MIN_CALIBRATION_SAMPLE_COUNT) {
            console.warn(
                `[MJ Bench WARNING] --calibrate ${options.CalibrateRuns} is below MIN_CALIBRATION_SAMPLE_COUNT=${MIN_CALIBRATION_SAMPLE_COUNT}; ThresholdValidated will remain false until at least ${MIN_CALIBRATION_SAMPLE_COUNT} runs are collected.`,
            );
        }

        const mjVersion = ResolveBenchMjVersion(repoRoot, options.MjVersion);
        const gitSha = options.GitSha?.trim() || ResolveBenchGitSha();
        const suitePrefix = options.SuitePrefix ?? DEFAULT_MJ_BENCH_SUITE_PREFIX;
        const repeatRuns = options.CalibrateRuns ?? 1;
        const isCalibrationMode = options.CalibrateRuns !== undefined && options.CalibrateRuns >= 1;

        if (options.DryRun) {
            console.log(
                this.formatDryRunPlan(
                    definition,
                    allConfigQueries,
                    modelNames,
                    options.K,
                    mjVersion,
                    gitSha,
                    suitePrefix,
                    options,
                ),
            );
            return { WrittenArtifacts: [], CalibrationReports: [], ExitCode: 0 };
        }

        await InitializeMJProvider();
        const writtenArtifacts: string[] = [];
        const calibrationReports: BenchmarkCalibrationReport[] = [];
        let sawInconclusive = false;
        try {
            const user = await GetContextUser();
            const engine = TestEngine.Instance;
            await engine.Config(false, user);

            const targets: ResolvedBenchTarget[] = [];
            const declaredModelsByConfig = new Map<string, DeclaredConfigMeta>();

            if (allConfigQueries.length > 0) {
                const resolvedConfigs = await this.resolveAIConfigurations(allConfigQueries, repoRoot, user);
                const loadedMeta = await this.loadDeclaredModelsByConfig(
                    resolvedConfigs.map((c) => c.ID),
                    user,
                );
                for (const [k, v] of loadedMeta) {
                    declaredModelsByConfig.set(k, v);
                }
                const index = this.tryLoadConfigsIndex(repoRoot);
                for (const cfg of resolvedConfigs) {
                    const meta = declaredModelsByConfig.get(cfg.ID.toLowerCase());
                    const indexEntry = index?.configs.find(
                        (c) => c.aiConfigurationName.toLowerCase() === cfg.Name.toLowerCase(),
                    );
                    const inferred = InferModelVendorAndFamily(meta?.primaryModels, cfg.Name);
                    const vendor = meta?.vendor ?? indexEntry?.vendor ?? inferred.Vendor;
                    const modelFamily = meta?.modelFamily ?? indexEntry?.modelFamily ?? inferred.ModelFamily;
                    const slug = indexEntry?.slug ?? BuildBenchmarkConfigSlug(cfg.Name);
                    const kind = ResolveBenchmarkConfigKind(meta?.configKind ?? indexEntry?.configKind, {
                        ConfigName: cfg.Name,
                        ConfigSlug: slug,
                        ModelsUsed: meta?.primaryModels,
                        Vendor: vendor,
                    });
                    targets.push({
                        kind,
                        slug,
                        displayName: cfg.Name,
                        aiConfigurationId: cfg.ID,
                        aiConfigurationName: cfg.Name,
                        vendor,
                        modelFamily,
                    });
                }
            }

            if (modelNames.length > 0) {
                const resolvedModels = await this.resolveAIModels(modelNames, user);
                for (const model of resolvedModels) {
                    const candidateNames = [model.Name, ...(model.APIName ? [model.APIName] : [])];
                    const inferred = InferModelVendorAndFamily(candidateNames, model.Name);
                    targets.push({
                        kind: 'single-model',
                        slug: `model-${BuildBenchmarkConfigSlug(model.Name)}`,
                        displayName: model.Name,
                        aiConfigurationName: model.Name,
                        modelOverrideId: model.ID,
                        modelOverrideName: model.Name,
                        expectedModels: candidateNames,
                        vendor: inferred.Vendor,
                        modelFamily: inferred.ModelFamily,
                    });
                }
            }

            const judgeConfig = await this.resolveJudgeConfiguration(
                options.JudgeConfig,
                definition.judgeConfigName,
                user,
            );
            const matchingSuites = engine.TestSuites.filter((s) =>
                s.Name.toLowerCase().startsWith(suitePrefix.toLowerCase()),
            );
            if (matchingSuites.length === 0) {
                throw new Error(`No test suites found matching prefix '${suitePrefix}'.`);
            }

            const baseBenchmarkRunId = `mjb-${Date.now()}`;

            for (const target of targets) {
                const calibrationScores: number[] = [];
                const criticalTargetScoresById = new Map<string, number[]>();
                const calibrationArtifacts: string[] = [];
                let excludedFailedRuns = 0;
                let excludedInconclusiveRuns = 0;

                for (let iter = 0; iter < repeatRuns; iter++) {
                    const benchmarkRunId = repeatRuns > 1 ? `${baseBenchmarkRunId}-r${iter + 1}` : baseBenchmarkRunId;
                    const suiteResults: TestSuiteRunResult[] = [];
                    for (const suite of matchingSuites) {
                        const result = await engine.RunSuite(
                            suite.ID,
                            {
                                ...(target.aiConfigurationId ? { aiConfigurationId: target.aiConfigurationId } : {}),
                                aiConfigurationName: target.aiConfigurationName,
                                ...(target.modelOverrideId
                                    ? {
                                          modelOverrideId: target.modelOverrideId,
                                          modelOverrideName: target.modelOverrideName,
                                      }
                                    : {}),
                                configKind: target.kind,
                                ...(target.vendor ? { vendor: target.vendor } : {}),
                                ...(target.modelFamily ? { modelFamily: target.modelFamily } : {}),
                                judgeConfigurationId: judgeConfig.ID,
                                judgeConfigurationName: judgeConfig.Name,
                                mjVersion,
                                gitSha,
                                benchmarkRunId,
                                repeatCountOverride: options.K,
                                budgetCapUSD: options.MaxCostUsd,
                                passAtKValues: [1, options.K],
                                configOverride: options.TimeoutMs ? { maxExecutionTimeMs: options.TimeoutMs } : undefined,
                            },
                            user,
                        );
                        suiteResults.push(result);
                    }

                    const mapped = BuildTargetScoresFromSuiteResults(definition, suiteResults, options.K);
                    const computed = ComputeBenchmarkIndices(definition, mapped.TargetScores);
                    const resolvedModels = [
                        ...new Set(
                            suiteResults.flatMap((s) => s.resolvedModels ?? []).map((m) => m.trim()).filter(Boolean),
                        ),
                    ];
                    const resolvedDecisionModels = [
                        ...new Set(
                            suiteResults.flatMap((s) => s.resolvedDecisionModels ?? []).map((m) => m.trim()).filter(Boolean),
                        ),
                    ];
                    const declared = target.aiConfigurationId
                        ? declaredModelsByConfig.get(target.aiConfigurationId.toLowerCase())
                        : undefined;
                    const verification = VerifyBenchmarkConfigMatch({
                        aiConfigurationName: target.displayName,
                        primaryModels: target.expectedModels ?? declared?.primaryModels,
                        fallbackModels: declared?.fallbackModels,
                        decisionModels: declared?.decisionModels,
                        resolvedModels,
                        resolvedDecisionModels,
                    });
                    const judgeTelemetry = await this.collectJudgeTelemetry(suiteResults, user);

                    const allTestResults = suiteResults.flatMap((s) => s.testResults ?? []);
                    const standaloneOutcome = ClassifyStandaloneBenchRun(allTestResults);

                    let runVerdict: BenchmarkVerdict = standaloneOutcome.Verdict;
                    let inconclusiveReason: BenchmarkInconclusiveReason | undefined = standaloneOutcome.InconclusiveReason;
                    let inconclusiveDetail: string | undefined = standaloneOutcome.Detail;

                    if (verification.verified === false) {
                        runVerdict = 'inconclusive';
                        inconclusiveReason = inconclusiveReason ?? 'model-substitution';
                        inconclusiveDetail =
                            inconclusiveDetail ??
                            verification.warnings[0] ??
                            'Executed models did not match declared configuration.';
                    }

                    const anyTruncated = suiteResults.some((s) => s.truncated === true);
                    const anySkipped = suiteResults.some((s) => (s.skippedTests ?? 0) > 0);
                    const incompleteTargets = [...new Set([...mapped.IncompleteTargets, ...computed.incompleteTargets])];
                    const runStatus: 'complete' | 'partial' =
                        incompleteTargets.length === 0 && !anyTruncated && !anySkipped ? computed.status : 'partial';

                    if (runVerdict === 'inconclusive') {
                        sawInconclusive = true;
                        excludedInconclusiveRuns += 1;
                    } else if (runStatus === 'partial') {
                        excludedFailedRuns += 1;
                    } else {
                        calibrationScores.push(computed.indices.intelligenceIndex);
                        for (const targetScore of computed.targetScores) {
                            if (targetScore.critical) {
                                const series = criticalTargetScoresById.get(targetScore.targetId) ?? [];
                                series.push(targetScore.score);
                                criticalTargetScoresById.set(targetScore.targetId, series);
                            }
                        }
                    }

                    if (verification.verified === false) {
                        for (const warning of verification.warnings) {
                            console.warn(`[MJ Bench WARNING] ${warning}`);
                        }
                    }
                    for (const warning of judgeTelemetry.judgeModelWarnings) {
                        console.warn(`[MJ Bench WARNING] ${warning}`);
                    }
                    for (const warning of mapped.NameFallbackWarnings) {
                        console.warn(`[MJ Bench WARNING] ${warning}`);
                    }
                    if (mapped.UnmatchedTests.length > 0) {
                        console.warn(
                            `[MJ Bench WARNING] ${mapped.UnmatchedTests.length} unmatched test(s) for ${target.displayName}: ${mapped.UnmatchedTests.join(', ')}`,
                        );
                    }

                    const modelsUsed =
                        resolvedModels.length > 0
                            ? resolvedModels
                            : target.modelOverrideName
                              ? [target.modelOverrideName]
                              : undefined;
                    const inferredRuntime = InferModelVendorAndFamily(modelsUsed, target.displayName);
                    const vendor = target.vendor ?? inferredRuntime.Vendor;
                    const modelFamily = target.modelFamily ?? inferredRuntime.ModelFamily;

                    if (!options.SkipExport) {
                        const artifact: BenchmarkRunArtifact = {
                            schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                            benchmarkRunId: `${benchmarkRunId}-${target.slug}`,
                            benchmarkVersion: definition.benchmarkVersion,
                            definitionName: definition.name,
                            mjVersion,
                            gitSha,
                            runDate: new Date().toISOString(),
                            configSlug: target.slug,
                            ...(target.aiConfigurationId ? { aiConfigurationId: target.aiConfigurationId } : {}),
                            aiConfigurationName: target.displayName,
                            configKind: target.kind,
                            ...(vendor ? { vendor } : {}),
                            ...(modelFamily ? { modelFamily } : {}),
                            ...(modelsUsed && modelsUsed.length > 0 ? { modelsUsed } : {}),
                            ...(target.modelOverrideId ? { modelOverrideId: target.modelOverrideId } : {}),
                            ...(target.modelOverrideName ? { modelOverrideName: target.modelOverrideName } : {}),
                            judgeConfigName: judgeConfig.Name,
                            ...(resolvedModels.length > 0 ? { resolvedModels } : {}),
                            ...(resolvedDecisionModels.length > 0 ? { resolvedDecisionModels } : {}),
                            ...(judgeTelemetry.resolvedJudgeModels.length > 0
                                ? { resolvedJudgeModels: judgeTelemetry.resolvedJudgeModels }
                                : {}),
                            ...(judgeTelemetry.judgeModelWarnings.length > 0
                                ? { judgeModelWarnings: judgeTelemetry.judgeModelWarnings }
                                : {}),
                            ...(typeof verification.verified === 'boolean' ? { configMatchVerified: verification.verified } : {}),
                            ...(verification.warnings.length > 0 ? { configMatchWarnings: verification.warnings } : {}),
                            status: runStatus,
                            verdict: runVerdict,
                            ...(runVerdict === 'inconclusive' && inconclusiveReason ? { inconclusiveReason } : {}),
                            ...(runVerdict === 'inconclusive' && inconclusiveDetail ? { inconclusiveDetail } : {}),
                            ...(runVerdict === 'inconclusive' ? { recommendedAction: 'retry-or-alert-ops' as const } : {}),
                            coverageRatio: computed.coverageRatio,
                            ...(mapped.UnmatchedTests.length > 0 ? { unmatchedTests: mapped.UnmatchedTests } : {}),
                            ...(incompleteTargets.length > 0 ? { incompleteTargets } : {}),
                            kTrials: options.K,
                            suiteRunIds: suiteResults.map((s) => s.suiteRunId),
                            indices: computed.indices,
                            pillarScores: computed.pillarScores,
                            targetScores: computed.targetScores,
                        };
                        const exported = ExportBenchmarkRun(repoRoot, artifact, {
                            ...(isCalibrationMode ? { subDir: 'calibration/runs' } : {}),
                        });
                        writtenArtifacts.push(exported.relativePath);
                        calibrationArtifacts.push(exported.relativePath);
                        if (printCalibrationSummary) {
                            console.log(
                                `Exported ${target.displayName} [${target.kind}] -> ${exported.relativePath} (status=${artifact.status}, verdict=${runVerdict}, coverage=${(computed.coverageRatio * 100).toFixed(1)}%)`,
                            );
                        }
                    }
                }

                if (isCalibrationMode) {
                    const cal = CalibrateBenchmarkVariance(calibrationScores, {
                        HeadlineDropThreshold: definition.thresholds.maxHeadlineDropPoints ?? DEFAULT_HEADLINE_DROP_THRESHOLD,
                        CriticalDropThreshold: definition.thresholds.maxCriticalDropPoints ?? DEFAULT_CRITICAL_DROP_THRESHOLD,
                        CriticalTargetScoreSeries: [...criticalTargetScoresById.values()],
                        ExcludedFailedRuns: excludedFailedRuns,
                        ExcludedInconclusiveRuns: excludedInconclusiveRuns,
                    });
                    const calReport: BenchmarkCalibrationReport = {
                        schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                        generatedAt: new Date().toISOString(),
                        benchmarkVersion: definition.benchmarkVersion,
                        mjVersion,
                        gitSha,
                        configSlug: target.slug,
                        aiConfigurationName: target.displayName,
                        configKind: target.kind,
                        ...(target.vendor ? { vendor: target.vendor } : {}),
                        ...(target.modelFamily ? { modelFamily: target.modelFamily } : {}),
                        scores: calibrationScores,
                        ...(calibrationArtifacts.length > 0 ? { runArtifacts: calibrationArtifacts } : {}),
                        calibration: cal,
                    };
                    calibrationReports.push(calReport);
                    if (!options.SkipExport) {
                        const exportedCal = ExportCalibrationReport(repoRoot, calReport);
                        if (printCalibrationSummary) {
                            console.log(`Saved calibration report -> ${exportedCal.relativePath}`);
                        }
                    }
                    if (printCalibrationSummary) {
                        console.log(FormatCalibrationReport(calReport));
                    }
                }
            }

            if (options.ManifestPath) {
                const manifestAbs = path.resolve(options.ManifestPath);
                fs.mkdirSync(path.dirname(manifestAbs), { recursive: true });
                fs.writeFileSync(
                    manifestAbs,
                    `${JSON.stringify({ benchmarkRunId: baseBenchmarkRunId, artifacts: writtenArtifacts }, null, 2)}\n`,
                    'utf8',
                );
            }

            if (!options.SkipExport && !options.SkipLeaderboard && !isCalibrationMode) {
                const regen = RegenerateLeaderboards(repoRoot);
                console.log(FormatLeaderboardTable(regen.latest));
            }
        } finally {
            await CloseMJProvider();
        }

        // Standalone runs exit 2 when any target was inconclusive (never masked by --advisory), else 0.
        const exitCode: 0 | 1 | 2 = sawInconclusive ? 2 : 0;
        return { WrittenArtifacts: writtenArtifacts, CalibrationReports: calibrationReports, ExitCode: exitCode };
    }

    /**
     * Computes empirical variance calibration across N identical-config / identical-commit
     * runs (either from existing run JSON artifacts or by running live repeated evaluations),
     * saving a calibration report under `mj-bench/calibration/`.
     */
    public async Calibrate(options: MJBenchCalibrateOptions): Promise<BenchmarkCalibrationReport> {
        const repoRoot = ResolveBenchRepoRoot(options.OutputDir);
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);
        const mjVersion = ResolveBenchMjVersion(repoRoot, options.MjVersion);
        const gitSha = options.GitSha?.trim() || ResolveBenchGitSha();
        const headlineThreshold = definition.thresholds.maxHeadlineDropPoints ?? DEFAULT_HEADLINE_DROP_THRESHOLD;
        const criticalThreshold = definition.thresholds.maxCriticalDropPoints ?? DEFAULT_CRITICAL_DROP_THRESHOLD;

        // Mode 1: Deterministic artifact calibration (zero API cost)
        const artifactPaths: string[] = [];
        if (options.Artifacts && options.Artifacts.length > 0) {
            artifactPaths.push(...options.Artifacts.map((p) => path.resolve(p)));
        }
        if (options.FromDir) {
            artifactPaths.push(...collectJsonArtifactsFromDir(path.resolve(options.FromDir)));
        }

        if (artifactPaths.length > 0) {
            const loaded: Array<{ relPath: string; artifact: BenchmarkRunArtifact }> = [];
            const filterSlug = options.ConfigSlug?.trim()
                ? BuildBenchmarkConfigSlug(options.ConfigSlug)
                : undefined;

            for (const absPath of artifactPaths) {
                const parsed = SafeJSONParse<BenchmarkRunArtifact>(fs.readFileSync(absPath, 'utf8'));
                if (!parsed || !parsed.indices || typeof parsed.indices.intelligenceIndex !== 'number') {
                    continue;
                }
                if (filterSlug && BuildBenchmarkConfigSlug(parsed.configSlug) !== filterSlug) {
                    continue;
                }
                loaded.push({
                    relPath: path.relative(repoRoot, absPath).split(path.sep).join('/'),
                    artifact: parsed,
                });
            }

            if (loaded.length === 0) {
                throw new Error(
                    `No matching MJ Bench run artifacts found for calibration${filterSlug ? ` (configSlug='${filterSlug}')` : ''}.`,
                );
            }

            // Enforce identical-config, identical-commit, identical-definition invariants (H4)
            const distinctSlugs = new Set(loaded.map((x) => BuildBenchmarkConfigSlug(x.artifact.configSlug)));
            if (distinctSlugs.size > 1) {
                throw new Error(
                    `Calibration artifacts span multiple configurations [${[...distinctSlugs].join(', ')}]. Pass --config-slug to calibrate one configuration at a time.`,
                );
            }
            const distinctShas = new Set(loaded.map((x) => x.artifact.gitSha.trim().toLowerCase()));
            if (distinctShas.size > 1) {
                throw new Error(
                    `Calibration artifacts span multiple git commits [${[...distinctShas].map((s) => s.slice(0, 7)).join(', ')}]. Empirical variance calibration requires identical-commit runs.`,
                );
            }
            const distinctBenchVersions = new Set(loaded.map((x) => x.artifact.benchmarkVersion.trim()));
            if (distinctBenchVersions.size > 1) {
                throw new Error(
                    `Calibration artifacts span multiple benchmark definitions [${[...distinctBenchVersions].join(', ')}].`,
                );
            }

            const scores: number[] = [];
            const criticalTargetScoresById = new Map<string, number[]>();
            const includedPaths: string[] = [];
            let excludedFailedRuns = 0;
            let excludedInconclusiveRuns = 0;

            for (const item of loaded) {
                if (item.artifact.verdict === 'inconclusive' || item.artifact.configMatchVerified === false) {
                    excludedInconclusiveRuns += 1;
                    continue;
                }
                if (item.artifact.status === 'partial') {
                    excludedFailedRuns += 1;
                    continue;
                }
                scores.push(item.artifact.indices.intelligenceIndex);
                for (const ts of item.artifact.targetScores ?? []) {
                    if (ts.critical) {
                        const series = criticalTargetScoresById.get(ts.targetId) ?? [];
                        series.push(ts.score);
                        criticalTargetScoresById.set(ts.targetId, series);
                    }
                }
                includedPaths.push(item.relPath);
            }

            const ref = loaded[0].artifact;
            const cal = CalibrateBenchmarkVariance(scores, {
                HeadlineDropThreshold: headlineThreshold,
                CriticalDropThreshold: criticalThreshold,
                CriticalTargetScoreSeries: [...criticalTargetScoresById.values()],
                ExcludedFailedRuns: excludedFailedRuns,
                ExcludedInconclusiveRuns: excludedInconclusiveRuns,
            });
            const report: BenchmarkCalibrationReport = {
                schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                generatedAt: new Date().toISOString(),
                benchmarkVersion: ref.benchmarkVersion || definition.benchmarkVersion,
                mjVersion: ref.mjVersion || mjVersion,
                gitSha: ref.gitSha || gitSha,
                configSlug: ref.configSlug,
                aiConfigurationName: ref.aiConfigurationName,
                ...(ref.configKind ? { configKind: ref.configKind } : {}),
                ...(ref.vendor ? { vendor: ref.vendor } : {}),
                ...(ref.modelFamily ? { modelFamily: ref.modelFamily } : {}),
                scores,
                runArtifacts: includedPaths,
                calibration: cal,
            };

            if (!options.SkipExport && !options.DryRun) {
                const exported = ExportCalibrationReport(repoRoot, report);
                if (options.Format !== 'json') {
                    console.log(`Saved calibration report -> ${exported.relativePath}`);
                }
            }
            if (options.Format === 'json') {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(FormatCalibrationReport(report));
            }
            return report;
        }

        // Mode 2: Live repeated-run calibration via executeRunMatrix() (returns real report & honors Format)
        const runs = options.Runs ?? DEFAULT_MJ_BENCH_CALIBRATE_RUNS;
        if (!Number.isInteger(runs) || runs < 1) {
            throw new Error(`Invalid --runs value '${String(runs)}': expected an integer >= 1.`);
        }
        const targetCount = [options.Config, options.Model, options.Family].filter((v) => Boolean(v?.trim())).length;
        if (targetCount !== 1) {
            throw new Error(
                'Specify exactly one target via --config, --model, or --family (or pass --artifacts / --from-dir for offline calibration).',
            );
        }

        const kTrials = options.K ?? 1;
        if (options.DryRun) {
            const label = options.Model?.trim() || options.Family?.trim() || options.Config?.trim() || 'unknown';
            const report: BenchmarkCalibrationReport = {
                schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                generatedAt: new Date().toISOString(),
                benchmarkVersion: definition.benchmarkVersion,
                mjVersion,
                gitSha,
                configSlug: options.Model
                    ? `model-${BuildBenchmarkConfigSlug(label)}`
                    : options.Family
                      ? BuildBenchmarkConfigSlug(normalizeFamilyQuery(label))
                      : BuildBenchmarkConfigSlug(label),
                aiConfigurationName: options.Family ? normalizeFamilyQuery(label) : label,
                configKind: options.Model ? 'single-model' : options.Family ? 'model-family' : 'blended-config',
                scores: [],
                calibration: CalibrateBenchmarkVariance([], {
                    HeadlineDropThreshold: headlineThreshold,
                    CriticalDropThreshold: criticalThreshold,
                }),
            };
            if (options.Format === 'json') {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(
                    [
                        `MJ Bench Calibrate Dry Run — ${definition.name} (v${definition.benchmarkVersion})`,
                        `  Target:        ${report.aiConfigurationName} (${report.configKind})`,
                        `  Runs (N):      ${runs} (k=${kTrials} trials/target)`,
                        `  Thresholds:    headline=${headlineThreshold} pts, critical=${criticalThreshold} pts`,
                        `  MJ Version:    ${mjVersion}`,
                        `  Git SHA:       ${gitSha.slice(0, 7)}`,
                    ].join('\n'),
                );
            }
            return report;
        }

        const runResult = await this.executeRunMatrix(
            {
                Configs: options.Config,
                Models: options.Model,
                Families: options.Family,
                K: kTrials,
                CalibrateRuns: runs,
                Definition: options.Definition,
                OutputDir: options.OutputDir,
                TimeoutMs: options.TimeoutMs,
                MaxCostUsd: options.MaxCostUsd,
                SuitePrefix: options.SuitePrefix,
                JudgeConfig: options.JudgeConfig,
                SkipExport: options.SkipExport,
                SkipLeaderboard: true,
                MjVersion: options.MjVersion,
                GitSha: options.GitSha,
                Advisory: true,
            },
            options.Format !== 'json',
        );

        const report = runResult.CalibrationReports[0];
        if (!report) {
            throw new Error('Calibration run produced no calibration report.');
        }
        if (options.Format === 'json') {
            console.log(JSON.stringify(report, null, 2));
        }
        return report;
    }

    /**
     * Exports existing database benchmark suite runs carrying `aiConfigurationId` or `modelOverrideId`
     * in `RunContextDetails` JSON, grouping by `(benchmarkRunId, targetKey)`.
     */
    public async Export(options: MJBenchExportOptions): Promise<number> {
        const repoRoot = ResolveBenchRepoRoot(options.OutputDir);
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);
        const defaultMjVersion = ResolveBenchMjVersion(repoRoot, options.MjVersion);

        await InitializeMJProvider();
        let exportedCount = 0;
        try {
            const user = await GetContextUser();
            const provider = GetMJProvider();
            const rv = RunView.FromMetadataProvider(provider);

            const filterParts = [
                "(RunContextDetails LIKE '%aiConfigurationId%' OR RunContextDetails LIKE '%modelOverrideId%')",
            ];
            if (options.SuiteRunIds && options.SuiteRunIds.length > 0) {
                const quoted = options.SuiteRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                filterParts.push(`ID IN (${quoted})`);
            }

            const suiteRunsRes = await rv.RunView<SuiteRunRow>(
                {
                    EntityName: 'MJ: Test Suite Runs',
                    Fields: ['ID', 'SuiteID', 'Suite', 'StartedAt', 'RunContextDetails', 'Status', 'SkippedTests'],
                    ExtraFilter: filterParts.join(' AND '),
                    OrderBy: 'StartedAt ASC',
                    ResultType: 'simple',
                },
                user,
            );
            if (!suiteRunsRes.Success) {
                throw new Error(suiteRunsRes.ErrorMessage || 'Failed to query MJ: Test Suite Runs.');
            }

            const groups = new Map<string, {
                benchmarkRunId: string;
                aiConfigurationId?: string;
                aiConfigurationName: string;
                modelOverrideId?: string;
                modelOverrideName?: string;
                configKind?: BenchmarkConfigKind;
                vendor?: string;
                modelFamily?: string;
                judgeConfigName: string;
                mjVersion: string;
                gitSha: string;
                runDate: string;
                requestedK?: number;
                suiteRunIds: string[];
                resolvedModels: Set<string>;
                resolvedDecisionModels: Set<string>;
                suites: TestSuiteRunResult[];
            }>();

            for (const suiteRun of suiteRunsRes.Results) {
                const ctx = SafeJSONParse<RunContextDetails>(suiteRun.RunContextDetails ?? '');
                const hasConfig = Boolean(ctx?.aiConfigurationId && ctx?.aiConfigurationName);
                const hasModel = Boolean(ctx?.modelOverrideId && ctx?.modelOverrideName);
                if (!ctx || (!hasConfig && !hasModel)) continue;

                const testRunsRes = await rv.RunView<TestRunRow>(
                    {
                        EntityName: 'MJ: Test Runs',
                        Fields: ['ID', 'TestID', 'TestSuiteRunID', 'Test', 'Status', 'Score', 'DurationSeconds', 'CostUSD', 'TargetType'],
                        ExtraFilter: `TestSuiteRunID='${EscapeSQLString(suiteRun.ID)}'`,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (!testRunsRes.Success || testRunsRes.Results.length === 0) continue;

                const testIds = [...new Set(testRunsRes.Results.map((r) => r.TestID?.trim()).filter((id): id is string => Boolean(id)))];
                const testMetaById = await this.loadTestMetadataById(testIds, user);

                const isTruncated = suiteRun.Status === 'Cancelled' || ctx.truncated === true;
                const truncationReason = ctx.truncationReason ?? (suiteRun.Status === 'Cancelled' ? 'abort' : undefined);
                const skippedTests = suiteRun.SkippedTests ?? testRunsRes.Results.filter((r) => r.Status === 'Skipped').length;

                const syntheticSuite: TestSuiteRunResult = {
                    suiteRunId: suiteRun.ID,
                    suiteId: suiteRun.SuiteID,
                    suiteName: suiteRun.Suite ?? '',
                    status: suiteRun.Status === 'Cancelled' ? 'Cancelled' : 'Completed',
                    ...(isTruncated ? { truncated: true, ...(truncationReason ? { truncationReason } : {}) } : {}),
                    passedTests: testRunsRes.Results.filter((r) => r.Status === 'Passed').length,
                    failedTests: testRunsRes.Results.filter((r) => r.Status !== 'Passed' && r.Status !== 'Skipped').length,
                    skippedTests,
                    totalTests: testRunsRes.Results.length,
                    averageScore: 0,
                    durationMs: 0,
                    totalCost: 0,
                    startedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                    completedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                    testResults: testRunsRes.Results.map((r) => {
                        const meta = r.TestID ? testMetaById.get(r.TestID.toLowerCase()) : undefined;
                        const mjBenchTargetId = meta ? ExtractMJBenchTargetId(meta.Configuration, meta.Tags) : undefined;
                        return {
                            testRunId: r.ID,
                            testId: r.TestID ?? r.ID,
                            testName: r.Test ?? '',
                            status: (r.Status as TestSuiteRunResult['testResults'][number]['status']) ?? 'Failed',
                            score: r.Score ?? 0,
                            passedChecks: r.Status === 'Passed' ? 1 : 0,
                            failedChecks: r.Status === 'Passed' ? 0 : 1,
                            totalChecks: 1,
                            oracleResults: [],
                            targetType: r.TargetType ?? '',
                            targetLogId: r.ID,
                            durationMs: (r.DurationSeconds ?? 0) * 1000,
                            totalCost: r.CostUSD ?? 0,
                            startedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                            completedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                            ...(mjBenchTargetId ? { mjBenchTargetId } : {}),
                        };
                    }),
                };

                const runIdKey = ctx.benchmarkRunId ?? suiteRun.ID;
                const displayName = ctx.modelOverrideName ?? ctx.aiConfigurationName ?? 'Unknown';
                const targetIdKey = (ctx.modelOverrideId ?? ctx.aiConfigurationId ?? displayName).toLowerCase();
                const groupKey = `${runIdKey}::${targetIdKey}`;
                const runDateIso = new Date(suiteRun.StartedAt ?? Date.now()).toISOString();
                let group = groups.get(groupKey);
                if (!group) {
                    const slugBase = ctx.modelOverrideId
                        ? `model-${BuildBenchmarkConfigSlug(displayName)}`
                        : BuildBenchmarkConfigSlug(displayName);
                    group = {
                        benchmarkRunId: `${runIdKey}-${slugBase}`,
                        aiConfigurationId: ctx.aiConfigurationId,
                        aiConfigurationName: displayName,
                        modelOverrideId: ctx.modelOverrideId,
                        modelOverrideName: ctx.modelOverrideName,
                        configKind: ctx.configKind,
                        vendor: ctx.vendor,
                        modelFamily: ctx.modelFamily,
                        judgeConfigName: ctx.judgeConfigurationName ?? definition.judgeConfigName,
                        mjVersion: ctx.mjVersion ?? defaultMjVersion,
                        gitSha: ctx.gitSha ?? ResolveBenchGitSha(),
                        runDate: runDateIso,
                        suiteRunIds: [],
                        resolvedModels: new Set<string>(),
                        resolvedDecisionModels: new Set<string>(),
                        suites: [],
                    };
                    groups.set(groupKey, group);
                }
                if (runDateIso.localeCompare(group.runDate) > 0) {
                    group.runDate = runDateIso;
                }
                if (typeof ctx.requestedK === 'number' && Number.isFinite(ctx.requestedK) && ctx.requestedK > 0) {
                    group.requestedK = Math.max(group.requestedK ?? 0, Math.floor(ctx.requestedK));
                }
                group.suiteRunIds.push(suiteRun.ID);
                for (const m of [...(ctx.resolvedModels ?? []), ...(ctx.modelsUsed ?? [])]) {
                    if (m?.trim()) group.resolvedModels.add(m.trim());
                }
                for (const dm of ctx.resolvedDecisionModels ?? []) {
                    if (dm?.trim()) group.resolvedDecisionModels.add(dm.trim());
                }
                group.suites.push(syntheticSuite);
            }

            const configIds = [...new Set([...groups.values()].map((g) => g.aiConfigurationId).filter((id): id is string => Boolean(id)))];
            const declaredByConfig = await this.loadDeclaredModelsByConfig(configIds, user);

            for (const group of groups.values()) {
                const derivedK = group.requestedK ?? DeriveKTrialCount(group.suites);
                const mapped = BuildTargetScoresFromSuiteResults(definition, group.suites, derivedK);
                const computed = ComputeBenchmarkIndices(definition, mapped.TargetScores);
                const resolvedModels = [...group.resolvedModels];
                const resolvedDecisionModels = [...group.resolvedDecisionModels];
                const declared = group.aiConfigurationId
                    ? declaredByConfig.get(group.aiConfigurationId.toLowerCase())
                    : undefined;
                const verification = VerifyBenchmarkConfigMatch({
                    aiConfigurationName: group.aiConfigurationName,
                    primaryModels: group.modelOverrideName ? [group.modelOverrideName] : declared?.primaryModels,
                    fallbackModels: declared?.fallbackModels,
                    decisionModels: declared?.decisionModels,
                    resolvedModels,
                    resolvedDecisionModels,
                });
                for (const warning of mapped.NameFallbackWarnings) {
                    console.warn(`[MJ Bench WARNING] ${warning}`);
                }
                const anyTruncated = group.suites.some((s) => s.truncated === true);
                const anySkipped = group.suites.some((s) => (s.skippedTests ?? 0) > 0);
                const incompleteTargets = [...new Set([...mapped.IncompleteTargets, ...computed.incompleteTargets])];

                const modelsUsed =
                    resolvedModels.length > 0
                        ? resolvedModels
                        : group.modelOverrideName
                          ? [group.modelOverrideName]
                          : undefined;
                const inferred = InferModelVendorAndFamily(modelsUsed, group.aiConfigurationName);
                const vendor = group.vendor ?? declared?.vendor ?? inferred.Vendor;
                const modelFamily = group.modelFamily ?? declared?.modelFamily ?? inferred.ModelFamily;
                const configSlug = group.modelOverrideId
                    ? `model-${BuildBenchmarkConfigSlug(group.aiConfigurationName)}`
                    : BuildBenchmarkConfigSlug(group.aiConfigurationName);
                const configKind = ResolveBenchmarkConfigKind(group.configKind ?? declared?.configKind, {
                    IsSingleModelOverride: Boolean(group.modelOverrideId),
                    ConfigName: group.aiConfigurationName,
                    ConfigSlug: configSlug,
                    ModelsUsed: modelsUsed,
                    Vendor: vendor,
                });

                const artifact: BenchmarkRunArtifact = {
                    schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                    benchmarkRunId: group.benchmarkRunId,
                    benchmarkVersion: definition.benchmarkVersion,
                    definitionName: definition.name,
                    mjVersion: group.mjVersion,
                    gitSha: group.gitSha,
                    runDate: group.runDate,
                    configSlug,
                    ...(group.aiConfigurationId ? { aiConfigurationId: group.aiConfigurationId } : {}),
                    aiConfigurationName: group.aiConfigurationName,
                    configKind,
                    ...(vendor ? { vendor } : {}),
                    ...(modelFamily ? { modelFamily } : {}),
                    ...(modelsUsed && modelsUsed.length > 0 ? { modelsUsed } : {}),
                    ...(group.modelOverrideId ? { modelOverrideId: group.modelOverrideId } : {}),
                    ...(group.modelOverrideName ? { modelOverrideName: group.modelOverrideName } : {}),
                    judgeConfigName: group.judgeConfigName,
                    ...(resolvedModels.length > 0 ? { resolvedModels } : {}),
                    ...(resolvedDecisionModels.length > 0 ? { resolvedDecisionModels } : {}),
                    ...(typeof verification.verified === 'boolean' ? { configMatchVerified: verification.verified } : {}),
                    ...(verification.warnings.length > 0 ? { configMatchWarnings: verification.warnings } : {}),
                    status: incompleteTargets.length === 0 && !anyTruncated && !anySkipped ? computed.status : 'partial',
                    ...(verification.verified === false
                        ? {
                              verdict: 'inconclusive' as const,
                              inconclusiveReason: 'model-substitution' as const,
                              inconclusiveDetail: verification.warnings[0],
                              recommendedAction: 'retry-or-alert-ops' as const,
                          }
                        : {}),
                    coverageRatio: computed.coverageRatio,
                    ...(mapped.UnmatchedTests.length > 0 ? { unmatchedTests: mapped.UnmatchedTests } : {}),
                    ...(incompleteTargets.length > 0 ? { incompleteTargets } : {}),
                    kTrials: derivedK,
                    suiteRunIds: group.suiteRunIds,
                    indices: computed.indices,
                    pillarScores: computed.pillarScores,
                    targetScores: computed.targetScores,
                };
                const targetRelPath = BuildBenchmarkRunRelativePath(artifact);
                const targetAbsPath = path.join(repoRoot, targetRelPath);
                if (fs.existsSync(targetAbsPath) && !options.Force) {
                    throw new Error(
                        `Refusing to overwrite existing benchmark artifact '${targetRelPath}'. Pass --force to overwrite.`,
                    );
                }
                const exported = ExportBenchmarkRun(repoRoot, artifact, { force: options.Force });
                console.log(
                    `Exported ${group.aiConfigurationName} (${group.suiteRunIds.length} suite run(s), k=${derivedK}) -> ${exported.relativePath}`,
                );
                exportedCount += 1;
            }

            if (!options.SkipLeaderboard) {
                RegenerateLeaderboards(repoRoot);
            }
        } finally {
            await CloseMJProvider();
        }
        return exportedCount;
    }

    /**
     * Regenerates `mj-bench/leaderboard/{latest,history}.json` and prints the leaderboard.
     */
    public Leaderboard(options: MJBenchLeaderboardOptions): Leaderboard {
        const repoRoot = ResolveBenchRepoRoot(options.OutputDir);
        const result = RegenerateLeaderboards(repoRoot, undefined, {
            includePartial: options.IncludePartial,
            includeInconclusive: options.IncludeInconclusive,
        });
        if (options.Format === 'json') {
            console.log(JSON.stringify(result.latest, null, 2));
        } else {
            console.log(FormatLeaderboardTable(result.latest));
        }
        return result.latest;
    }

    /**
     * Compares a candidate run against a baseline run or leaderboard JSON file.
     * Returns:
     * - `0` when all thresholds pass, or confirmed regression in `--advisory` shadow mode
     * - `1` when a confirmed regression fails the gate
     * - `2` when the comparison is `inconclusive` (provider/auth/rate-limit/model-substitution/judge failure)
     */
    public Compare(options: MJBenchCompareOptions): number {
        const repoRoot = ResolveBenchRepoRoot();
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);

        const candidate = LoadComparableRun(options.Candidate, options.ConfigSlug);
        const baselineSlug = options.ConfigSlug ?? candidate.configSlug;
        let baseline: BenchmarkRunArtifact | LeaderboardEntry;
        try {
            baseline = LoadComparableRun(options.Baseline, baselineSlug);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (options.AllowMissingBaseline && /No baseline found for config/i.test(msg)) {
                const candidateIntel = 'indices' in candidate ? candidate.indices.intelligenceIndex : candidate.intelligenceIndex;
                const newComparison: BenchmarkComparison = {
                    baselineLabel: `(none for ${baselineSlug})`,
                    candidateLabel: `${candidate.configSlug}@${candidate.mjVersion} (${candidate.gitSha.slice(0, 7)})`,
                    baselineIntelligenceIndex: candidateIntel,
                    candidateIntelligenceIndex: candidateIntel,
                    headlineDeltaPoints: 0,
                    maxHeadlineDropPoints: definition.thresholds.maxHeadlineDropPoints,
                    maxCriticalDropPoints: definition.thresholds.maxCriticalDropPoints,
                    failOnTier1Critical: definition.thresholds.failOnTier1Critical,
                    tier1CriticalRegressions: [],
                    perTargetDeltas: [],
                    failureReasons: [],
                    passed: true,
                    verdict: candidate.verdict === 'inconclusive' ? 'inconclusive' : 'pass',
                    exitCode: candidate.verdict === 'inconclusive' ? 2 : 0,
                    baselineMissing: true,
                    ...(candidate.verdict === 'inconclusive'
                        ? {
                              inconclusiveReason: candidate.inconclusiveReason ?? 'unknown',
                              inconclusiveDetail: candidate.inconclusiveDetail,
                              recommendedAction: 'retry-or-alert-ops' as const,
                          }
                        : {}),
                };
                if (options.Format === 'json') {
                    console.log(JSON.stringify(newComparison, null, 2));
                } else {
                    console.log(FormatComparisonReport(newComparison));
                }
                return newComparison.exitCode;
            }
            throw err;
        }

        const criticalTargetIds = collectCriticalTargetIds(definition);
        const comparison = CompareBenchmarkRuns(baseline, candidate, definition.thresholds, {
            criticalTargetIds,
            advisory: options.Advisory,
        });

        if (options.Format === 'json') {
            console.log(JSON.stringify(comparison, null, 2));
        } else {
            console.log(FormatComparisonReport(comparison));
        }
        return comparison.exitCode;
    }

    private formatDryRunPlan(
        definition: BenchmarkDefinition,
        configs: readonly string[],
        models: readonly string[],
        kTrials: number,
        mjVersion: string,
        gitSha: string,
        suitePrefix: string,
        options: MJBenchRunOptions,
    ): string {
        const totalTargets = definition.pillars.reduce((sum, p) => sum + p.targets.length, 0);
        return [
            `MJ Bench Dry Run — ${definition.name} (v${definition.benchmarkVersion})`,
            `  Judge Config:  ${options.JudgeConfig ?? definition.judgeConfigName}`,
            `  MJ Version:    ${mjVersion}`,
            `  Git SHA:       ${gitSha.slice(0, 7)}`,
            `  Suite Prefix:  ${suitePrefix}`,
            ...(configs.length > 0 ? [`  Configs (${configs.length}):  ${configs.join(', ')}`] : []),
            ...(models.length > 0 ? [`  Models (${models.length}):   ${models.join(', ')} (single-model runtime pin)`] : []),
            ...(options.CalibrateRuns ? [`  Calibrate:     ${options.CalibrateRuns} repeated runs per target`] : []),
            ...(options.Advisory ? [`  Advisory Mode: enabled (shadow mode)`] : []),
            `  Targets:       ${totalTargets} across ${definition.pillars.length} pillars (k=${kTrials})`,
            ...(options.MaxCostUsd !== undefined ? [`  Max Cost USD:  $${options.MaxCostUsd.toFixed(2)}`] : []),
            ...(options.TimeoutMs !== undefined ? [`  Timeout (ms):  ${options.TimeoutMs}`] : []),
            `  Skip Export:   ${Boolean(options.SkipExport)}`,
            `  Skip Board:    ${Boolean(options.SkipLeaderboard)}`,
        ].join('\n');
    }

    private tryLoadConfigsIndex(repoRoot: string): ReturnType<typeof LoadBenchmarkConfigsIndex> | null {
        try {
            return LoadBenchmarkConfigsIndex(repoRoot);
        } catch {
            return null;
        }
    }

    private async resolveJudgeConfiguration(
        explicitJudgeName: string | undefined,
        defaultJudgeName: string,
        user: UserInfo,
    ): Promise<AIConfigRow> {
        const nameToLookup = explicitJudgeName?.trim() || defaultJudgeName.trim();
        if (!nameToLookup) {
            throw new Error('No judge configuration name specified via --judge-config or benchmark definition judgeConfigName.');
        }

        const provider = GetMJProvider();
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<AIConfigRow>(
            {
                EntityName: 'MJ: AI Configurations',
                Fields: ['ID', 'Name', 'Status'],
                ExtraFilter: `Name='${EscapeSQLString(nameToLookup)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage || `Failed to query MJ: AI Configurations for judge '${nameToLookup}'.`);
        }
        const row = res.Results?.[0] ?? null;
        if (!row) {
            throw new Error(`Judge configuration '${nameToLookup}' not found in MJ: AI Configurations.`);
        }
        return row;
    }

    private async collectJudgeTelemetry(
        suiteResults: readonly TestSuiteRunResult[],
        user: UserInfo,
    ): Promise<JudgeTelemetryResult> {
        const judgeModels = new Set<string>();
        const warnings = new Set<string>();
        const promptRunIds = new UUIDSet();

        for (const suite of suiteResults) {
            for (const tr of suite.testResults) {
                for (const oracle of tr.oracleResults ?? []) {
                    if (oracle.oracleType !== 'llm-judge' && oracle.oracleType !== 'decision-judge' && oracle.oracleType !== 'rubric') {
                        continue;
                    }
                    const details = (oracle.details ?? {}) as Record<string, unknown>;
                    const llmPromptRunId = typeof details['llmPromptRunId'] === 'string' ? details['llmPromptRunId'].trim() : '';
                    const decisionRunId = typeof details['decisionRunId'] === 'string' ? details['decisionRunId'].trim() : '';
                    if (llmPromptRunId) promptRunIds.Add(llmPromptRunId);
                    if (decisionRunId) promptRunIds.Add(decisionRunId);
                    if (Array.isArray(details['llmPromptRunIds'])) {
                        for (const rawId of details['llmPromptRunIds']) {
                            if (typeof rawId === 'string' && rawId.trim()) {
                                promptRunIds.Add(rawId.trim());
                            }
                        }
                    }

                    const decisionModel = typeof details['decisionModel'] === 'string' ? details['decisionModel'].trim() : '';
                    if (decisionModel) judgeModels.add(decisionModel);

                    const llmModel = typeof details['llmModel'] === 'string' ? details['llmModel'].trim() : '';
                    const hasNamedLlmModel = llmModel.length > 0 && llmModel.toLowerCase() !== 'default';
                    if (hasNamedLlmModel) {
                        judgeModels.add(llmModel);
                    }
                    const pinnedLabel =
                        (hasNamedLlmModel ? llmModel : '') ||
                        (typeof details['pinnedModelId'] === 'string' ? details['pinnedModelId'].trim() : '') ||
                        (typeof details['pinnedDecisionModelId'] === 'string' ? details['pinnedDecisionModelId'].trim() : '') ||
                        decisionModel;
                    if (details['pinnedModelOverride'] === true) {
                        warnings.add(
                            `Oracle '${oracle.oracleType}' in test '${tr.testName}' pinned hardcoded model${pinnedLabel ? ` '${pinnedLabel}'` : ''}, overriding the configured MJ Bench judge.`,
                        );
                    } else if (oracle.oracleType === 'llm-judge' && hasNamedLlmModel) {
                        warnings.add(
                            `Oracle '${oracle.oracleType}' in test '${tr.testName}' pinned hardcoded model '${llmModel}', overriding the configured MJ Bench judge.`,
                        );
                    }
                }
            }
        }

        if (promptRunIds.Size > 0) {
            try {
                const provider = GetMJProvider();
                const rv = RunView.FromMetadataProvider(provider);
                const quoted = [...promptRunIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
                const res = await rv.RunView<{ Model: string | null }>(
                    {
                        EntityName: 'MJ: AI Prompt Runs',
                        Fields: ['Model'],
                        ExtraFilter: `ID IN (${quoted})`,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (res.Success) {
                    for (const row of res.Results ?? []) {
                        if (row.Model?.trim()) {
                            judgeModels.add(row.Model.trim());
                        }
                    }
                }
            } catch {
                // Best-effort lookup of resolved judge model names from prompt runs
            }
        }

        return {
            resolvedJudgeModels: [...judgeModels].sort((a, b) => a.localeCompare(b)),
            judgeModelWarnings: [...warnings].sort((a, b) => a.localeCompare(b)),
        };
    }

    private async loadTestMetadataById(
        testIds: readonly string[],
        user: UserInfo,
    ): Promise<Map<string, TestMetadataRow>> {
        const map = new Map<string, TestMetadataRow>();
        if (testIds.length === 0) return map;
        try {
            const provider = GetMJProvider();
            const rv = RunView.FromMetadataProvider(provider);
            const quoted = testIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const res = await rv.RunView<TestMetadataRow>(
                {
                    EntityName: 'MJ: Tests',
                    Fields: ['ID', 'Configuration', 'Tags'],
                    ExtraFilter: `ID IN (${quoted})`,
                    ResultType: 'simple',
                },
                user,
            );
            if (!res.Success) return map;
            for (const row of res.Results ?? []) {
                map.set(row.ID.toLowerCase(), row);
            }
        } catch {
            // Best-effort lookup for explicit target IDs during export
        }
        return map;
    }

    private async loadDeclaredModelsByConfig(
        configIds: readonly string[],
        user: UserInfo,
    ): Promise<Map<string, DeclaredConfigMeta>> {
        const map = new Map<string, DeclaredConfigMeta>();
        const uniqueIds = [...new Set(configIds.map((id) => id.trim()).filter(Boolean))];
        if (uniqueIds.length === 0) return map;

        const provider = GetMJProvider();
        const rv = RunView.FromMetadataProvider(provider);
        const quoted = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const res = await rv.RunView<AIConfigParamRow>(
            {
                EntityName: 'MJ: AI Configuration Params',
                Fields: ['ConfigurationID', 'Name', 'Value'],
                ExtraFilter: `ConfigurationID IN (${quoted}) AND Name IN ('MJBench.PrimaryModels', 'PreferredModelNames', 'MJBench.FallbackModels', 'MJBench.DecisionModels', 'MJBench.ConfigKind', 'MJBench.Vendor', 'MJBench.ModelFamily')`,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            throw new Error(
                res.ErrorMessage || 'Failed to query MJ: AI Configuration Params for declared benchmark models.',
            );
        }

        for (const row of res.Results) {
            const key = row.ConfigurationID.toLowerCase();
            const entry = map.get(key) ?? { primaryModels: [], fallbackModels: [], decisionModels: [] };
            if (row.Name === 'MJBench.FallbackModels') {
                entry.fallbackModels = parseModelNameArray(row.Value);
            } else if (row.Name === 'MJBench.DecisionModels') {
                entry.decisionModels = parseModelNameArray(row.Value);
            } else if (row.Name === 'MJBench.ConfigKind') {
                entry.configKind = parseConfigKindParam(row.Value);
            } else if (row.Name === 'MJBench.Vendor') {
                entry.vendor = parseStringParam(row.Value);
            } else if (row.Name === 'MJBench.ModelFamily') {
                entry.modelFamily = parseStringParam(row.Value);
            } else if (entry.primaryModels.length === 0) {
                entry.primaryModels = parseModelNameArray(row.Value);
            }
            map.set(key, entry);
        }
        return map;
    }

    private async resolveAIConfigurations(
        namesOrSlugs: readonly string[],
        repoRoot: string,
        user: UserInfo,
    ): Promise<AIConfigRow[]> {
        const index = this.tryLoadConfigsIndex(repoRoot);
        const slugToName = new Map((index?.configs ?? []).map((c) => [c.slug.toLowerCase(), c.aiConfigurationName]));
        const targetNames = namesOrSlugs.map((raw) => slugToName.get(raw.toLowerCase()) ?? raw);

        const provider = GetMJProvider();
        const rv = RunView.FromMetadataProvider(provider);
        const quoted = targetNames.map((n) => `'${EscapeSQLString(n)}'`).join(',');
        const res = await rv.RunView<AIConfigRow>(
            {
                EntityName: 'MJ: AI Configurations',
                Fields: ['ID', 'Name', 'Status'],
                ExtraFilter: `Name IN (${quoted})`,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage || 'Failed to resolve MJ: AI Configurations.');
        }

        const byName = new Map(res.Results.map((row) => [row.Name.toLowerCase(), row]));
        const missing = targetNames.filter((n) => !byName.has(n.toLowerCase()));
        if (missing.length > 0) {
            throw new Error(`AI Configurations not found in database: ${missing.join(', ')}`);
        }
        return targetNames.map((n) => byName.get(n.toLowerCase())!);
    }

    private async resolveAIModels(
        modelNamesOrApiNames: readonly string[],
        user: UserInfo,
    ): Promise<AIModelRow[]> {
        const provider = GetMJProvider();
        const rv = RunView.FromMetadataProvider(provider);
        const quoted = modelNamesOrApiNames.map((n) => `'${EscapeSQLString(n)}'`).join(',');
        const res = await rv.RunView<AIModelRow>(
            {
                EntityName: 'MJ: AI Models',
                Fields: ['ID', 'Name', 'APIName', 'IsActive'],
                ExtraFilter: `Name IN (${quoted}) OR APIName IN (${quoted})`,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage || 'Failed to resolve MJ: AI Models.');
        }

        const activeRows = (res.Results ?? []).filter((row) => row.IsActive !== false);
        const byLookup = new Map<string, AIModelRow[]>();
        const registerKey = (key: string, row: AIModelRow): void => {
            const list = byLookup.get(key) ?? [];
            if (!list.some((existing) => existing.ID.toLowerCase() === row.ID.toLowerCase())) {
                list.push(row);
            }
            byLookup.set(key, list);
        };
        for (const row of activeRows) {
            registerKey(row.Name.trim().toLowerCase(), row);
            if (row.APIName?.trim()) {
                registerKey(row.APIName.trim().toLowerCase(), row);
            }
        }

        const resolved: AIModelRow[] = [];
        const missing: string[] = [];
        for (const query of modelNamesOrApiNames) {
            const matches = byLookup.get(query.trim().toLowerCase()) ?? [];
            if (matches.length === 0) {
                missing.push(query);
            } else if (matches.length > 1) {
                throw new Error(
                    `Ambiguous AI Model reference '${query}' matched ${matches.length} active models: [${matches.map((m) => m.Name).join(', ')}]. Use the exact MJ: AI Models Name.`,
                );
            } else {
                resolved.push(matches[0]);
            }
        }
        if (missing.length > 0) {
            throw new Error(`Active AI Models not found in database (MJ: AI Models): ${missing.join(', ')}`);
        }
        return resolved;
    }
}
