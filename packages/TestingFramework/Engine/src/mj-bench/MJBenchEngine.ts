/**
 * @fileoverview MJ Bench composite scoring, Pareto ranking, canonical run export,
 * leaderboard regeneration, and release regression comparison engine.
 * @module @memberjunction/testing-engine
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
    BenchmarkComparison,
    BenchmarkConfigsIndex,
    BenchmarkDefinition,
    BenchmarkIndices,
    BenchmarkRunArtifact,
    BenchmarkTargetDelta,
    BenchmarkThresholds,
    Leaderboard,
    LeaderboardEntry,
    LeaderboardHistory,
    PillarScore,
    TargetScore,
} from '@memberjunction/testing-engine-base';

/** Default relative directory of the versioned MJ Bench store from repo root. */
export const MJ_BENCH_DIR_NAME = 'mj-bench';

/** Default schema version written into MJ Bench run artifacts and leaderboards. */
export const MJ_BENCH_SCHEMA_VERSION = '1.0.0';

/** Scale multiplier converting 0..100 Intelligence Index into cost-normalized Value Score. */
const VALUE_COST_LOG_SCALE = 10; // Stretches sub-dollar costs ($0.10..$1.00) cleanly inside log10(1 + cost * 10)

/** Fallback denominator floor for zero-cost runs when computing Value Score. */
const VALUE_COST_LOG_FLOOR = 0.05; // Prevents division by zero when totalCostUsd === 0

/** Decimal rounding factor for 2-decimal index and delta outputs. */
const TWO_DECIMAL_FACTOR = 100; // Standard 0.01 precision for 0..100 benchmark indices

/** Decimal rounding factor for 4-decimal USD cost outputs. */
const COST_ROUNDING_FACTOR = 10_000; // Preserves sub-cent LLM run cost accuracy

/** Number of git SHA characters embedded in canonical run filenames. */
const GIT_SHA_SHORT_LENGTH = 7; // Matches `<YYYY-MM-DD>_<config-slug>_<git-sha7>.json` contract

/** Input target score prior to pillar/composite aggregation. */
export interface TargetScoreInput {
    targetId: string;
    targetName?: string;
    pillarId?: string;
    kind?: 'agent' | 'prompt' | 'service';
    critical?: boolean;
    /** Score on a 0..100 scale. */
    score: number;
    /** `pass^k` reliability on a 0..100 scale. */
    passK: number;
    latencyP50Ms: number;
    latencyP95Ms: number;
    totalCostUsd: number;
    trialsExecuted: number;
    trialsPassed: number;
    testRunIds?: string[];
}

/** Result of computing composite benchmark indices for a run. */
export interface ComputedBenchmarkScores {
    indices: BenchmarkIndices;
    pillarScores: PillarScore[];
    targetScores: TargetScore[];
}

/** Threshold input accepted by {@link CompareBenchmarkRuns}. */
export interface BenchmarkThresholdInput {
    maxHeadlineDropPoints: number;
    failOnTier1Critical: boolean;
}

/** Result of exporting a run artifact to disk. */
export interface ExportBenchmarkRunResult {
    relativePath: string;
    absolutePath: string;
}

/** Result of regenerating both leaderboard files on disk. */
export interface RegenerateLeaderboardsResult {
    latest: Leaderboard;
    history: LeaderboardHistory;
    latestPath: string;
    historyPath: string;
    runCount: number;
}

function roundTo(value: number, factor: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * factor) / factor;
}

function clampScore(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, value));
}

/**
 * Converts a config display name or slug into a safe kebab-case filename slug.
 */
export function BuildBenchmarkConfigSlug(nameOrSlug: string): string {
    return nameOrSlug
        .trim()
        .toLowerCase()
        .replace(/^mj\s+bench:\s*/i, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'unknown-config';
}

/**
 * Computes weighted `intelligenceIndex`, `reliabilityPassK`, `latencyP50Ms`, `latencyP95Ms`,
 * `totalCostUsd`, `valueScore`, and per-pillar rollups from target scores and a definition.
 */
export function ComputeBenchmarkIndices(
    definition: BenchmarkDefinition,
    perTargetScores: readonly TargetScoreInput[],
): ComputedBenchmarkScores {
    const scoreById = new Map<string, TargetScoreInput>();
    for (const item of perTargetScores) {
        scoreById.set(item.targetId.trim().toLowerCase(), item);
    }

    const pillarScores: PillarScore[] = [];
    const normalizedTargets: TargetScore[] = [];

    let weightedIntelSum = 0;
    let weightedPassKSum = 0;
    let weightedP50Sum = 0;
    let weightedP95Sum = 0;
    let activePillarWeightSum = 0;
    let totalCostUsd = 0;

    for (const pillar of definition.pillars) {
        const rollup = computePillarRollup(pillar, scoreById);
        pillarScores.push(rollup.pillarScore);
        normalizedTargets.push(...rollup.targetScores);
        totalCostUsd += rollup.pillarScore.totalCostUsd;

        if (rollup.pillarScore.evaluatedCount > 0) {
            weightedIntelSum += rollup.pillarScore.intelligenceIndex * pillar.weight;
            weightedPassKSum += rollup.pillarScore.reliabilityPassK * pillar.weight;
            weightedP50Sum += rollup.pillarScore.latencyP50Ms * pillar.weight;
            weightedP95Sum += rollup.pillarScore.latencyP95Ms * pillar.weight;
            activePillarWeightSum += pillar.weight;
        }
    }

    const intel = activePillarWeightSum > 0 ? weightedIntelSum / activePillarWeightSum : 0;
    const passK = activePillarWeightSum > 0 ? weightedPassKSum / activePillarWeightSum : 0;
    const p50 = activePillarWeightSum > 0 ? weightedP50Sum / activePillarWeightSum : 0;
    const p95 = activePillarWeightSum > 0 ? weightedP95Sum / activePillarWeightSum : 0;
    const roundedIntel = roundTo(clampScore(intel), TWO_DECIMAL_FACTOR);
    const roundedCost = roundTo(Math.max(0, totalCostUsd), COST_ROUNDING_FACTOR);
    const costDenominator = Math.max(VALUE_COST_LOG_FLOOR, Math.log10(1 + roundedCost * VALUE_COST_LOG_SCALE));
    const valueScore = roundTo(roundedIntel / costDenominator, TWO_DECIMAL_FACTOR);

    return {
        indices: {
            intelligenceIndex: roundedIntel,
            reliabilityPassK: roundTo(clampScore(passK), TWO_DECIMAL_FACTOR),
            latencyP50Ms: roundTo(Math.max(0, p50), TWO_DECIMAL_FACTOR),
            latencyP95Ms: roundTo(Math.max(0, p95), TWO_DECIMAL_FACTOR),
            totalCostUsd: roundedCost,
            valueScore,
        },
        pillarScores,
        targetScores: normalizedTargets,
    };
}

function computePillarRollup(
    pillar: BenchmarkDefinition['pillars'][number],
    scoreById: Map<string, TargetScoreInput>,
): { pillarScore: PillarScore; targetScores: TargetScore[] } {
    const targetScores: TargetScore[] = [];
    let intelSum = 0;
    let passKSum = 0;
    let p50Sum = 0;
    let p95Sum = 0;
    let weightSum = 0;
    let costSum = 0;
    let evaluatedCount = 0;

    for (const target of pillar.targets) {
        const hit = scoreById.get(target.id.trim().toLowerCase());
        if (!hit) continue;

        evaluatedCount += 1;
        const clampedScore = roundTo(clampScore(hit.score), TWO_DECIMAL_FACTOR);
        const clampedPassK = roundTo(clampScore(hit.passK), TWO_DECIMAL_FACTOR);
        const targetCost = roundTo(Math.max(0, hit.totalCostUsd), COST_ROUNDING_FACTOR);
        costSum += targetCost;

        intelSum += clampedScore * target.weight;
        passKSum += clampedPassK * target.weight;
        p50Sum += Math.max(0, hit.latencyP50Ms) * target.weight;
        p95Sum += Math.max(0, hit.latencyP95Ms) * target.weight;
        weightSum += target.weight;

        targetScores.push({
            targetId: target.id,
            targetName: hit.targetName ?? target.name,
            pillarId: pillar.id,
            kind: hit.kind ?? target.kind,
            critical: hit.critical ?? target.critical ?? false,
            score: clampedScore,
            passK: clampedPassK,
            latencyP50Ms: roundTo(Math.max(0, hit.latencyP50Ms), TWO_DECIMAL_FACTOR),
            latencyP95Ms: roundTo(Math.max(0, hit.latencyP95Ms), TWO_DECIMAL_FACTOR),
            totalCostUsd: targetCost,
            trialsExecuted: Math.max(0, hit.trialsExecuted),
            trialsPassed: Math.max(0, hit.trialsPassed),
            ...(hit.testRunIds ? { testRunIds: [...hit.testRunIds] } : {}),
        });
    }

    return {
        pillarScore: {
            pillarId: pillar.id,
            pillarName: pillar.name,
            weight: pillar.weight,
            tier: pillar.tier,
            intelligenceIndex: weightSum > 0 ? roundTo(clampScore(intelSum / weightSum), TWO_DECIMAL_FACTOR) : 0,
            reliabilityPassK: weightSum > 0 ? roundTo(clampScore(passKSum / weightSum), TWO_DECIMAL_FACTOR) : 0,
            latencyP50Ms: weightSum > 0 ? roundTo(p50Sum / weightSum, TWO_DECIMAL_FACTOR) : 0,
            latencyP95Ms: weightSum > 0 ? roundTo(p95Sum / weightSum, TWO_DECIMAL_FACTOR) : 0,
            totalCostUsd: roundTo(costSum, COST_ROUNDING_FACTOR),
            targetCount: pillar.targets.length,
            evaluatedCount,
        },
        targetScores,
    };
}

/**
 * Computes multi-layer Pareto frontier ranks maximizing `intelligenceIndex` and
 * minimizing `totalCostUsd`. Entries on layer 1 have `paretoOptimal: true`.
 */
export function ComputeParetoFrontier<T extends { intelligenceIndex: number; totalCostUsd: number }>(
    entries: readonly T[],
): Array<T & { paretoOptimal: boolean; paretoRank: number }> {
    const remaining = new Set<number>(entries.map((_, i) => i));
    const ranks = new Array<number>(entries.length).fill(1);
    let currentRank = 1;

    while (remaining.size > 0) {
        const layer: number[] = [];
        for (const idx of remaining) {
            const candidate = entries[idx];
            const dominated = isDominatedByAny(candidate, idx, remaining, entries);
            if (!dominated) {
                layer.push(idx);
            }
        }
        // Guard against unexpected ties / NaN preventing progress
        if (layer.length === 0) {
            for (const idx of remaining) ranks[idx] = currentRank;
            break;
        }
        for (const idx of layer) {
            ranks[idx] = currentRank;
            remaining.delete(idx);
        }
        currentRank += 1;
    }

    return entries.map((entry, idx) => ({
        ...entry,
        paretoOptimal: ranks[idx] === 1,
        paretoRank: ranks[idx],
    }));
}

function isDominatedByAny<T extends { intelligenceIndex: number; totalCostUsd: number }>(
    candidate: T,
    candidateIdx: number,
    remaining: Set<number>,
    entries: readonly T[],
): boolean {
    for (const otherIdx of remaining) {
        if (otherIdx === candidateIdx) continue;
        const other = entries[otherIdx];
        const noWorse =
            other.intelligenceIndex >= candidate.intelligenceIndex &&
            other.totalCostUsd <= candidate.totalCostUsd;
        const strictlyBetter =
            other.intelligenceIndex > candidate.intelligenceIndex ||
            other.totalCostUsd < candidate.totalCostUsd;
        if (noWorse && strictlyBetter) {
            return true;
        }
    }
    return false;
}

/**
 * Formats the canonical relative path for a benchmark run artifact:
 * `mj-bench/runs/<mjVersion>/<YYYY-MM-DD>_<config-slug>_<git-sha7>.json`.
 */
export function BuildBenchmarkRunRelativePath(artifact: Pick<BenchmarkRunArtifact, 'mjVersion' | 'runDate' | 'configSlug' | 'gitSha'>): string {
    const safeVersion = sanitizePathSegment(artifact.mjVersion, '0.0.0');
    const datePart = artifact.runDate.slice(0, 10).replace(/[^0-9-]/g, '') || '1970-01-01';
    const slug = BuildBenchmarkConfigSlug(artifact.configSlug);
    const sha7 = artifact.gitSha.trim().toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, GIT_SHA_SHORT_LENGTH) || '0000000';
    return path.posix.join(MJ_BENCH_DIR_NAME, 'runs', safeVersion, `${datePart}_${slug}_${sha7}.json`);
}

function sanitizePathSegment(value: string, fallback: string): string {
    const cleaned = value.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
}

/**
 * Atomically writes a benchmark run JSON artifact under `mj-bench/runs/<mjVersion>/`
 * via temp-file + rename so readers never observe partially written JSON.
 */
export function ExportBenchmarkRun(repoRoot: string, artifact: BenchmarkRunArtifact): ExportBenchmarkRunResult {
    const relativePath = BuildBenchmarkRunRelativePath(artifact);
    const absolutePath = path.join(repoRoot, relativePath);
    writeJsonAtomic(absolutePath, {
        $schema: '../../schema/benchmark-run.schema.json',
        ...artifact,
    });
    return { relativePath, absolutePath };
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        fs.renameSync(tempPath, filePath);
    } catch (error) {
        if (fs.existsSync(tempPath)) {
            fs.unlinkSync(tempPath);
        }
        throw error;
    }
}

/**
 * Loads a benchmark definition manifest from disk.
 */
export function LoadBenchmarkDefinition(definitionPath: string): BenchmarkDefinition {
    return JSON.parse(fs.readFileSync(definitionPath, 'utf8')) as BenchmarkDefinition;
}

/**
 * Loads the MJ Bench configs index from disk.
 */
export function LoadBenchmarkConfigsIndex(repoRoot: string): BenchmarkConfigsIndex {
    const indexPath = path.join(repoRoot, MJ_BENCH_DIR_NAME, 'configs', 'index.json');
    return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as BenchmarkConfigsIndex;
}

/**
 * Reads all benchmark run JSON files under `mj-bench/runs/`, computes rankings and Pareto
 * frontiers, and atomically writes `leaderboard/latest.json` and `leaderboard/history.json`.
 */
export function RegenerateLeaderboards(repoRoot: string, generatedAt?: string): RegenerateLeaderboardsResult {
    const runsDir = path.join(repoRoot, MJ_BENCH_DIR_NAME, 'runs');
    const runFiles = collectRunJsonFiles(runsDir);
    const loaded: Array<{ artifact: BenchmarkRunArtifact; runPath: string }> = runFiles.map((absPath) => ({
        artifact: JSON.parse(fs.readFileSync(absPath, 'utf8')) as BenchmarkRunArtifact,
        runPath: path.relative(repoRoot, absPath).split(path.sep).join('/'),
    }));

    const timestamp = generatedAt ?? new Date().toISOString();
    const sortedByDate = [...loaded].sort((a, b) => a.artifact.runDate.localeCompare(b.artifact.runDate));
    const latestMjVersion = sortedByDate.length > 0
        ? findLatestMjVersion(sortedByDate.map((x) => x.artifact.mjVersion))
        : null;

    const historyEntries = buildRankedEntries(sortedByDate);
    const latestCandidates = selectLatestPerConfig(sortedByDate, latestMjVersion);
    const latestEntries = buildRankedEntries(latestCandidates);

    const latest: Leaderboard = {
        $schema: '../schema/leaderboard.schema.json',
        version: MJ_BENCH_SCHEMA_VERSION,
        generatedAt: timestamp,
        latestMjVersion,
        entries: latestEntries,
    };
    const history: LeaderboardHistory = {
        $schema: '../schema/leaderboard.schema.json',
        version: MJ_BENCH_SCHEMA_VERSION,
        generatedAt: timestamp,
        latestMjVersion,
        entries: historyEntries,
    };

    const latestPath = path.join(repoRoot, MJ_BENCH_DIR_NAME, 'leaderboard', 'latest.json');
    const historyPath = path.join(repoRoot, MJ_BENCH_DIR_NAME, 'leaderboard', 'history.json');
    writeJsonAtomic(latestPath, latest);
    writeJsonAtomic(historyPath, history);

    return { latest, history, latestPath, historyPath, runCount: loaded.length };
}

function collectRunJsonFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectRunJsonFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')) {
            results.push(fullPath);
        }
    }
    return results.sort();
}

function parseVersionParts(version: string): number[] {
    const clean = version.trim().replace(/^v/i, '').split('-')[0];
    return clean.split('.').map((part) => {
        const parsed = Number.parseInt(part, 10);
        return Number.isFinite(parsed) ? parsed : 0;
    });
}

function compareVersions(a: string, b: string): number {
    const pa = parseVersionParts(a);
    const pb = parseVersionParts(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return a.localeCompare(b);
}

function findLatestMjVersion(versions: readonly string[]): string {
    return [...versions].sort(compareVersions)[versions.length - 1];
}

function selectLatestPerConfig(
    loaded: readonly { artifact: BenchmarkRunArtifact; runPath: string }[],
    latestMjVersion: string | null,
): Array<{ artifact: BenchmarkRunArtifact; runPath: string }> {
    const preferred = latestMjVersion
        ? loaded.filter((item) => item.artifact.mjVersion === latestMjVersion)
        : loaded;
    const pool = preferred.length > 0 ? preferred : loaded;
    const bySlug = new Map<string, { artifact: BenchmarkRunArtifact; runPath: string }>();
    for (const item of pool) {
        const existing = bySlug.get(item.artifact.configSlug);
        if (!existing || item.artifact.runDate.localeCompare(existing.artifact.runDate) >= 0) {
            bySlug.set(item.artifact.configSlug, item);
        }
    }
    return [...bySlug.values()];
}

function buildRankedEntries(
    items: readonly { artifact: BenchmarkRunArtifact; runPath: string }[],
): LeaderboardEntry[] {
    const raw = items.map(({ artifact, runPath }) => ({
        benchmarkRunId: artifact.benchmarkRunId,
        configSlug: artifact.configSlug,
        ...(artifact.aiConfigurationId ? { aiConfigurationId: artifact.aiConfigurationId } : {}),
        aiConfigurationName: artifact.aiConfigurationName,
        mjVersion: artifact.mjVersion,
        gitSha: artifact.gitSha,
        runDate: artifact.runDate,
        runPath,
        intelligenceIndex: artifact.indices.intelligenceIndex,
        reliabilityPassK: artifact.indices.reliabilityPassK,
        latencyP50Ms: artifact.indices.latencyP50Ms,
        latencyP95Ms: artifact.indices.latencyP95Ms,
        totalCostUsd: artifact.indices.totalCostUsd,
        valueScore: artifact.indices.valueScore,
        pillarScores: artifact.pillarScores,
        targetScores: artifact.targetScores,
    }));

    const withPareto = ComputeParetoFrontier(raw);
    const sorted = [...withPareto].sort((a, b) => {
        if (b.intelligenceIndex !== a.intelligenceIndex) return b.intelligenceIndex - a.intelligenceIndex;
        if (b.reliabilityPassK !== a.reliabilityPassK) return b.reliabilityPassK - a.reliabilityPassK;
        return a.totalCostUsd - b.totalCostUsd;
    });

    return sorted.map((entry, idx) => ({
        rank: idx + 1,
        ...entry,
    }));
}

function extractIntelIndex(run: BenchmarkRunArtifact | LeaderboardEntry): number {
    return 'indices' in run ? run.indices.intelligenceIndex : run.intelligenceIndex;
}

function extractLabel(run: BenchmarkRunArtifact | LeaderboardEntry): string {
    return `${run.configSlug}@${run.mjVersion} (${run.gitSha.slice(0, GIT_SHA_SHORT_LENGTH)})`;
}

/**
 * Compares a candidate benchmark run against a baseline run and enforces release gate
 * thresholds (`maxHeadlineDropPoints` and `failOnTier1Critical`).
 */
export function CompareBenchmarkRuns(
    baseline: BenchmarkRunArtifact | LeaderboardEntry,
    candidate: BenchmarkRunArtifact | LeaderboardEntry,
    thresholds: BenchmarkThresholdInput | BenchmarkThresholds,
): BenchmarkComparison {
    const maxHeadlineDropPoints =
        'maxHeadlineDropPoints' in thresholds
            ? thresholds.maxHeadlineDropPoints
            : thresholds.MaxHeadlineDropPoints;
    const failOnTier1Critical =
        'failOnTier1Critical' in thresholds
            ? thresholds.failOnTier1Critical
            : thresholds.FailOnTier1Critical;

    const baselineIntel = extractIntelIndex(baseline);
    const candidateIntel = extractIntelIndex(candidate);
    const headlineDeltaPoints = roundTo(candidateIntel - baselineIntel, TWO_DECIMAL_FACTOR);

    const baselineById = new Map<string, TargetScore>();
    for (const target of baseline.targetScores) {
        baselineById.set(target.targetId.trim().toLowerCase(), target);
    }

    const perTargetDeltas: BenchmarkTargetDelta[] = [];
    const tier1CriticalRegressions: BenchmarkTargetDelta[] = [];

    for (const candTarget of candidate.targetScores) {
        const baseTarget = baselineById.get(candTarget.targetId.trim().toLowerCase());
        if (!baseTarget) continue;
        const delta: BenchmarkTargetDelta = {
            targetId: candTarget.targetId,
            targetName: candTarget.targetName,
            pillarId: candTarget.pillarId,
            critical: Boolean(candTarget.critical ?? baseTarget.critical),
            baselineScore: baseTarget.score,
            candidateScore: candTarget.score,
            deltaPoints: roundTo(candTarget.score - baseTarget.score, TWO_DECIMAL_FACTOR),
            baselinePassK: baseTarget.passK,
            candidatePassK: candTarget.passK,
            passKDeltaPoints: roundTo(candTarget.passK - baseTarget.passK, TWO_DECIMAL_FACTOR),
        };
        perTargetDeltas.push(delta);
        if (delta.critical && delta.deltaPoints < 0) {
            tier1CriticalRegressions.push(delta);
        }
    }

    const failureReasons: string[] = [];
    if (headlineDeltaPoints < -maxHeadlineDropPoints) {
        failureReasons.push(
            `Headline Intelligence Index dropped ${Math.abs(headlineDeltaPoints).toFixed(2)} pts (exceeds maxHeadlineDropPoints=${maxHeadlineDropPoints}).`,
        );
    }
    if (failOnTier1Critical && tier1CriticalRegressions.length > 0) {
        const names = tier1CriticalRegressions.map((r) => `${r.targetName} (${r.deltaPoints.toFixed(2)} pts)`).join(', ');
        failureReasons.push(`Tier-1 critical target regressions detected: ${names}.`);
    }

    return {
        baselineLabel: extractLabel(baseline),
        candidateLabel: extractLabel(candidate),
        baselineIntelligenceIndex: baselineIntel,
        candidateIntelligenceIndex: candidateIntel,
        headlineDeltaPoints,
        maxHeadlineDropPoints,
        failOnTier1Critical,
        tier1CriticalRegressions,
        perTargetDeltas,
        failureReasons,
        passed: failureReasons.length === 0,
    };
}

/**
 * Resolves a baseline entry from a leaderboard file by matching `configSlug` (falling back
 * to the highest-ranked entry when no exact config match is present).
 */
export function FindBaselineInLeaderboard(
    leaderboard: Leaderboard,
    configSlug: string,
): LeaderboardEntry | null {
    if (leaderboard.entries.length === 0) return null;
    const normalized = BuildBenchmarkConfigSlug(configSlug);
    return (
        leaderboard.entries.find((e) => BuildBenchmarkConfigSlug(e.configSlug) === normalized) ??
        leaderboard.entries[0]
    );
}

/**
 * Facade class grouping MJ Bench scoring, Pareto ranking, export, leaderboard regeneration,
 * and comparison operations.
 */
export class MJBenchEngine {
    public ComputeBenchmarkIndices(
        definition: BenchmarkDefinition,
        perTargetScores: readonly TargetScoreInput[],
    ): ComputedBenchmarkScores {
        return ComputeBenchmarkIndices(definition, perTargetScores);
    }

    public ComputeParetoFrontier<T extends { intelligenceIndex: number; totalCostUsd: number }>(
        entries: readonly T[],
    ): Array<T & { paretoOptimal: boolean; paretoRank: number }> {
        return ComputeParetoFrontier(entries);
    }

    public ExportBenchmarkRun(repoRoot: string, artifact: BenchmarkRunArtifact): ExportBenchmarkRunResult {
        return ExportBenchmarkRun(repoRoot, artifact);
    }

    public RegenerateLeaderboards(repoRoot: string, generatedAt?: string): RegenerateLeaderboardsResult {
        return RegenerateLeaderboards(repoRoot, generatedAt);
    }

    public CompareRuns(
        baseline: BenchmarkRunArtifact | LeaderboardEntry,
        candidate: BenchmarkRunArtifact | LeaderboardEntry,
        thresholds: BenchmarkThresholdInput | BenchmarkThresholds,
    ): BenchmarkComparison {
        return CompareBenchmarkRuns(baseline, candidate, thresholds);
    }
}
