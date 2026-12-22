/**
 * @fileoverview MJ Bench CLI command implementations (`mj test bench run|export|leaderboard|compare`).
 * @module @memberjunction/testing-cli
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import {
    CompareBenchmarkRuns,
    ComputeBenchmarkIndices,
    ExportBenchmarkRun,
    FindBaselineInLeaderboard,
    LoadBenchmarkConfigsIndex,
    LoadBenchmarkDefinition,
    MJ_BENCH_DIR_NAME,
    MJ_BENCH_SCHEMA_VERSION,
    BuildBenchmarkConfigSlug,
    RegenerateLeaderboards,
    TestEngine,
    type TargetScoreInput,
    type TestSuiteRunResult,
} from '@memberjunction/testing-engine';
import type {
    BenchmarkComparison,
    BenchmarkDefinition,
    BenchmarkRunArtifact,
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
    SkipExport?: boolean;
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
}

/** Options for `mj test bench leaderboard`. */
export interface MJBenchLeaderboardOptions {
    OutputDir?: string;
    Format?: 'table' | 'json';
}

/** Options for `mj test bench compare`. */
export interface MJBenchCompareOptions {
    Baseline: string;
    Candidate: string;
    Definition?: string;
    ConfigSlug?: string;
    Format?: 'text' | 'json';
}

interface AIConfigRow {
    ID: string;
    Name: string;
    Status: string | null;
}

interface SuiteRunRow {
    ID: string;
    SuiteID: string;
    Suite: string | null;
    StartedAt: string | Date | null;
    RunContextDetails: string | null;
    Status: string | null;
}

interface TestRunRow {
    ID: string;
    TestSuiteRunID: string | null;
    Test: string | null;
    Status: string | null;
    Score: number | null;
    DurationSeconds: number | null;
    CostUSD: number | null;
    TargetType: string | null;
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

/**
 * Maps suite run results into normalized per-target scores aligned with the benchmark definition.
 */
export function BuildTargetScoresFromSuiteResults(
    definition: BenchmarkDefinition,
    suiteResults: readonly TestSuiteRunResult[],
): TargetScoreInput[] {
    const targetsByName = new Map<string, BenchmarkDefinition['pillars'][number]['targets'][number]>();
    for (const pillar of definition.pillars) {
        for (const target of pillar.targets) {
            targetsByName.set(target.name.trim().toLowerCase(), target);
        }
    }

    const grouped = new Map<string, Array<{ score: number; passed: boolean; durationMs: number; cost: number; runId: string }>>();
    for (const suite of suiteResults) {
        for (const tr of suite.testResults) {
            const normalizedName = tr.testName.trim().toLowerCase();
            const matchedTarget = matchTarget(normalizedName, targetsByName);
            if (!matchedTarget) continue;
            const list = grouped.get(matchedTarget.id) ?? [];
            list.push({
                score: tr.score * 100,
                passed: tr.status === 'Passed',
                durationMs: tr.durationMs,
                cost: tr.totalCost,
                runId: tr.testRunId,
            });
            grouped.set(matchedTarget.id, list);
        }
    }

    const out: TargetScoreInput[] = [];
    for (const [targetId, trials] of grouped) {
        if (trials.length === 0) continue;
        const avgScore = trials.reduce((acc, t) => acc + t.score, 0) / trials.length;
        const passedCount = trials.filter((t) => t.passed).length;
        const allPassed = passedCount === trials.length;
        const durations = trials.map((t) => t.durationMs);
        out.push({
            targetId,
            score: avgScore,
            passK: allPassed ? 100 : 0,
            latencyP50Ms: percentile(durations, 50),
            latencyP95Ms: percentile(durations, 95),
            totalCostUsd: trials.reduce((acc, t) => acc + t.cost, 0),
            trialsExecuted: trials.length,
            trialsPassed: passedCount,
            testRunIds: trials.map((t) => t.runId),
        });
    }
    return out;
}

function matchTarget(
    testNameLower: string,
    targetsByName: Map<string, BenchmarkDefinition['pillars'][number]['targets'][number]>,
): BenchmarkDefinition['pillars'][number]['targets'][number] | undefined {
    const exact = targetsByName.get(testNameLower);
    if (exact) return exact;
    for (const [name, target] of targetsByName) {
        if (testNameLower.includes(name)) return target;
    }
    return undefined;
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
        `  Tier-1 Critical Regressions: ${comparison.tier1CriticalRegressions.length}`,
    ];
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
 */
export function LoadComparableRun(
    filePath: string,
    configSlug?: string,
): BenchmarkRunArtifact | LeaderboardEntry {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8')) as
        | BenchmarkRunArtifact
        | Leaderboard;
    if ('entries' in parsed) {
        const entry = FindBaselineInLeaderboard(parsed, configSlug ?? '');
        if (!entry) {
            throw new Error(`Leaderboard '${filePath}' contains no entries to compare against.`);
        }
        return entry;
    }
    return parsed;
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
            const matchingSuites = engine.TestSuites.filter((s) =>
                s.Name.toLowerCase().startsWith(suitePrefix.toLowerCase()),
            );
            if (matchingSuites.length === 0) {
                throw new Error(`No test suites found matching prefix '${suitePrefix}'.`);
            }

            const benchmarkRunId = `mjb-${Date.now()}`;
            for (const cfg of resolvedConfigs) {
                const suiteResults: TestSuiteRunResult[] = [];
                for (const suite of matchingSuites) {
                    const result = await engine.RunSuite(
                        suite.ID,
                        {
                            aiConfigurationId: cfg.ID,
                            aiConfigurationName: cfg.Name,
                            mjVersion,
                            gitSha,
                            benchmarkRunId,
                            repeatCountOverride: options.K,
                            budgetCapUSD: options.MaxCostUsd,
                            passAtKValues: [1, options.K],
                            configOverride: options.TimeoutMs ? { maxExecutionTime: options.TimeoutMs } : undefined,
                        },
                        user,
                    );
                    suiteResults.push(result);
                }

                if (!options.SkipExport) {
                    const computed = ComputeBenchmarkIndices(
                        definition,
                        BuildTargetScoresFromSuiteResults(definition, suiteResults),
                    );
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
                        judgeConfigName: definition.judgeConfigName,
                        kTrials: options.K,
                        suiteRunIds: suiteResults.map((s) => s.suiteRunId),
                        indices: computed.indices,
                        pillarScores: computed.pillarScores,
                        targetScores: computed.targetScores,
                    };
                    const exported = ExportBenchmarkRun(repoRoot, artifact);
                    console.log(`Exported ${cfg.Name} -> ${exported.relativePath}`);
                }
            }

            if (!options.SkipExport) {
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
     * in `RunContextDetails` JSON into `mj-bench/runs/<mjVersion>/`.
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
                    Fields: ['ID', 'SuiteID', 'Suite', 'StartedAt', 'RunContextDetails', 'Status'],
                    ExtraFilter: filterParts.join(' AND '),
                    OrderBy: 'StartedAt ASC',
                    ResultType: 'simple',
                },
                user,
            );
            if (!suiteRunsRes.Success) {
                throw new Error(suiteRunsRes.ErrorMessage || 'Failed to query MJ: Test Suite Runs.');
            }

            for (const suiteRun of suiteRunsRes.Results) {
                const ctx = SafeJSONParse<RunContextDetails>(suiteRun.RunContextDetails ?? '');
                if (!ctx?.aiConfigurationId || !ctx.aiConfigurationName) continue;

                const testRunsRes = await rv.RunView<TestRunRow>(
                    {
                        EntityName: 'MJ: Test Runs',
                        Fields: ['ID', 'TestSuiteRunID', 'Test', 'Status', 'Score', 'DurationSeconds', 'CostUSD', 'TargetType'],
                        ExtraFilter: `TestSuiteRunID='${EscapeSQLString(suiteRun.ID)}'`,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (!testRunsRes.Success || testRunsRes.Results.length === 0) continue;

                const syntheticSuite: TestSuiteRunResult = {
                    suiteRunId: suiteRun.ID,
                    suiteId: suiteRun.SuiteID,
                    suiteName: suiteRun.Suite ?? '',
                    status: 'Completed',
                    passedTests: testRunsRes.Results.filter((r) => r.Status === 'Passed').length,
                    failedTests: testRunsRes.Results.filter((r) => r.Status !== 'Passed' && r.Status !== 'Skipped').length,
                    totalTests: testRunsRes.Results.length,
                    averageScore: 0,
                    durationMs: 0,
                    totalCost: 0,
                    startedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                    completedAt: new Date(suiteRun.StartedAt ?? Date.now()),
                    testResults: testRunsRes.Results.map((r) => ({
                        testRunId: r.ID,
                        testId: r.ID,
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
                    })),
                };

                const computed = ComputeBenchmarkIndices(
                    definition,
                    BuildTargetScoresFromSuiteResults(definition, [syntheticSuite]),
                );
                const artifact: BenchmarkRunArtifact = {
                    schemaVersion: MJ_BENCH_SCHEMA_VERSION,
                    benchmarkRunId: ctx.benchmarkRunId ?? suiteRun.ID,
                    benchmarkVersion: definition.benchmarkVersion,
                    mjVersion: ctx.mjVersion ?? defaultMjVersion,
                    gitSha: ctx.gitSha ?? ResolveBenchGitSha(),
                    runDate: new Date(suiteRun.StartedAt ?? Date.now()).toISOString(),
                    configSlug: BuildBenchmarkConfigSlug(ctx.aiConfigurationName),
                    aiConfigurationId: ctx.aiConfigurationId,
                    aiConfigurationName: ctx.aiConfigurationName,
                    judgeConfigName: definition.judgeConfigName,
                    ...(ctx.resolvedModels ? { resolvedModels: ctx.resolvedModels } : {}),
                    kTrials: 1,
                    suiteRunIds: [suiteRun.ID],
                    indices: computed.indices,
                    pillarScores: computed.pillarScores,
                    targetScores: computed.targetScores,
                };
                const exported = ExportBenchmarkRun(repoRoot, artifact);
                console.log(`Exported ${suiteRun.ID} -> ${exported.relativePath}`);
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
        const result = RegenerateLeaderboards(repoRoot);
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
        const comparison = CompareBenchmarkRuns(baseline, candidate, definition.thresholds);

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
            `  Judge Config:  ${definition.judgeConfigName}`,
            `  MJ Version:    ${mjVersion}`,
            `  Git SHA:       ${gitSha.slice(0, 7)}`,
            `  Suite Prefix:  ${suitePrefix}`,
            `  Configs (${configs.length}):  ${configs.join(', ')}`,
            `  Targets:       ${totalTargets} across ${definition.pillars.length} pillars (k=${kTrials})`,
            ...(options.MaxCostUsd !== undefined ? [`  Max Cost USD:  $${options.MaxCostUsd.toFixed(2)}`] : []),
            ...(options.TimeoutMs !== undefined ? [`  Timeout (ms):  ${options.TimeoutMs}`] : []),
            `  Skip Export:   ${Boolean(options.SkipExport)}`,
        ].join('\n');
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
