/**
 * @fileoverview Read-only Remote Operation `Testing.GetBenchmarkLeaderboard`.
 *
 * Discovers benchmark definitions (e.g. shipped `mj-bench/definitions/*.json` and live
 * database suites) and returns the active benchmark's Leaderboard + History payloads so the
 * Testing Workbench `Benchmarks` view loads rich, real results automatically without manual
 * JSON pasting.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    BaseRemotableOperation,
    IRunViewProvider,
    RemoteOperationError,
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RemoteOpServerContext,
} from '@memberjunction/core';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import {
    TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
    type BenchmarkDefinition,
    type BenchmarkDefinitionSummary,
    type BenchmarkRunArtifact,
    type GetBenchmarkLeaderboardInput,
    type GetBenchmarkLeaderboardOutput,
    type Leaderboard,
    type LeaderboardEntry,
    type LeaderboardHistory,
} from '@memberjunction/testing-engine-base';

const TESTING_BENCHMARK_READ_SCOPE = 'testing:benchmark:read';
const MAX_REPO_SEARCH_DEPTH = 6; // Maximum ancestor directories walked from process.cwd() to locate mj-bench/
const LIVE_DB_BENCHMARK_ID = 'live-suite-runs';
const MAX_LIVE_SUITE_RUNS = 200; // Bounded query window for live suite-run aggregation
const MS_PER_SECOND = 1000; // Convert duration seconds to milliseconds for latency stats
const SCORE_SCALE = 100; // Convert [0, 1] pass rates to [0, 100] index scale

interface SuiteRunProjection {
    ID: string;
    SuiteID: string;
    Suite: string | null;
    Status: string | null;
    StartedAt: string | Date | null;
    PassedTests: number | null;
    FailedTests: number | null;
    TotalTests: number | null;
    TotalCostUSD: number | null;
    TotalDurationSeconds: number | null;
    GitCommit: string | null;
    AgentVersion: string | null;
    Tags: string | null;
}

interface DiscoveredDefinition {
    Summary: BenchmarkDefinitionSummary;
    FilePath: string;
    Definition: BenchmarkDefinition;
}

function asRunViewProvider(provider: IMetadataProvider): IRunViewProvider {
    return provider as unknown as IRunViewProvider;
}

function assertCallerCanReadBenchmarks(provider: IMetadataProvider, user: UserInfo): void {
    const entity = provider.Entities.find((e) => e.Name === 'MJ: Test Suite Runs');
    if (!entity) {
        return;
    }
    const perms = entity.GetUserPermisions(user);
    if (!perms.CanRead) {
        throw new RemoteOperationError(
            'FORBIDDEN',
            'Caller does not have read permission on MJ: Test Suite Runs.',
        );
    }
}

function findRepoRootWithBenchDir(startDir: string): string | null {
    let current = path.resolve(startDir);
    for (let depth = 0; depth <= MAX_REPO_SEARCH_DEPTH; depth++) {
        const candidate = path.join(current, 'mj-bench', 'definitions');
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    return null;
}

function readJsonFile<T>(filePath: string): T | null {
    try {
        if (!fs.existsSync(filePath)) {
            return null;
        }
        const raw = fs.readFileSync(filePath, 'utf8');
        return SafeJSONParse<T>(raw, false);
    } catch {
        return null;
    }
}

function discoverRepositoryDefinitions(repoRoot: string): DiscoveredDefinition[] {
    const defsDir = path.join(repoRoot, 'mj-bench', 'definitions');
    if (!fs.existsSync(defsDir)) {
        return [];
    }
    const files = fs.readdirSync(defsDir).filter((f) => f.endsWith('.json')).sort();
    const discovered: DiscoveredDefinition[] = [];
    for (const file of files) {
        const fullPath = path.join(defsDir, file);
        const parsed = readJsonFile<BenchmarkDefinition>(fullPath);
        if (!parsed || !parsed.name || !Array.isArray(parsed.pillars)) {
            continue;
        }
        const id = file.replace(/\.json$/i, '');
        const targetCount = parsed.pillars.reduce(
            (sum, p) => sum + (Array.isArray(p.targets) ? p.targets.length : 0),
            0,
        );
        discovered.push({
            FilePath: fullPath,
            Definition: parsed,
            Summary: {
                Id: id,
                Name: parsed.name,
                Version: parsed.benchmarkVersion || '1.0.0',
                Description: parsed.description || '',
                Source: 'repository',
                PillarCount: parsed.pillars.length,
                TargetCount: targetCount,
            },
        });
    }
    return discovered;
}

function hydrateEntryTargetScores(repoRoot: string, entry: LeaderboardEntry): LeaderboardEntry {
    if (Array.isArray(entry.targetScores) && entry.targetScores.length > 0) {
        return entry;
    }
    if (!entry.runPath) {
        return entry;
    }
    const resolved = path.resolve(repoRoot, entry.runPath);
    const allowedPrefix = path.resolve(repoRoot, 'mj-bench') + path.sep;
    if (!resolved.startsWith(allowedPrefix)) {
        return entry;
    }
    const artifact = readJsonFile<BenchmarkRunArtifact>(resolved);
    if (!artifact || !Array.isArray(artifact.targetScores)) {
        return entry;
    }
    return {
        ...entry,
        targetScores: artifact.targetScores,
        pillarScores: entry.pillarScores?.length ? entry.pillarScores : artifact.pillarScores,
    };
}

function parseTags(raw: string | null): string[] {
    if (!raw) {
        return [];
    }
    const parsed = SafeJSONParse<unknown>(raw, false);
    if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === 'string');
    }
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function extractConfigSlug(row: SuiteRunProjection): { slug: string; name: string } {
    const tags = parseTags(row.Tags);
    const configTag = tags.find((t) => t.toLowerCase().startsWith('config:'));
    if (configTag) {
        const slug = configTag.slice('config:'.length).trim().toLowerCase() || 'default';
        const name = slug.charAt(0).toUpperCase() + slug.slice(1);
        return { slug, name };
    }
    const version = row.AgentVersion?.trim();
    if (version) {
        return { slug: version.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), name: version };
    }
    return { slug: 'default', name: 'Default' };
}

function computePercentile(values: readonly number[], quantile: number): number {
    if (values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1));
    return sorted[idx];
}

function buildLiveDbLeaderboard(rows: readonly SuiteRunProjection[]): {
    Leaderboard: Leaderboard;
    History: LeaderboardHistory;
} {
    const byConfig = new Map<string, { name: string; runs: SuiteRunProjection[] }>();
    for (const row of rows) {
        const { slug, name } = extractConfigSlug(row);
        const bucket = byConfig.get(slug) ?? { name, runs: [] };
        bucket.runs.push(row);
        byConfig.set(slug, bucket);
    }

    const entries: LeaderboardEntry[] = [];
    for (const [slug, group] of byConfig.entries()) {
        const totalTests = group.runs.reduce((s, r) => s + (r.TotalTests ?? 0), 0);
        const passedTests = group.runs.reduce((s, r) => s + (r.PassedTests ?? 0), 0);
        const passRatePct = totalTests > 0 ? (passedTests / totalTests) * SCORE_SCALE : 0;
        const durationsMs = group.runs
            .map((r) => (r.TotalDurationSeconds != null ? r.TotalDurationSeconds * MS_PER_SECOND : null))
            .filter((v): v is number => v != null && Number.isFinite(v));
        const totalCostUsd = group.runs.reduce((s, r) => s + (r.TotalCostUSD ?? 0), 0);
        const latest = group.runs[0];
        const mjVersion = latest?.AgentVersion?.trim() || 'live';
        const runDate = latest?.StartedAt ? new Date(latest.StartedAt).toISOString() : new Date().toISOString();

        // Build per-suite target scores so heatmap renders live DB suites cleanly
        const bySuite = new Map<string, SuiteRunProjection[]>();
        for (const r of group.runs) {
            const suiteName = r.Suite?.trim() || r.SuiteID;
            const list = bySuite.get(suiteName) ?? [];
            list.push(r);
            bySuite.set(suiteName, list);
        }
        const targetScores = Array.from(bySuite.entries()).map(([suiteName, suiteRuns]) => {
            const stTotal = suiteRuns.reduce((s, r) => s + (r.TotalTests ?? 0), 0);
            const stPass = suiteRuns.reduce((s, r) => s + (r.PassedTests ?? 0), 0);
            const stDur = suiteRuns
                .map((r) => (r.TotalDurationSeconds != null ? r.TotalDurationSeconds * MS_PER_SECOND : null))
                .filter((v): v is number => v != null && Number.isFinite(v));
            const stCost = suiteRuns.reduce((s, r) => s + (r.TotalCostUSD ?? 0), 0);
            const pct = stTotal > 0 ? (stPass / stTotal) * SCORE_SCALE : 0;
            return {
                targetId: suiteRuns[0].SuiteID,
                targetName: suiteName,
                pillarId: 'live-suites',
                kind: 'agent' as const,
                score: Number(pct.toFixed(2)),
                passK: Number(pct.toFixed(2)),
                latencyP50Ms: Math.round(computePercentile(stDur, 0.5)),
                latencyP95Ms: Math.round(computePercentile(stDur, 0.95)),
                totalCostUsd: Number(stCost.toFixed(4)),
                trialsExecuted: stTotal,
                trialsPassed: stPass,
            };
        });

        const valueScore = totalCostUsd > 0 ? Number((passRatePct / Math.max(0.1, 1 + Math.log10(1 + totalCostUsd))).toFixed(2)) : Number(passRatePct.toFixed(2));
        entries.push({
            rank: 0,
            benchmarkRunId: latest?.ID ?? slug,
            configSlug: slug,
            aiConfigurationName: group.name,
            mjVersion,
            gitSha: latest?.GitCommit?.trim() ?? '',
            runDate,
            status: 'complete',
            coverageRatio: 1,
            intelligenceIndex: Number(passRatePct.toFixed(2)),
            reliabilityPassK: Number(passRatePct.toFixed(2)),
            latencyP50Ms: Math.round(computePercentile(durationsMs, 0.5)),
            latencyP95Ms: Math.round(computePercentile(durationsMs, 0.95)),
            totalCostUsd: Number(totalCostUsd.toFixed(4)),
            valueScore,
            paretoOptimal: false,
            paretoRank: 1,
            pillarScores: [
                {
                    pillarId: 'live-suites',
                    pillarName: 'Executed Test Suites',
                    weight: 1,
                    tier: 1,
                    intelligenceIndex: Number(passRatePct.toFixed(2)),
                    reliabilityPassK: Number(passRatePct.toFixed(2)),
                    latencyP50Ms: Math.round(computePercentile(durationsMs, 0.5)),
                    latencyP95Ms: Math.round(computePercentile(durationsMs, 0.95)),
                    totalCostUsd: Number(totalCostUsd.toFixed(4)),
                    targetCount: targetScores.length,
                    evaluatedCount: targetScores.length,
                },
            ],
            targetScores,
        });
    }

    entries.sort((a, b) => b.intelligenceIndex - a.intelligenceIndex);
    // Mark non-dominated entries on (higher intelligenceIndex, lower totalCostUsd) as Pareto optimal
    for (let i = 0; i < entries.length; i++) {
        entries[i].rank = i + 1;
        const dominated = entries.some(
            (other, j) =>
                j !== i &&
                other.intelligenceIndex >= entries[i].intelligenceIndex &&
                other.totalCostUsd <= entries[i].totalCostUsd &&
                (other.intelligenceIndex > entries[i].intelligenceIndex ||
                    other.totalCostUsd < entries[i].totalCostUsd),
        );
        entries[i].paretoOptimal = !dominated;
        entries[i].paretoRank = dominated ? 2 : 1;
    }

    const now = new Date().toISOString();
    const leaderboard: Leaderboard = {
        version: '1.0.0',
        generatedAt: now,
        latestMjVersion: entries[0]?.mjVersion ?? null,
        entries,
    };
    const history: LeaderboardHistory = {
        version: '1.0.0',
        generatedAt: now,
        latestMjVersion: entries[0]?.mjVersion ?? null,
        entries,
    };
    return { Leaderboard: leaderboard, History: history };
}

/**
 * `Testing.GetBenchmarkLeaderboard` — strictly read-only remote operation returning
 * available benchmark definitions plus the active benchmark's Leaderboard & History.
 */
@RegisterClass(BaseRemotableOperation, TESTING_GET_BENCHMARK_LEADERBOARD_KEY)
export class TestingGetBenchmarkLeaderboardOperation extends BaseRemotableOperation<
    GetBenchmarkLeaderboardInput,
    GetBenchmarkLeaderboardOutput
> {
    public readonly OperationKey = TESTING_GET_BENCHMARK_LEADERBOARD_KEY;
    public readonly RequiredScope = TESTING_BENCHMARK_READ_SCOPE;
    public readonly AuthorizedWriteEntities: readonly string[] = [];
    public readonly ExposeAsAgentTool = false;
    public readonly ExposeAsMCPTool = false;

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: GetBenchmarkLeaderboardInput,
        user: UserInfo,
        _context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user?.ID) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                'Authentication is required to read benchmark leaderboards.',
            );
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                'Magic-link callers cannot access benchmark leaderboards.',
            );
        }
        return true;
    }

    protected override async InternalExecute(
        input: GetBenchmarkLeaderboardInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GetBenchmarkLeaderboardOutput> {
        assertCallerCanReadBenchmarks(provider, user);

        const repoRoot = findRepoRootWithBenchDir(process.cwd());
        const repoDefs = repoRoot ? discoverRepositoryDefinitions(repoRoot) : [];
        const definitions: BenchmarkDefinitionSummary[] = repoDefs.map((d) => d.Summary);

        // Always expose live DB suite aggregation as a generic selectable benchmark option
        const rv = new RunView(asRunViewProvider(provider));
        const suiteRunsRes = await rv.RunView<SuiteRunProjection>(
            {
                EntityName: 'MJ: Test Suite Runs',
                Fields: [
                    'ID',
                    'SuiteID',
                    'Suite',
                    'Status',
                    'StartedAt',
                    'PassedTests',
                    'FailedTests',
                    'TotalTests',
                    'TotalCostUSD',
                    'TotalDurationSeconds',
                    'GitCommit',
                    'AgentVersion',
                    'Tags',
                ],
                ExtraFilter: `Status IN ('Completed','Failed','Passed')`,
                OrderBy: 'StartedAt DESC',
                MaxRows: MAX_LIVE_SUITE_RUNS,
                ResultType: 'simple',
            },
            user,
        );
        const liveRows = suiteRunsRes.Success ? (suiteRunsRes.Results ?? []) : [];
        if (liveRows.length > 0) {
            const uniqueSuites = new Set(liveRows.map((r) => r.SuiteID));
            definitions.push({
                Id: LIVE_DB_BENCHMARK_ID,
                Name: 'Live Suite Runs (Database)',
                Version: 'live',
                Description: 'Real-time aggregation across completed Test Suite Runs in this workspace database.',
                Source: 'database',
                PillarCount: 1,
                TargetCount: uniqueSuites.size,
            });
        }

        const requestedId = input?.BenchmarkId?.trim() || definitions[0]?.Id || LIVE_DB_BENCHMARK_ID;
        const activeDef = definitions.find((d) => d.Id === requestedId) ?? definitions[0];
        const activeId = activeDef?.Id ?? requestedId;

        if (activeDef?.Source === 'repository' && repoRoot) {
            const latestPath = path.join(repoRoot, 'mj-bench', 'leaderboard', 'latest.json');
            const historyPath = path.join(repoRoot, 'mj-bench', 'leaderboard', 'history.json');
            const rawLatest = readJsonFile<Leaderboard>(latestPath);
            const rawHistory = readJsonFile<LeaderboardHistory>(historyPath);
            if (rawLatest && Array.isArray(rawLatest.entries) && rawLatest.entries.length > 0) {
                const hydratedLatest: Leaderboard = {
                    ...rawLatest,
                    entries: rawLatest.entries.map((entry) => hydrateEntryTargetScores(repoRoot, entry)),
                };
                return {
                    Definitions: definitions,
                    ActiveBenchmarkId: activeId,
                    Leaderboard: hydratedLatest,
                    History: rawHistory ?? { ...hydratedLatest },
                    Source: 'artifact',
                };
            }
        }

        if (liveRows.length > 0) {
            const aggregated = buildLiveDbLeaderboard(liveRows);
            return {
                Definitions: definitions,
                ActiveBenchmarkId: activeId,
                Leaderboard: aggregated.Leaderboard,
                History: aggregated.History,
                Source: 'live-db',
            };
        }

        return {
            Definitions: definitions,
            ActiveBenchmarkId: activeId,
            Leaderboard: null,
            History: null,
            Source: 'none',
        };
    }
}

/** Ensures `Testing.GetBenchmarkLeaderboard` decorator is evaluated. */
export function LoadGetBenchmarkLeaderboardOperation(): void {
    void TestingGetBenchmarkLeaderboardOperation;
}
