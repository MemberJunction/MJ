/**
 * @fileoverview MJ Bench CLI command implementations (`mj test bench run|export|leaderboard|compare`).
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
    CompareBenchmarkRuns,
    ComputeBenchmarkIndices,
    ExportBenchmarkRun,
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
import type {
    BenchmarkComparison,
    BenchmarkDefinition,
    BenchmarkRunArtifact,
    BenchmarkTargetDefinition,
    Leaderboard,
    LeaderboardEntry,
    RunContextDetails,
} from '@memberjunction/testing-engine-base';
import { CloseMJProvider, GetContextUser, GetMJProvider, InitializeMJProvider } from '../lib/mj-provider';
import { FlushAndExit } from '../utils/flush-and-exit';

/** Default trials per target when `--k` is omitted. */
export const DEFAULT_MJ_BENCH_K_TRIALS = 3; // Matches standard MJ Bench pass^3 reliability protocol

/** Default relative path to the immutable v1.0 benchmark definition manifest. */
export const DEFAULT_MJ_BENCH_DEFINITION = path.join(MJ_BENCH_DIR_NAME, 'definitions', 'mj-bench-v1.0.json');

/** Default suite prefix used to discover MJ Bench suites in the database. */
export const DEFAULT_MJ_BENCH_SUITE_PREFIX = 'MJ Bench';

/** Options for `mj test bench run`. */
export interface MJBenchRunOptions {
    Configs: string;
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
}

/** Options for `mj test bench compare`. */
export interface MJBenchCompareOptions {
    Baseline: string;
    Candidate: string;
    Definition?: string;
    ConfigSlug?: string;
    Format?: 'text' | 'json';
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

interface AIConfigParamRow {
    ConfigurationID: string;
    Name: string;
    Value: string | null;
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

/**
 * Computes a percentile (0..100) over a numeric list using nearest-rank interpolation.
 */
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

/**
 * Computes binomial coefficient ratio `C(passed, k) / C(executed, k)` for `pass^k`
 * reliability when `executed >= k`, avoiding factorial overflow via multiplicative terms.
 */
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
 * (using the mode; breaking ties in favor of the larger count). Never hardcodes `1` when
 * repeated trials exist.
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
 * Resolves a test run result to a benchmark target with strict priority and reports how it matched:
 * 1. Explicit `targetId` match (`'explicit-id'`)
 * 2. Exact normalized `target.suiteName` match (`'suite-name'`)
 * 3. Exact normalized `target.name` or `target.id` match (`'name-exact'`)
 * 4. Longest word-boundary match across all targets (`'name-boundary'`)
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
 * Resolves a test run result to a benchmark target with strict priority:
 * 1. Explicit `targetId` or `target.suiteName` match (exact normalized)
 * 2. Exact normalized `target.name` or `target.id` match
 * 3. Longest word-boundary match across all targets (never matching substrings inside words
 *    or preferring `"Research Agent"` over `"File Research Agent"`).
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
 * Registers each test key before skipping skipped trials so an all-skipped test marks its target
 * `incomplete`. Computes `pass^k` per test (requiring `k` executed non-skipped trials) and emits
 * warnings whenever falling back to name matching instead of explicit target IDs or suite names.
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
    const rows = leaderboard.entries.map((entry) => [
        String(entry.rank).padEnd(5),
        entry.aiConfigurationName.slice(0, 27).padEnd(28),
        entry.mjVersion.slice(0, 11).padEnd(12),
        entry.intelligenceIndex.toFixed(1).padStart(7),
        `${entry.reliabilityPassK.toFixed(1)}%`.padStart(8),
        Math.round(entry.latencyP50Ms).toString().padStart(8),
        Math.round(entry.latencyP95Ms).toString().padStart(8),
        `$${entry.totalCostUsd.toFixed(3)}`.padStart(9),
        entry.valueScore.toFixed(1).padStart(7),
        entry.paretoOptimal ? '★ #1' : `#${entry.paretoRank}`,
    ].join(' '));
    return [header, divider, ...rows].join('\n');
}

/**
 * Formats a benchmark regression comparison result for CLI output.
 */
export function FormatComparisonReport(comparison: BenchmarkComparison): string {
    const status = comparison.passed ? 'PASS' : 'FAIL';
    const sign = comparison.headlineDeltaPoints >= 0 ? '+' : '';
    const lines = [
        `MJ Bench Compare: ${status}`,
        `  Baseline:  ${comparison.baselineLabel} (${comparison.baselineIntelligenceIndex.toFixed(2)})`,
        `  Candidate: ${comparison.candidateLabel} (${comparison.candidateIntelligenceIndex.toFixed(2)})`,
        `  Delta:     ${sign}${comparison.headlineDeltaPoints.toFixed(2)} pts (max drop: ${comparison.maxHeadlineDropPoints} pts)`,
        `  Tier-1 Critical Regressions: ${comparison.tier1CriticalRegressions.length}${comparison.maxCriticalDropPoints !== undefined ? ` (tolerance: ${comparison.maxCriticalDropPoints} pts)` : ''}`,
    ];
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
            if (target.critical || pillar.tier === 1) {
                if (target.critical) {
                    ids.push(target.id);
                }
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

/**
 * Orchestrates `mj test bench run|export|leaderboard|compare`.
 */
export class MJBenchCommand {
    /**
     * Executes an MJ Bench matrix run across one or more `MJ: AI Configurations`.
     */
    public async Run(options: MJBenchRunOptions): Promise<void> {
        const repoRoot = ResolveBenchRepoRoot(options.OutputDir);
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);
        const configNames = ParseBenchConfigList(options.Configs);
        if (configNames.length === 0) {
            throw new Error('At least one configuration must be supplied via --configs.');
        }

        const mjVersion = ResolveBenchMjVersion(repoRoot, options.MjVersion);
        const gitSha = options.GitSha?.trim() || ResolveBenchGitSha();
        const suitePrefix = options.SuitePrefix ?? DEFAULT_MJ_BENCH_SUITE_PREFIX;

        if (options.DryRun) {
            console.log(this.formatDryRunPlan(definition, configNames, options.K, mjVersion, gitSha, suitePrefix, options));
            return;
        }

        await InitializeMJProvider();
        try {
            const user = await GetContextUser();
            const engine = TestEngine.Instance;
            await engine.Config(false, user);

            const resolvedConfigs = await this.resolveAIConfigurations(configNames, repoRoot, user);
            const judgeConfig = await this.resolveJudgeConfiguration(
                options.JudgeConfig,
                definition.judgeConfigName,
                user,
            );
            const declaredModelsByConfig = await this.loadDeclaredModelsByConfig(
                resolvedConfigs.map((c) => c.ID),
                user,
            );
            const matchingSuites = engine.TestSuites.filter((s) =>
                s.Name.toLowerCase().startsWith(suitePrefix.toLowerCase()),
            );
            if (matchingSuites.length === 0) {
                throw new Error(`No test suites found matching prefix '${suitePrefix}'.`);
            }

            const benchmarkRunId = `mjb-${Date.now()}`;
            const writtenArtifacts: string[] = [];

            for (const cfg of resolvedConfigs) {
                const suiteResults: TestSuiteRunResult[] = [];
                for (const suite of matchingSuites) {
                    const result = await engine.RunSuite(
                        suite.ID,
                        {
                            aiConfigurationId: cfg.ID,
                            aiConfigurationName: cfg.Name,
                            ...(judgeConfig
                                ? { judgeConfigurationId: judgeConfig.ID, judgeConfigurationName: judgeConfig.Name }
                                : {}),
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

                if (!options.SkipExport) {
                    const mapped = BuildTargetScoresFromSuiteResults(definition, suiteResults, options.K);
                    const computed = ComputeBenchmarkIndices(definition, mapped.TargetScores);
                    const resolvedModels = [...new Set(
                        suiteResults.flatMap((s) => s.resolvedModels ?? []).map((m) => m.trim()).filter(Boolean),
                    )];
                    const resolvedDecisionModels = [...new Set(
                        suiteResults.flatMap((s) => s.resolvedDecisionModels ?? []).map((m) => m.trim()).filter(Boolean),
                    )];
                    const declared = declaredModelsByConfig.get(cfg.ID.toLowerCase());
                    const verification = VerifyBenchmarkConfigMatch({
                        aiConfigurationName: cfg.Name,
                        primaryModels: declared?.primaryModels,
                        fallbackModels: declared?.fallbackModels,
                        decisionModels: declared?.decisionModels,
                        resolvedModels,
                        resolvedDecisionModels,
                    });
                    const judgeTelemetry = await this.collectJudgeTelemetry(suiteResults, user);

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
                            `[MJ Bench WARNING] ${mapped.UnmatchedTests.length} unmatched test(s) for ${cfg.Name}: ${mapped.UnmatchedTests.join(', ')}`,
                        );
                    }

                    const anyTruncated = suiteResults.some((s) => s.truncated === true);
                    const anySkipped = suiteResults.some((s) => (s.skippedTests ?? 0) > 0);
                    const incompleteTargets = [...new Set([...mapped.IncompleteTargets, ...computed.incompleteTargets])];
                    const artifact: BenchmarkRunArtifact = {
                        schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                        benchmarkRunId: `${benchmarkRunId}-${BuildBenchmarkConfigSlug(cfg.Name)}`,
                        benchmarkVersion: definition.benchmarkVersion,
                        mjVersion,
                        gitSha,
                        runDate: new Date().toISOString(),
                        configSlug: BuildBenchmarkConfigSlug(cfg.Name),
                        aiConfigurationId: cfg.ID,
                        aiConfigurationName: cfg.Name,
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
                        status: incompleteTargets.length === 0 && !anyTruncated && !anySkipped ? computed.status : 'partial',
                        coverageRatio: computed.coverageRatio,
                        ...(mapped.UnmatchedTests.length > 0 ? { unmatchedTests: mapped.UnmatchedTests } : {}),
                        ...(incompleteTargets.length > 0 ? { incompleteTargets } : {}),
                        kTrials: options.K,
                        suiteRunIds: suiteResults.map((s) => s.suiteRunId),
                        indices: computed.indices,
                        pillarScores: computed.pillarScores,
                        targetScores: computed.targetScores,
                    };
                    const exported = ExportBenchmarkRun(repoRoot, artifact);
                    writtenArtifacts.push(exported.relativePath);
                    console.log(`Exported ${cfg.Name} -> ${exported.relativePath} (status=${artifact.status}, coverage=${(computed.coverageRatio * 100).toFixed(1)}%)`);
                }
            }

            if (options.ManifestPath) {
                const manifestAbs = path.resolve(options.ManifestPath);
                fs.mkdirSync(path.dirname(manifestAbs), { recursive: true });
                fs.writeFileSync(
                    manifestAbs,
                    `${JSON.stringify({ benchmarkRunId, artifacts: writtenArtifacts }, null, 2)}\n`,
                    'utf8',
                );
            }

            if (!options.SkipExport && !options.SkipLeaderboard) {
                const regen = RegenerateLeaderboards(repoRoot);
                console.log(FormatLeaderboardTable(regen.latest));
            }
        } finally {
            await CloseMJProvider();
        }
        await FlushAndExit(0);
    }

    /**
     * Exports existing database benchmark suite runs carrying `aiConfigurationId`
     * in `RunContextDetails` JSON, grouping by `(benchmarkRunId, aiConfigurationId)` so
     * each matrix cell produces a single merged `BenchmarkRunArtifact` with derived `kTrials`.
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

            const filterParts = ["RunContextDetails LIKE '%aiConfigurationId%'"];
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
                aiConfigurationId: string;
                aiConfigurationName: string;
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
                if (!ctx?.aiConfigurationId || !ctx.aiConfigurationName) continue;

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
                const groupKey = `${runIdKey}::${ctx.aiConfigurationId.toLowerCase()}`;
                const runDateIso = new Date(suiteRun.StartedAt ?? Date.now()).toISOString();
                let group = groups.get(groupKey);
                if (!group) {
                    group = {
                        benchmarkRunId: `${runIdKey}-${BuildBenchmarkConfigSlug(ctx.aiConfigurationName)}`,
                        aiConfigurationId: ctx.aiConfigurationId,
                        aiConfigurationName: ctx.aiConfigurationName,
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
                for (const m of ctx.resolvedModels ?? []) {
                    if (m?.trim()) group.resolvedModels.add(m.trim());
                }
                for (const dm of ctx.resolvedDecisionModels ?? []) {
                    if (dm?.trim()) group.resolvedDecisionModels.add(dm.trim());
                }
                group.suites.push(syntheticSuite);
            }

            const declaredByConfig = await this.loadDeclaredModelsByConfig(
                [...new Set([...groups.values()].map((g) => g.aiConfigurationId))],
                user,
            );

            for (const group of groups.values()) {
                const derivedK = group.requestedK ?? DeriveKTrialCount(group.suites);
                const mapped = BuildTargetScoresFromSuiteResults(definition, group.suites, derivedK);
                const computed = ComputeBenchmarkIndices(definition, mapped.TargetScores);
                const resolvedModels = [...group.resolvedModels];
                const resolvedDecisionModels = [...group.resolvedDecisionModels];
                const declared = declaredByConfig.get(group.aiConfigurationId.toLowerCase());
                const verification = VerifyBenchmarkConfigMatch({
                    aiConfigurationName: group.aiConfigurationName,
                    primaryModels: declared?.primaryModels,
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

                const artifact: BenchmarkRunArtifact = {
                    schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                    benchmarkRunId: group.benchmarkRunId,
                    benchmarkVersion: definition.benchmarkVersion,
                    mjVersion: group.mjVersion,
                    gitSha: group.gitSha,
                    runDate: group.runDate,
                    configSlug: BuildBenchmarkConfigSlug(group.aiConfigurationName),
                    aiConfigurationId: group.aiConfigurationId,
                    aiConfigurationName: group.aiConfigurationName,
                    judgeConfigName: group.judgeConfigName,
                    ...(resolvedModels.length > 0 ? { resolvedModels } : {}),
                    ...(resolvedDecisionModels.length > 0 ? { resolvedDecisionModels } : {}),
                    ...(typeof verification.verified === 'boolean' ? { configMatchVerified: verification.verified } : {}),
                    ...(verification.warnings.length > 0 ? { configMatchWarnings: verification.warnings } : {}),
                    status: incompleteTargets.length === 0 && !anyTruncated && !anySkipped ? computed.status : 'partial',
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
        const result = RegenerateLeaderboards(repoRoot, undefined, { includePartial: options.IncludePartial });
        if (options.Format === 'json') {
            console.log(JSON.stringify(result.latest, null, 2));
        } else {
            console.log(FormatLeaderboardTable(result.latest));
        }
        return result.latest;
    }

    /**
     * Compares a candidate run against a baseline run or leaderboard JSON file.
     * Returns `0` when all thresholds pass, `1` when a regression gate fails.
     */
    public Compare(options: MJBenchCompareOptions): number {
        const repoRoot = ResolveBenchRepoRoot();
        const definitionPath = path.resolve(repoRoot, options.Definition ?? DEFAULT_MJ_BENCH_DEFINITION);
        const definition = LoadBenchmarkDefinition(definitionPath);

        const candidate = LoadComparableRun(options.Candidate, options.ConfigSlug);
        const baseline = LoadComparableRun(options.Baseline, options.ConfigSlug ?? candidate.configSlug);
        const criticalTargetIds = collectCriticalTargetIds(definition);
        const comparison = CompareBenchmarkRuns(baseline, candidate, definition.thresholds, { criticalTargetIds });

        if (options.Format === 'json') {
            console.log(JSON.stringify(comparison, null, 2));
        } else {
            console.log(FormatComparisonReport(comparison));
        }
        return comparison.passed ? 0 : 1;
    }

    private formatDryRunPlan(
        definition: BenchmarkDefinition,
        configs: readonly string[],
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
            `  Configs (${configs.length}):  ${configs.join(', ')}`,
            `  Targets:       ${totalTargets} across ${definition.pillars.length} pillars (k=${kTrials})`,
            ...(options.MaxCostUsd !== undefined ? [`  Max Cost USD:  $${options.MaxCostUsd.toFixed(2)}`] : []),
            ...(options.TimeoutMs !== undefined ? [`  Timeout (ms):  ${options.TimeoutMs}`] : []),
            `  Skip Export:   ${Boolean(options.SkipExport)}`,
            `  Skip Board:    ${Boolean(options.SkipLeaderboard)}`,
        ].join('\n');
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
    ): Promise<Map<string, { primaryModels: string[]; fallbackModels: string[]; decisionModels: string[] }>> {
        const map = new Map<string, { primaryModels: string[]; fallbackModels: string[]; decisionModels: string[] }>();
        const uniqueIds = [...new Set(configIds.map((id) => id.trim()).filter(Boolean))];
        if (uniqueIds.length === 0) return map;

        const provider = GetMJProvider();
        const rv = RunView.FromMetadataProvider(provider);
        const quoted = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const res = await rv.RunView<AIConfigParamRow>(
            {
                EntityName: 'MJ: AI Configuration Params',
                Fields: ['ConfigurationID', 'Name', 'Value'],
                ExtraFilter: `ConfigurationID IN (${quoted}) AND Name IN ('MJBench.PrimaryModels', 'PreferredModelNames', 'MJBench.FallbackModels', 'MJBench.DecisionModels')`,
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
        const index = LoadBenchmarkConfigsIndex(repoRoot);
        const slugToName = new Map(index.configs.map((c) => [c.slug.toLowerCase(), c.aiConfigurationName]));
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
}
