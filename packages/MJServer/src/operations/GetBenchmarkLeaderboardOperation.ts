/**
 * @fileoverview Read-only Remote Operation `Testing.GetBenchmarkLeaderboard`.
 *
 * Discovers benchmark definitions (shipped `mj-bench/definitions/*.json` plus live
 * database suites) and returns the active benchmark's Leaderboard + History payloads so the
 * Testing Workbench `Benchmarks` view loads real results automatically without manual
 * JSON pasting.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
    BaseRemotableOperation,
    LogError,
    RemoteOperationError,
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RemoteOpServerContext,
} from '@memberjunction/core';
import { GroupByUUID, RegisterClass, SafeJSONParse, UUIDSet } from '@memberjunction/global';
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
const DEFAULT_MJ_BENCH_PREFIX = 'mj-bench';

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

interface CachedJsonEntry {
    MtimeMs: number;
    Value: unknown;
}

const jsonFileCache = new Map<string, CachedJsonEntry>();

function assertCallerCanReadBenchmarks(provider: IMetadataProvider, user: UserInfo): void {
    const entity = provider.Entities.find((e) => e.Name === 'MJ: Test Suite Runs');
    if (!entity) {
        throw new RemoteOperationError(
            'FORBIDDEN',
            'Benchmark metadata entity (MJ: Test Suite Runs) is unavailable; access denied.',
        );
    }
    const perms = entity.GetUserPermisions(user);
    if (!perms.CanRead) {
        throw new RemoteOperationError(
            'FORBIDDEN',
            'Caller does not have read permission on MJ: Test Suite Runs.',
        );
    }
}

async function isDirectory(dirPath: string): Promise<boolean> {
    try {
        const st = await fs.stat(dirPath);
        return st.isDirectory();
    } catch {
        return false;
    }
}

async function findBenchRoot(startDir: string): Promise<string | null> {
    const envDir = process.env.MJ_BENCH_DIR?.trim();
    if (envDir) {
        const resolvedEnv = path.resolve(envDir);
        if (await isDirectory(path.join(resolvedEnv, 'definitions'))) {
            return path.dirname(resolvedEnv);
        }
        if (await isDirectory(path.join(resolvedEnv, 'mj-bench', 'definitions'))) {
            return resolvedEnv;
        }
    }

    let current = path.resolve(startDir);
    for (let depth = 0; depth <= MAX_REPO_SEARCH_DEPTH; depth++) {
        if (await isDirectory(path.join(current, 'mj-bench', 'definitions'))) {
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

async function readJsonFile<T>(filePath: string): Promise<T | null> {
    try {
        const st = await fs.stat(filePath);
        const cached = jsonFileCache.get(filePath);
        if (cached && cached.MtimeMs === st.mtimeMs) {
            return cached.Value as T;
        }
        const raw = await fs.readFile(filePath, 'utf8');
        const parsed = SafeJSONParse<T>(raw, false);
        if (parsed == null) {
            LogError(`Testing.GetBenchmarkLeaderboard: failed to parse JSON artifact at ${filePath}`);
            return null;
        }
        jsonFileCache.set(filePath, { MtimeMs: st.mtimeMs, Value: parsed });
        return parsed;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code !== 'ENOENT') {
            LogError(`Testing.GetBenchmarkLeaderboard: error reading ${filePath}`, undefined, error);
        }
        return null;
    }
}

async function resolveSafeBenchFile(repoRoot: string, relativeOrSubPath: string): Promise<string | null> {
    try {
        const benchRootReal = await fs.realpath(path.join(repoRoot, 'mj-bench'));
        const candidate = path.resolve(repoRoot, relativeOrSubPath);
        const candidateReal = await fs.realpath(candidate);
        const allowedPrefix = benchRootReal + path.sep;
        if (!candidateReal.startsWith(allowedPrefix)) {
            LogError(`Testing.GetBenchmarkLeaderboard: blocked path outside mj-bench/: ${relativeOrSubPath}`);
            return null;
        }
        return candidateReal;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code !== 'ENOENT') {
            LogError(`Testing.GetBenchmarkLeaderboard: failed resolving path ${relativeOrSubPath}`, undefined, error);
        }
        return null;
    }
}

async function discoverRepositoryDefinitions(repoRoot: string): Promise<DiscoveredDefinition[]> {
    const defsDir = path.join(repoRoot, 'mj-bench', 'definitions');
    if (!(await isDirectory(defsDir))) {
        return [];
    }
    let files: string[];
    try {
        files = (await fs.readdir(defsDir)).filter((f) => f.endsWith('.json')).sort();
    } catch (error) {
        LogError(`Testing.GetBenchmarkLeaderboard: failed listing definitions in ${defsDir}`, undefined, error);
        return [];
    }
    const discovered: DiscoveredDefinition[] = [];
    for (const file of files) {
        const fullPath = path.join(defsDir, file);
        const parsed = await readJsonFile<BenchmarkDefinition>(fullPath);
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

async function resolveDefinitionArtifacts(
    repoRoot: string,
    def: DiscoveredDefinition,
): Promise<{ LatestPath: string | null; HistoryPath: string | null }> {
    const latestCandidates: string[] = [];
    const historyCandidates: string[] = [];

    if (def.Definition.leaderboardPath) {
        latestCandidates.push(def.Definition.leaderboardPath);
    }
    if (def.Definition.historyPath) {
        historyCandidates.push(def.Definition.historyPath);
    }

    // Per-definition subfolder: mj-bench/leaderboard/<defId>/latest.json
    latestCandidates.push(path.join('mj-bench', 'leaderboard', def.Summary.Id, 'latest.json'));
    historyCandidates.push(path.join('mj-bench', 'leaderboard', def.Summary.Id, 'history.json'));

    // Default mj-bench leaderboard only applies to mj-bench* definitions (never arbitrary custom definitions)
    if (def.Summary.Id.toLowerCase().startsWith(DEFAULT_MJ_BENCH_PREFIX)) {
        latestCandidates.push(path.join('mj-bench', 'leaderboard', 'latest.json'));
        historyCandidates.push(path.join('mj-bench', 'leaderboard', 'history.json'));
    }

    let latestPath: string | null = null;
    for (const rel of latestCandidates) {
        const resolved = await resolveSafeBenchFile(repoRoot, rel);
        if (resolved) {
            latestPath = resolved;
            break;
        }
    }

    let historyPath: string | null = null;
    for (const rel of historyCandidates) {
        const resolved = await resolveSafeBenchFile(repoRoot, rel);
        if (resolved) {
            historyPath = resolved;
            break;
        }
    }

    return { LatestPath: latestPath, HistoryPath: historyPath };
}

async function hydrateEntryTargetScores(
    repoRoot: string,
    entry: LeaderboardEntry,
): Promise<LeaderboardEntry> {
    if (Array.isArray(entry.targetScores) && entry.targetScores.length > 0) {
        return entry;
    }
    if (!entry.runPath) {
        return entry;
    }
    const safePath = await resolveSafeBenchFile(repoRoot, entry.runPath);
    if (!safePath) {
        return entry;
    }
    const artifact = await readJsonFile<BenchmarkRunArtifact>(safePath);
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

function distinctSuiteIdSet(rows: readonly SuiteRunProjection[]): UUIDSet {
    const set = new UUIDSet();
    for (const row of rows) {
        if (row.SuiteID) {
            set.Add(row.SuiteID);
        }
    }
    return set;
}

function buildEntryFromRuns(
    slug: string,
    name: string,
    mjVersion: string,
    allRuns: readonly SuiteRunProjection[],
    headlineRuns: readonly SuiteRunProjection[],
): LeaderboardEntry {
    const totalTests = headlineRuns.reduce((s, r) => s + (r.TotalTests ?? 0), 0);
    const passedTests = headlineRuns.reduce((s, r) => s + (r.PassedTests ?? 0), 0);
    const passRatePct = totalTests > 0 ? (passedTests / totalTests) * SCORE_SCALE : 0;
    const durationsMs = headlineRuns
        .map((r) => (r.TotalDurationSeconds != null ? r.TotalDurationSeconds * MS_PER_SECOND : null))
        .filter((v): v is number => v != null && Number.isFinite(v));
    const totalCostUsd = headlineRuns.reduce((s, r) => s + (r.TotalCostUSD ?? 0), 0);
    const latest = headlineRuns[0] ?? allRuns[0];
    const runDate = latest?.StartedAt ? new Date(latest.StartedAt).toISOString() : new Date().toISOString();

    // Group per-suite target scores across all runs for heatmap visibility (O(n) via GroupByUUID)
    const runsBySuite = GroupByUUID(allRuns, (r) => r.SuiteID);
    const targetScores = Array.from(runsBySuite.Values()).map((suiteRuns) => {
        const first = suiteRuns[0];
        const stTotal = suiteRuns.reduce((s, r) => s + (r.TotalTests ?? 0), 0);
        const stPass = suiteRuns.reduce((s, r) => s + (r.PassedTests ?? 0), 0);
        const stDur = suiteRuns
            .map((r) => (r.TotalDurationSeconds != null ? r.TotalDurationSeconds * MS_PER_SECOND : null))
            .filter((v): v is number => v != null && Number.isFinite(v));
        const stCost = suiteRuns.reduce((s, r) => s + (r.TotalCostUSD ?? 0), 0);
        const pct = stTotal > 0 ? (stPass / stTotal) * SCORE_SCALE : 0;
        return {
            targetId: first.SuiteID,
            targetName: first.Suite?.trim() || first.SuiteID,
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

    const valueScore =
        totalCostUsd > 0
            ? Number((passRatePct / Math.max(0.1, 1 + Math.log10(1 + totalCostUsd))).toFixed(2))
            : Number(passRatePct.toFixed(2));

    return {
        rank: 0,
        benchmarkRunId: latest?.ID ?? slug,
        configSlug: slug,
        aiConfigurationName: name,
        mjVersion,
        gitSha: latest?.GitCommit?.trim() ?? '',
        runDate,
        status: 'complete',
        coverageRatio: allRuns.length > 0 ? Number((headlineRuns.length / allRuns.length).toFixed(2)) : 1,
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
    };
}

function buildLiveDbLeaderboard(rows: readonly SuiteRunProjection[]): {
    Leaderboard: Leaderboard;
    History: LeaderboardHistory;
    ComparableSuiteCount: number;
    Warning?: string;
} {
    const byConfig = new Map<string, { name: string; runs: SuiteRunProjection[] }>();
    for (const row of rows) {
        const { slug, name } = extractConfigSlug(row);
        const bucket = byConfig.get(slug) ?? { name, runs: [] };
        bucket.runs.push(row);
        byConfig.set(slug, bucket);
    }

    // Compute the intersection of suites executed by ALL compared configurations so headline
    // rankings are apples-to-apples rather than mixing disjoint easy/hard suites.
    const configGroups = Array.from(byConfig.entries());
    let commonSuiteIds = new UUIDSet();
    if (configGroups.length > 0) {
        commonSuiteIds = distinctSuiteIdSet(configGroups[0][1].runs);
        for (let i = 1; i < configGroups.length; i++) {
            const groupSuites = distinctSuiteIdSet(configGroups[i][1].runs);
            const next = new UUIDSet();
            for (const id of commonSuiteIds) {
                if (groupSuites.Has(id)) {
                    next.Add(id);
                }
            }
            commonSuiteIds = next;
        }
    }

    const isComparable = configGroups.length <= 1 || commonSuiteIds.Size > 0;
    const warning =
        configGroups.length > 1 && commonSuiteIds.Size === 0
            ? 'Configurations ran disjoint test suites — cross-configuration headline ranks and Pareto optimality are disabled until configurations share at least one suite. Use Suite Matrix & Pareto to compare within a single suite.'
            : undefined;

    const entries: LeaderboardEntry[] = [];
    for (const [slug, group] of configGroups) {
        const scopedRuns =
            commonSuiteIds.Size > 0
                ? group.runs.filter((r) => commonSuiteIds.Has(r.SuiteID))
                : group.runs;
        const mjVersion = group.runs[0]?.AgentVersion?.trim() || 'live';
        entries.push(buildEntryFromRuns(slug, group.name, mjVersion, group.runs, scopedRuns));
    }

    entries.sort((a, b) => b.intelligenceIndex - a.intelligenceIndex);
    for (let i = 0; i < entries.length; i++) {
        entries[i].rank = i + 1;
        if (!isComparable) {
            entries[i].paretoOptimal = false;
            entries[i].paretoRank = 0;
            continue;
        }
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

    // Build versioned history grouped by (configSlug, AgentVersion) so multi-version trendlines work
    const byConfigVersion = new Map<string, { slug: string; name: string; version: string; runs: SuiteRunProjection[] }>();
    for (const row of rows) {
        const { slug, name } = extractConfigSlug(row);
        const version = row.AgentVersion?.trim() || 'live';
        const key = `${slug}::${version}`;
        const bucket = byConfigVersion.get(key) ?? { slug, name, version, runs: [] };
        bucket.runs.push(row);
        byConfigVersion.set(key, bucket);
    }

    const historyEntries: LeaderboardEntry[] = [];
    for (const group of byConfigVersion.values()) {
        const scopedRuns =
            commonSuiteIds.Size > 0
                ? group.runs.filter((r) => commonSuiteIds.Has(r.SuiteID))
                : group.runs;
        historyEntries.push(buildEntryFromRuns(group.slug, group.name, group.version, group.runs, scopedRuns));
    }
    historyEntries.sort((a, b) => a.runDate.localeCompare(b.runDate));

    const now = new Date().toISOString();
    return {
        Leaderboard: {
            version: '1.0.0',
            generatedAt: now,
            latestMjVersion: entries[0]?.mjVersion ?? null,
            entries,
        },
        History: {
            version: '1.0.0',
            generatedAt: now,
            latestMjVersion: entries[0]?.mjVersion ?? null,
            entries: historyEntries,
        },
        ComparableSuiteCount: commonSuiteIds.Size,
        Warning: warning,
    };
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

        const repoRoot = await findBenchRoot(process.cwd());
        const repoDefs = repoRoot ? await discoverRepositoryDefinitions(repoRoot) : [];
        const definitions: BenchmarkDefinitionSummary[] = repoDefs.map((d) => d.Summary);

        // Query live DB suite runs using typed RunView.FromMetadataProvider
        const rv = RunView.FromMetadataProvider(provider);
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

        let dbWarning: string | undefined;
        if (!suiteRunsRes.Success) {
            dbWarning = `Failed to load live suite runs: ${suiteRunsRes.ErrorMessage || 'unknown database error'}`;
            LogError(`Testing.GetBenchmarkLeaderboard: ${dbWarning}`);
        }
        const liveRows = suiteRunsRes.Success ? (suiteRunsRes.Results ?? []) : [];
        if (liveRows.length > 0) {
            const uniqueSuites = distinctSuiteIdSet(liveRows);
            definitions.push({
                Id: LIVE_DB_BENCHMARK_ID,
                Name: 'Live Suite Runs (Database)',
                Version: 'live',
                Description: 'Real-time aggregation across completed Test Suite Runs sharing common suites in this workspace database.',
                Source: 'database',
                PillarCount: 1,
                TargetCount: uniqueSuites.Size,
            });
        }

        const requestedId = input?.BenchmarkId?.trim() || definitions[0]?.Id || LIVE_DB_BENCHMARK_ID;
        const activeRepoDef = repoDefs.find((d) => d.Summary.Id === requestedId);

        if (activeRepoDef && repoRoot) {
            const { LatestPath, HistoryPath } = await resolveDefinitionArtifacts(repoRoot, activeRepoDef);
            const rawLatest = LatestPath ? await readJsonFile<Leaderboard>(LatestPath) : null;
            const rawHistory = HistoryPath ? await readJsonFile<LeaderboardHistory>(HistoryPath) : null;

            if (rawLatest && Array.isArray(rawLatest.entries) && rawLatest.entries.length > 0) {
                const hydratedEntries = await Promise.all(
                    rawLatest.entries.map((entry) => hydrateEntryTargetScores(repoRoot, entry)),
                );
                const hydratedLatest: Leaderboard = {
                    ...rawLatest,
                    entries: hydratedEntries,
                };
                return {
                    Definitions: definitions,
                    ActiveBenchmarkId: activeRepoDef.Summary.Id,
                    Leaderboard: hydratedLatest,
                    History: rawHistory ?? { ...hydratedLatest },
                    Source: 'artifact',
                    Warning: dbWarning,
                };
            }

            // Never silently fall back to live-DB data under a repository definition's ID
            return {
                Definitions: definitions,
                ActiveBenchmarkId: activeRepoDef.Summary.Id,
                Leaderboard: null,
                History: null,
                Source: 'none',
                Warning:
                    `No leaderboard artifact found for "${activeRepoDef.Summary.Name}". ` +
                    'Run the benchmark CLI to generate one, switch to Live Suite Runs (Database), or import a JSON artifact.',
            };
        }

        if (requestedId === LIVE_DB_BENCHMARK_ID || !activeRepoDef) {
            if (liveRows.length > 0) {
                const aggregated = buildLiveDbLeaderboard(liveRows);
                return {
                    Definitions: definitions,
                    ActiveBenchmarkId: LIVE_DB_BENCHMARK_ID,
                    Leaderboard: aggregated.Leaderboard,
                    History: aggregated.History,
                    Source: 'live-db',
                    ComparableSuiteCount: aggregated.ComparableSuiteCount,
                    Warning: aggregated.Warning ?? dbWarning,
                };
            }
        }

        return {
            Definitions: definitions,
            ActiveBenchmarkId: requestedId,
            Leaderboard: null,
            History: null,
            Source: 'none',
            Warning: dbWarning,
        };
    }
}

/** Ensures `Testing.GetBenchmarkLeaderboard` decorator is evaluated. */
export function LoadGetBenchmarkLeaderboardOperation(): void {
    // Decorator executes at module load time.
}
