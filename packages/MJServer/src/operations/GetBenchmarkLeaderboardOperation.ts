/**
 * @fileoverview Read-only Remote Operation `Testing.GetBenchmarkLeaderboard`.
 *
 * Discovers benchmark definitions (shipped `mj-bench/definitions/*.json` or `MJ_BENCH_DIR`,
 * plus live database suites) and returns the active benchmark's Leaderboard + History
 * payloads — including `configKind`, `vendor`, `modelFamily`, `modelsUsed`, and `verdict`
 * / `inconclusiveReason` metadata — so the Testing Workbench `Benchmarks` view loads real
 * results automatically without manual JSON pasting.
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
import { EscapeSQLString, GroupByUUID, RegisterClass, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import {
    InferModelVendorAndFamily,
    NormalizeLeaderboardEntryMetadata,
    ResolveBenchmarkConfigKind,
    TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
    type BenchmarkConfigKind,
    type BenchmarkDefinition,
    type BenchmarkDefinitionSummary,
    type BenchmarkRunArtifact,
    type GetBenchmarkLeaderboardInput,
    type GetBenchmarkLeaderboardOutput,
    type Leaderboard,
    type LeaderboardEntry,
    type LeaderboardHistory,
    type RunContextDetails,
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
    RunContextDetails?: string | null;
}

interface AIConfigParamProjection {
    ConfigurationID: string;
    Name: string;
    Value: string | null;
}

interface LiveConfigEnrichment {
    ConfigKind?: BenchmarkConfigKind;
    Vendor?: string;
    ModelFamily?: string;
    ModelsUsed: string[];
}

interface ExtractedConfigIdentity {
    slug: string;
    name: string;
    aiConfigurationId?: string;
    configKind?: BenchmarkConfigKind;
    vendor?: string;
    modelFamily?: string;
    modelsUsed: string[];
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
const benchDirCache = new Map<string, string | null>();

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

function callerCanReadEntity(provider: IMetadataProvider, user: UserInfo, entityName: string): boolean {
    const entity = provider.Entities.find((e) => e.Name === entityName);
    if (!entity) return false;
    return entity.GetUserPermisions(user).CanRead;
}

async function isDirectory(dirPath: string): Promise<boolean> {
    try {
        const st = await fs.stat(dirPath);
        return st.isDirectory();
    } catch {
        return false;
    }
}

/**
 * Resolves the benchmark root directory containing `definitions/` (for example
 * `<repo>/mj-bench` or an arbitrary folder pointed to by `MJ_BENCH_DIR`).
 * Cached per `(startDir, MJ_BENCH_DIR)` so requests do not repeatedly walk the filesystem.
 */
async function findBenchDir(startDir: string): Promise<string | null> {
    const envDir = process.env.MJ_BENCH_DIR?.trim() ?? '';
    const cacheKey = `${path.resolve(startDir)}::${envDir}`;
    if (benchDirCache.has(cacheKey)) {
        return benchDirCache.get(cacheKey) ?? null;
    }

    let resolved: string | null = null;
    if (envDir) {
        const candidate = path.resolve(envDir);
        if (await isDirectory(path.join(candidate, 'definitions'))) {
            resolved = candidate;
        } else if (await isDirectory(path.join(candidate, 'mj-bench', 'definitions'))) {
            resolved = path.join(candidate, 'mj-bench');
        }
    }

    if (!resolved) {
        let current = path.resolve(startDir);
        for (let depth = 0; depth <= MAX_REPO_SEARCH_DEPTH; depth++) {
            const candidate = path.join(current, 'mj-bench');
            if (await isDirectory(path.join(candidate, 'definitions'))) {
                resolved = candidate;
                break;
            }
            const parent = path.dirname(current);
            if (parent === current) {
                break;
            }
            current = parent;
        }
    }

    benchDirCache.set(cacheKey, resolved);
    return resolved;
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

/**
 * Resolves a benchmark artifact path strictly inside `benchDir` using `fs.realpath`
 * so neither `..` traversal nor symlinks can escape the benchmark directory.
 */
async function resolveSafeBenchFile(benchDir: string, relativePath: string): Promise<string | null> {
    try {
        const benchRootReal = await fs.realpath(benchDir);
        const allowedPrefix = benchRootReal + path.sep;
        const normalized = relativePath.replace(/^[\/]+/, '');
        const benchBase = path.basename(benchDir);
        const candidates = [path.resolve(benchDir, normalized)];
        if (normalized.startsWith(`${benchBase}/`) || normalized.startsWith(`${benchBase}\\`)) {
            candidates.push(path.resolve(path.dirname(benchDir), normalized));
        }

        for (const candidate of candidates) {
            try {
                const candidateReal = await fs.realpath(candidate);
                if (candidateReal.startsWith(allowedPrefix)) {
                    return candidateReal;
                }
                LogError(`Testing.GetBenchmarkLeaderboard: blocked path outside bench dir: ${relativePath}`);
                return null;
            } catch (err) {
                const code = (err as NodeJS.ErrnoException | null)?.code;
                if (code !== 'ENOENT') {
                    LogError(`Testing.GetBenchmarkLeaderboard: failed resolving path ${relativePath}`, undefined, err);
                }
            }
        }
        return null;
    } catch (error) {
        LogError(`Testing.GetBenchmarkLeaderboard: invalid bench directory ${benchDir}`, undefined, error);
        return null;
    }
}

async function discoverRepositoryDefinitions(benchDir: string): Promise<DiscoveredDefinition[]> {
    const defsDir = path.join(benchDir, 'definitions');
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
    benchDir: string,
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

    latestCandidates.push(path.join('leaderboard', def.Summary.Id, 'latest.json'));
    historyCandidates.push(path.join('leaderboard', def.Summary.Id, 'history.json'));

    let latestPath: string | null = null;
    for (const rel of latestCandidates) {
        const resolved = await resolveSafeBenchFile(benchDir, rel);
        if (resolved) {
            latestPath = resolved;
            break;
        }
    }

    let historyPath: string | null = null;
    for (const rel of historyCandidates) {
        const resolved = await resolveSafeBenchFile(benchDir, rel);
        if (resolved) {
            historyPath = resolved;
            break;
        }
    }

    return { LatestPath: latestPath, HistoryPath: historyPath };
}

async function hydrateEntryMetadataAndTargets(
    benchDir: string,
    entry: LeaderboardEntry,
): Promise<LeaderboardEntry> {
    const needsTargets = !Array.isArray(entry.targetScores) || entry.targetScores.length === 0;
    const needsRichMeta =
        !entry.configKind ||
        !entry.vendor ||
        !entry.modelsUsed ||
        entry.modelsUsed.length === 0 ||
        !entry.verdict;

    let artifact: BenchmarkRunArtifact | null = null;
    if ((needsTargets || needsRichMeta) && entry.runPath) {
        const safePath = await resolveSafeBenchFile(benchDir, entry.runPath);
        if (safePath) {
            artifact = await readJsonFile<BenchmarkRunArtifact>(safePath);
        }
    }

    const artifactModels =
        artifact?.modelsUsed && artifact.modelsUsed.length > 0
            ? [...artifact.modelsUsed]
            : artifact?.resolvedModels && artifact.resolvedModels.length > 0
              ? [...artifact.resolvedModels]
              : artifact?.modelOverrideName
                ? [artifact.modelOverrideName]
                : undefined;

    const merged: LeaderboardEntry = {
        ...entry,
        ...(artifact?.configKind && !entry.configKind ? { configKind: artifact.configKind } : {}),
        ...(artifact?.vendor && !entry.vendor ? { vendor: artifact.vendor } : {}),
        ...(artifact?.modelFamily && !entry.modelFamily ? { modelFamily: artifact.modelFamily } : {}),
        ...(artifactModels && (!entry.modelsUsed || entry.modelsUsed.length === 0)
            ? { modelsUsed: artifactModels }
            : {}),
        ...(artifact?.verdict && !entry.verdict ? { verdict: artifact.verdict } : {}),
        ...(artifact?.inconclusiveReason && !entry.inconclusiveReason
            ? { inconclusiveReason: artifact.inconclusiveReason }
            : {}),
        ...(artifact?.inconclusiveDetail && !entry.inconclusiveDetail
            ? { inconclusiveDetail: artifact.inconclusiveDetail }
            : {}),
        ...(needsTargets && artifact && Array.isArray(artifact.targetScores)
            ? { targetScores: artifact.targetScores }
            : {}),
        ...(artifact && (!entry.pillarScores || entry.pillarScores.length === 0)
            ? { pillarScores: artifact.pillarScores }
            : {}),
    };

    return NormalizeLeaderboardEntryMetadata(merged, artifactModels);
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

function toKebabSlug(value: string): string {
    return (
        value
            .trim()
            .toLowerCase()
            .replace(/^mj\s+bench:\s*/i, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'default'
    );
}

function extractConfigIdentity(row: SuiteRunProjection): ExtractedConfigIdentity {
    if (row.RunContextDetails?.trim()) {
        const ctx = SafeJSONParse<RunContextDetails>(row.RunContextDetails, false);
        if (ctx) {
            const modelsUsed = [
                ...new Set(
                    [
                        ...(ctx.modelsUsed ?? []),
                        ...(ctx.resolvedModels ?? []),
                        ...(ctx.modelOverrideName ? [ctx.modelOverrideName] : []),
                    ]
                        .map((m) => m.trim())
                        .filter(Boolean),
                ),
            ];
            if (ctx.modelOverrideId || ctx.modelOverrideName) {
                const name = ctx.modelOverrideName?.trim() || ctx.aiConfigurationName?.trim() || 'Model';
                return {
                    slug: `model-${toKebabSlug(name)}`,
                    name,
                    aiConfigurationId: ctx.aiConfigurationId,
                    configKind: ctx.configKind ?? 'single-model',
                    vendor: ctx.vendor,
                    modelFamily: ctx.modelFamily,
                    modelsUsed,
                };
            }
            if (ctx.aiConfigurationName?.trim()) {
                const name = ctx.aiConfigurationName.trim();
                return {
                    slug: toKebabSlug(name),
                    name,
                    aiConfigurationId: ctx.aiConfigurationId,
                    configKind: ctx.configKind,
                    vendor: ctx.vendor,
                    modelFamily: ctx.modelFamily,
                    modelsUsed,
                };
            }
        }
    }

    const tags = parseTags(row.Tags);
    const configTag = tags.find((t) => t.toLowerCase().startsWith('config:'));
    if (configTag) {
        const slug = configTag.slice('config:'.length).trim().toLowerCase() || 'default';
        const name = slug.charAt(0).toUpperCase() + slug.slice(1);
        return { slug, name, modelsUsed: [] };
    }
    const version = row.AgentVersion?.trim();
    if (version) {
        return { slug: version.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), name: version, modelsUsed: [] };
    }
    return { slug: 'default', name: 'Default', modelsUsed: [] };
}

function parseParamString(raw: string | null): string | undefined {
    if (!raw?.trim()) return undefined;
    const trimmed = raw.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        const parsed = SafeJSONParse<unknown>(trimmed, false);
        if (typeof parsed === 'string' && parsed.trim()) return parsed.trim();
    }
    return trimmed;
}

function parseParamModelArray(raw: string | null): string[] {
    if (!raw?.trim()) return [];
    const parsed = SafeJSONParse<unknown>(raw, false);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

/**
 * Best-effort read-only enrichment of live DB configurations from `MJ: AI Configuration Params`
 * (strictly honoring caller `CanRead` entity permissions; never queries global `MJ: AI Prompt Runs`).
 */
async function loadLiveDbConfigEnrichment(
    provider: IMetadataProvider,
    user: UserInfo,
    rows: readonly SuiteRunProjection[],
): Promise<Map<string, LiveConfigEnrichment>> {
    const enrichmentByConfigId = new Map<string, LiveConfigEnrichment>();
    const configIds = new Set<string>();
    for (const row of rows) {
        const id = extractConfigIdentity(row).aiConfigurationId?.trim();
        if (id) configIds.add(id);
    }
    if (configIds.size === 0) {
        return enrichmentByConfigId;
    }

    const rv = RunView.FromMetadataProvider(provider);

    if (callerCanReadEntity(provider, user, 'MJ: AI Configuration Params')) {
        try {
            const quoted = [...configIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const paramsRes = await rv.RunView<AIConfigParamProjection>(
                {
                    EntityName: 'MJ: AI Configuration Params',
                    Fields: ['ConfigurationID', 'Name', 'Value'],
                    ExtraFilter: `ConfigurationID IN (${quoted}) AND Name IN ('MJBench.ConfigKind','MJBench.Vendor','MJBench.ModelFamily','MJBench.PrimaryModels','PreferredModelNames')`,
                    ResultType: 'simple',
                },
                user,
            );
            if (paramsRes.Success) {
                for (const p of paramsRes.Results ?? []) {
                    const key = p.ConfigurationID.toLowerCase();
                    const entry = enrichmentByConfigId.get(key) ?? { ModelsUsed: [] };
                    if (p.Name === 'MJBench.ConfigKind') {
                        const val = parseParamString(p.Value);
                        if (val === 'single-model' || val === 'model-family' || val === 'blended-config') {
                            entry.ConfigKind = val;
                        }
                    } else if (p.Name === 'MJBench.Vendor') {
                        entry.Vendor = parseParamString(p.Value);
                    } else if (p.Name === 'MJBench.ModelFamily') {
                        entry.ModelFamily = parseParamString(p.Value);
                    } else {
                        for (const model of parseParamModelArray(p.Value)) {
                            if (!entry.ModelsUsed.includes(model)) {
                                entry.ModelsUsed.push(model);
                            }
                        }
                    }
                    enrichmentByConfigId.set(key, entry);
                }
            }
        } catch {
            // Optional metadata enrichment — never fail leaderboard read
        }
    }

    return enrichmentByConfigId;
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
    enrichmentByConfigId: ReadonlyMap<string, LiveConfigEnrichment>,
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

    const observedModels = new Set<string>();
    let explicitKind: BenchmarkConfigKind | undefined;
    let explicitVendor: string | undefined;
    let explicitFamily: string | undefined;
    let aiConfigurationId: string | undefined;

    for (const run of allRuns) {
        const ident = extractConfigIdentity(run);
        if (!aiConfigurationId && ident.aiConfigurationId) aiConfigurationId = ident.aiConfigurationId;
        if (!explicitKind && ident.configKind) explicitKind = ident.configKind;
        if (!explicitVendor && ident.vendor) explicitVendor = ident.vendor;
        if (!explicitFamily && ident.modelFamily) explicitFamily = ident.modelFamily;
        for (const m of ident.modelsUsed) observedModels.add(m);
    }

    const enriched = aiConfigurationId ? enrichmentByConfigId.get(aiConfigurationId.toLowerCase()) : undefined;
    if (enriched) {
        if (!explicitKind && enriched.ConfigKind) explicitKind = enriched.ConfigKind;
        if (!explicitVendor && enriched.Vendor) explicitVendor = enriched.Vendor;
        if (!explicitFamily && enriched.ModelFamily) explicitFamily = enriched.ModelFamily;
        for (const m of enriched.ModelsUsed) observedModels.add(m);
    }

    const modelsUsed = [...observedModels];
    const inferred = InferModelVendorAndFamily(modelsUsed, name);
    const vendor = explicitVendor ?? inferred.Vendor;
    const modelFamily = explicitFamily ?? inferred.ModelFamily;
    const configKind = ResolveBenchmarkConfigKind(explicitKind, {
        ConfigName: name,
        ConfigSlug: slug,
        ModelsUsed: modelsUsed,
        Vendor: vendor,
    });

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

    const headlineSuitesCount = distinctSuiteIdSet(headlineRuns).Size;
    const allSuitesCount = runsBySuite.Size;
    const valueScore =
        totalCostUsd > 0
            ? Number((passRatePct / Math.max(0.1, 1 + Math.log10(1 + totalCostUsd))).toFixed(2))
            : Number(passRatePct.toFixed(2));

    return {
        rank: 0,
        benchmarkRunId: latest?.ID ?? slug,
        configSlug: slug,
        ...(aiConfigurationId ? { aiConfigurationId } : {}),
        aiConfigurationName: name,
        configKind,
        ...(vendor ? { vendor } : {}),
        ...(modelFamily ? { modelFamily } : {}),
        ...(modelsUsed.length > 0 ? { modelsUsed } : {}),
        mjVersion,
        gitSha: latest?.GitCommit?.trim() ?? '',
        runDate,
        status: 'complete',
        coverageRatio: allSuitesCount > 0 ? Number((headlineSuitesCount / allSuitesCount).toFixed(2)) : 1,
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

function buildLiveDbLeaderboard(
    rows: readonly SuiteRunProjection[],
    enrichmentByConfigId: ReadonlyMap<string, LiveConfigEnrichment>,
): {
    Leaderboard: Leaderboard;
    History: LeaderboardHistory;
    ComparableSuiteCount: number;
    Warning?: string;
} {
    const byConfig = new Map<string, { name: string; runs: SuiteRunProjection[] }>();
    for (const row of rows) {
        const { slug, name } = extractConfigIdentity(row);
        const bucket = byConfig.get(slug) ?? { name, runs: [] };
        bucket.runs.push(row);
        byConfig.set(slug, bucket);
    }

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
        entries.push(
            buildEntryFromRuns(slug, group.name, mjVersion, group.runs, scopedRuns, enrichmentByConfigId),
        );
    }

    if (isComparable) {
        entries.sort((a, b) => b.intelligenceIndex - a.intelligenceIndex);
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
    } else {
        entries.sort((a, b) => a.aiConfigurationName.localeCompare(b.aiConfigurationName));
        for (const entry of entries) {
            entry.rank = 0;
            entry.paretoOptimal = false;
            entry.paretoRank = 0;
        }
    }

    const byConfigVersion = new Map<string, { slug: string; name: string; version: string; runs: SuiteRunProjection[] }>();
    for (const row of rows) {
        const { slug, name } = extractConfigIdentity(row);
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
        historyEntries.push(
            buildEntryFromRuns(group.slug, group.name, group.version, group.runs, scopedRuns, enrichmentByConfigId),
        );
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

        const benchDir = await findBenchDir(process.cwd());
        const repoDefs = benchDir ? await discoverRepositoryDefinitions(benchDir) : [];
        const definitions: BenchmarkDefinitionSummary[] = repoDefs.map((d) => d.Summary);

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
                    'RunContextDetails',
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

        if (activeRepoDef && benchDir) {
            const { LatestPath, HistoryPath } = await resolveDefinitionArtifacts(benchDir, activeRepoDef);
            const rawLatest = LatestPath ? await readJsonFile<Leaderboard>(LatestPath) : null;
            const rawHistory = HistoryPath ? await readJsonFile<LeaderboardHistory>(HistoryPath) : null;

            if (rawLatest && Array.isArray(rawLatest.entries) && rawLatest.entries.length > 0) {
                const hydratedEntries = await Promise.all(
                    rawLatest.entries.map((entry) => hydrateEntryMetadataAndTargets(benchDir, entry)),
                );
                const hydratedLatest: Leaderboard = {
                    ...rawLatest,
                    entries: hydratedEntries,
                };
                const hydratedHistory: LeaderboardHistory = rawHistory
                    ? {
                          ...rawHistory,
                          entries: (rawHistory.entries ?? []).map((entry) => NormalizeLeaderboardEntryMetadata(entry)),
                      }
                    : { ...hydratedLatest };
                return {
                    Definitions: definitions,
                    ActiveBenchmarkId: activeRepoDef.Summary.Id,
                    Leaderboard: hydratedLatest,
                    History: hydratedHistory,
                    Source: 'artifact',
                    Warning: dbWarning,
                };
            }

            const missingMsg =
                `No leaderboard artifact found for "${activeRepoDef.Summary.Name}". ` +
                'Run the benchmark CLI to generate one, switch to Live Suite Runs (Database), or import a JSON artifact.';
            return {
                Definitions: definitions,
                ActiveBenchmarkId: activeRepoDef.Summary.Id,
                Leaderboard: null,
                History: null,
                Source: 'none',
                Warning: dbWarning ? `${missingMsg} (${dbWarning})` : missingMsg,
            };
        }

        if (requestedId === LIVE_DB_BENCHMARK_ID || !activeRepoDef) {
            if (liveRows.length > 0) {
                const enrichment = await loadLiveDbConfigEnrichment(provider, user, liveRows);
                const aggregated = buildLiveDbLeaderboard(liveRows, enrichment);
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

/** Ensures `Testing.GetBenchmarkLeaderboard` decorator is evaluated (prevents tree-shaking). */
export function LoadGetBenchmarkLeaderboardOperation(): void {
    void TestingGetBenchmarkLeaderboardOperation;
}
