/**
 * @fileoverview MJ Bench composite scoring, Pareto ranking, canonical run export,
 * leaderboard regeneration, and release regression comparison engine.
 * @module @memberjunction/testing-engine
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SafeJSONParse } from '@memberjunction/global';
import {
    NormalizeLeaderboardEntryMetadata,
    type BenchmarkCalibrationReport,
    type BenchmarkComparison,
    type BenchmarkConfigsIndex,
    type BenchmarkDefinition,
    type BenchmarkInconclusiveReason,
    type BenchmarkIndices,
    type BenchmarkRunArtifact,
    type BenchmarkTargetDelta,
    type BenchmarkThresholds,
    type BenchmarkVarianceCalibrationOptions,
    type BenchmarkVarianceCalibrationResult,
    type BenchmarkVerdict,
    type Leaderboard,
    type LeaderboardEntry,
    type LeaderboardHistory,
    type PillarScore,
    type TargetScore,
} from '@memberjunction/testing-engine-base';
import {
    CalibrateBenchmarkVariance,
    ClassifyBenchmarkOutcome,
    ExportCalibrationReport,
    FindValidatedCalibrationReport,
    type BenchmarkOutcomeClassification,
    type BenchmarkOutcomeClassificationInput,
    type ExportCalibrationReportResult,
    type FindValidatedCalibrationOptions,
} from './MJBenchCalibrationAndVerdict';

/** Default relative directory of the versioned MJ Bench store from repo root. */
export const MJ_BENCH_DIR_NAME = 'mj-bench';

/** Default schema version written into MJ Bench run artifacts and leaderboards. */
export const MJ_BENCH_SCHEMA_VERSION = '1.0.0';

/** Default per-target drop tolerance (in points) for Tier-1 critical targets to absorb live LLM judge variance. */
export const DEFAULT_MAX_CRITICAL_DROP_POINTS = 2.0; // Matches typical live LLM judge variance on 0..100 scale

/** Scale multiplier converting 0..100 Intelligence Index into cost-normalized Value Score. */
const VALUE_COST_LOG_SCALE = 10; // Stretches sub-dollar costs ($0.10..$1.00) cleanly inside log10(1 + cost * 10)

/** Fallback denominator floor for zero-cost runs when computing Value Score. */
const VALUE_COST_LOG_FLOOR = 0.05; // Prevents division by zero when totalCostUsd === 0

/** Decimal rounding factor for 2-decimal index and delta outputs. */
const TWO_DECIMAL_FACTOR = 100; // Standard 0.01 precision for 0..100 benchmark indices

/** Decimal rounding factor for 4-decimal USD cost outputs. */
const COST_ROUNDING_FACTOR = 10_000; // Preserves sub-cent LLM run cost accuracy

/** Decimal rounding factor for 4-decimal coverage ratio outputs. */
const COVERAGE_ROUNDING_FACTOR = 10_000; // Matches 0.0001 precision for coverageRatio

/** Epsilon used when checking full benchmark coverage. */
const COVERAGE_EPSILON = 1e-6; // Prevents IEEE-754 rounding drift from falsely flagging 100% coverage as partial

/** Number of git SHA characters embedded in canonical run filenames. */
const GIT_SHA_SHORT_LENGTH = 7; // Matches `<YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json` contract

/** Number of hex characters of the benchmarkRunId hash embedded in canonical run filenames. */
const RUN_ID_SHORT_LENGTH = 8; // Prevents same-day/same-commit artifact overwrites across separate runs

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
    incomplete?: boolean;
    testRunIds?: string[];
}

/** Result of computing composite benchmark indices for a run. */
export interface ComputedBenchmarkScores {
    indices: BenchmarkIndices;
    pillarScores: PillarScore[];
    targetScores: TargetScore[];
    coverageRatio: number;
    status: 'complete' | 'partial';
    incompleteTargets: string[];
}

/** Options accepted by {@link RegenerateLeaderboards}. */
export interface RegenerateLeaderboardsOptions {
    /** Include partial (incomplete-coverage) runs in `latest.json` ranking. Defaults to `false`. */
    includePartial?: boolean;
    /** Include runs whose `configMatchVerified === false` in `latest.json` ranking. Defaults to `false`. */
    includeUnverified?: boolean;
    /** Include runs whose `verdict === 'inconclusive'` in `latest.json` ranking. Defaults to `false`. */
    includeInconclusive?: boolean;
}

/** Options accepted by {@link CompareBenchmarkRuns}. */
export interface CompareBenchmarkRunsOptions {
    /** Optional list of critical Tier-1 target IDs that must be present in the candidate run. */
    criticalTargetIds?: readonly string[];
    /** When true, confirmed regressions are reported in shadow/advisory mode with exitCode `0`. */
    advisory?: boolean;
}

/** Result of verifying that executed prompt-run models match an AI configuration's declared models. */
export interface ConfigMatchVerificationResult {
    /** `true` when verified against declared models, `false` on mismatch/missing evidence, `undefined` when config declares no models. */
    verified: boolean | undefined;
    warnings: string[];
}

/** Threshold input accepted by {@link CompareBenchmarkRuns}. */
export interface BenchmarkThresholdInput {
    maxHeadlineDropPoints: number;
    maxCriticalDropPoints?: number;
    failOnTier1Critical: boolean;
    advisoryMode?: boolean;
}

/** Result of exporting a run artifact to disk. */
export interface ExportBenchmarkRunResult {
    relativePath: string;
    absolutePath: string;
}

/** Options accepted by {@link ExportBenchmarkRun}. */
export interface ExportBenchmarkRunOptions {
    /** Allow overwriting an existing artifact file at the same path. Defaults to `false`. */
    force?: boolean;
    /** Optional subdirectory inside `mj-bench/` (defaults to `runs`; use `calibration/runs` for calibration repeats). */
    subDir?: string;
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

function trimEdgeChar(value: string, ch: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && value[start] === ch) start += 1;
    while (end > start && value[end - 1] === ch) end -= 1;
    return value.slice(start, end);
}

export function BuildBenchmarkConfigSlug(nameOrSlug: string): string {
    const normalized = nameOrSlug
        .trim()
        .toLowerCase()
        .replace(/^mj\s+bench:\s*/i, '')
        .replace(/[^a-z0-9]+/g, '-');
    return trimEdgeChar(normalized, '-') || 'unknown-config';
}

/**
 * Extracts an explicit MJ Bench target ID from a test's `Configuration` JSON
 * (`mjBenchTargetId`) or `Tags` (`mj-bench:<targetId>`).
 */
export function ExtractMJBenchTargetId(configuration?: string | null, tags?: string | null): string | undefined {
    if (configuration && configuration.trim()) {
        const parsed = SafeJSONParse<{ mjBenchTargetId?: unknown }>(configuration);
        if (typeof parsed?.mjBenchTargetId === 'string' && parsed.mjBenchTargetId.trim()) {
            return parsed.mjBenchTargetId.trim();
        }
    }
    if (tags && tags.trim()) {
        const trimmed = tags.trim();
        const tagList: string[] = [];
        if (trimmed.startsWith('[')) {
            const parsedTags = SafeJSONParse<unknown>(trimmed);
            if (Array.isArray(parsedTags)) {
                for (const item of parsedTags) {
                    if (typeof item === 'string') tagList.push(item);
                }
            }
        } else {
            tagList.push(...trimmed.split(/[,\s]+/));
        }
        for (const tag of tagList) {
            const match = /^mj-bench:(.+)$/i.exec(tag.trim());
            if (match?.[1]?.trim()) {
                return match[1].trim();
            }
        }
    }
    return undefined;
}

/**
 * Verifies that executed model names observed in `MJ: AI Prompt Runs` match the
 * models declared by an AI configuration (`MJBench.PrimaryModels` / `MJBench.FallbackModels`).
 * Decision-type models (`resolvedDecisionModels`) are verified separately against
 * `MJBench.DecisionModels` and are never checked against chat `PrimaryModels`.
 * Returns `verified: undefined` when no applicable declared models exist to verify.
 */
export function VerifyBenchmarkConfigMatch(input: {
    aiConfigurationName: string;
    primaryModels?: readonly string[];
    fallbackModels?: readonly string[];
    decisionModels?: readonly string[];
    resolvedModels?: readonly string[];
    resolvedDecisionModels?: readonly string[];
}): ConfigMatchVerificationResult {
    const primary = (input.primaryModels ?? []).map(m => m.trim()).filter(Boolean);
    const fallback = (input.fallbackModels ?? []).map(m => m.trim()).filter(Boolean);
    const decision = (input.decisionModels ?? []).map(m => m.trim()).filter(Boolean);
    const allowedChatList = [...primary, ...fallback];
    if (allowedChatList.length === 0 && decision.length === 0) {
        return { verified: undefined, warnings: [] };
    }

    const resolvedChat = (input.resolvedModels ?? []).map(m => m.trim()).filter(Boolean);
    const resolvedDecision = (input.resolvedDecisionModels ?? []).map(m => m.trim()).filter(Boolean);
    if (resolvedChat.length === 0 && resolvedDecision.length === 0) {
        return {
            verified: false,
            warnings: [
                `No executed AI Prompt Runs were recorded to verify model selection for configuration '${input.aiConfigurationName}'.`,
            ],
        };
    }

    const warnings: string[] = [];
    let verifiedCount = 0;

    if (allowedChatList.length > 0 && resolvedChat.length > 0) {
        verifiedCount += 1;
        const allowedSet = new Set(allowedChatList.map(m => m.toLowerCase()));
        const unexpected = [...new Set(resolvedChat.filter(m => !allowedSet.has(m.toLowerCase())))];
        if (unexpected.length > 0) {
            warnings.push(
                `Configuration '${input.aiConfigurationName}' expected [${allowedChatList.join(', ')}] but executed [${unexpected.join(', ')}].`,
            );
        }
    }

    if (decision.length > 0 && resolvedDecision.length > 0) {
        verifiedCount += 1;
        const allowedDecisionSet = new Set(decision.map(m => m.toLowerCase()));
        const unexpectedDecision = [...new Set(resolvedDecision.filter(m => !allowedDecisionSet.has(m.toLowerCase())))];
        if (unexpectedDecision.length > 0) {
            warnings.push(
                `Configuration '${input.aiConfigurationName}' expected decision models [${decision.join(', ')}] but executed [${unexpectedDecision.join(', ')}].`,
            );
        }
    }

    if (verifiedCount === 0) {
        return { verified: undefined, warnings: [] };
    }

    return { verified: warnings.length === 0, warnings };
}

/**
 * Computes weighted `intelligenceIndex`, `reliabilityPassK`, `latencyP50Ms`, `latencyP95Ms`,
 * `totalCostUsd`, `valueScore`, `coverageRatio`, `status`, and per-pillar rollups from target
 * scores and a definition.
 *
 * Missing targets contribute `0` to `intelligenceIndex` and `reliabilityPassK` (never renormalizing
 * a partial run up to 100). Latencies average over evaluated targets only.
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
    const incompleteTargets: string[] = [];

    let weightedIntelSum = 0;
    let weightedPassKSum = 0;
    let weightedP50Sum = 0;
    let weightedP95Sum = 0;
    let totalPillarWeight = 0;
    let evaluatedWeight = 0;
    let activeLatencyPillarWeight = 0;
    let totalCostUsd = 0;
    let totalTargetCount = 0;
    let evaluatedTargetCount = 0;

    for (const pillar of definition.pillars) {
        const rollup = computePillarRollup(pillar, scoreById);
        pillarScores.push(rollup.pillarScore);
        normalizedTargets.push(...rollup.targetScores);
        incompleteTargets.push(...rollup.incompleteTargets);
        totalCostUsd += rollup.pillarScore.totalCostUsd;
        totalTargetCount += rollup.pillarScore.targetCount;
        evaluatedTargetCount += rollup.pillarScore.evaluatedCount;
        totalPillarWeight += pillar.weight;

        // Missing targets contribute 0 to full-definition weighted score (never inflate partial runs to 100)
        weightedIntelSum += rollup.pillarScore.intelligenceIndex * pillar.weight;
        weightedPassKSum += rollup.pillarScore.reliabilityPassK * pillar.weight;
        evaluatedWeight += pillar.weight * rollup.evaluatedFraction;

        if (rollup.pillarScore.evaluatedCount > 0) {
            weightedP50Sum += rollup.pillarScore.latencyP50Ms * pillar.weight;
            weightedP95Sum += rollup.pillarScore.latencyP95Ms * pillar.weight;
            activeLatencyPillarWeight += pillar.weight;
        }
    }

    const intel = totalPillarWeight > 0 ? weightedIntelSum / totalPillarWeight : 0;
    const passK = totalPillarWeight > 0 ? weightedPassKSum / totalPillarWeight : 0;
    const p50 = activeLatencyPillarWeight > 0 ? weightedP50Sum / activeLatencyPillarWeight : 0;
    const p95 = activeLatencyPillarWeight > 0 ? weightedP95Sum / activeLatencyPillarWeight : 0;
    const roundedIntel = roundTo(clampScore(intel), TWO_DECIMAL_FACTOR);
    const roundedCost = roundTo(Math.max(0, totalCostUsd), COST_ROUNDING_FACTOR);
    const costDenominator = Math.max(VALUE_COST_LOG_FLOOR, Math.log10(1 + roundedCost * VALUE_COST_LOG_SCALE));
    const valueScore = roundTo(roundedIntel / costDenominator, TWO_DECIMAL_FACTOR);
    const coverageRatio = totalPillarWeight > 0
        ? roundTo(Math.max(0, Math.min(1, evaluatedWeight / totalPillarWeight)), COVERAGE_ROUNDING_FACTOR)
        : 0;
    const isComplete =
        totalTargetCount > 0 &&
        evaluatedTargetCount === totalTargetCount &&
        incompleteTargets.length === 0;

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
        coverageRatio,
        status: isComplete ? 'complete' : 'partial',
        incompleteTargets,
    };
}

function computePillarRollup(
    pillar: BenchmarkDefinition['pillars'][number],
    scoreById: Map<string, TargetScoreInput>,
): { pillarScore: PillarScore; targetScores: TargetScore[]; evaluatedFraction: number; incompleteTargets: string[] } {
    const targetScores: TargetScore[] = [];
    const incompleteTargets: string[] = [];
    let intelSum = 0;
    let passKSum = 0;
    let p50Sum = 0;
    let p95Sum = 0;
    let evaluatedWeightSum = 0;
    let totalTargetWeight = 0;
    let costSum = 0;
    let evaluatedCount = 0;

    for (const target of pillar.targets) {
        totalTargetWeight += target.weight;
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
        evaluatedWeightSum += target.weight;
        if (hit.incomplete) {
            incompleteTargets.push(target.id);
        }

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
            ...(hit.incomplete ? { incomplete: true } : {}),
            ...(hit.testRunIds ? { testRunIds: [...hit.testRunIds] } : {}),
        });
    }

    return {
        pillarScore: {
            pillarId: pillar.id,
            pillarName: pillar.name,
            weight: pillar.weight,
            tier: pillar.tier,
            // Divide intelligence & pass^k by TOTAL pillar weight so missing targets contribute 0
            intelligenceIndex: totalTargetWeight > 0 ? roundTo(clampScore(intelSum / totalTargetWeight), TWO_DECIMAL_FACTOR) : 0,
            reliabilityPassK: totalTargetWeight > 0 ? roundTo(clampScore(passKSum / totalTargetWeight), TWO_DECIMAL_FACTOR) : 0,
            // Average latencies over evaluated targets only
            latencyP50Ms: evaluatedWeightSum > 0 ? roundTo(p50Sum / evaluatedWeightSum, TWO_DECIMAL_FACTOR) : 0,
            latencyP95Ms: evaluatedWeightSum > 0 ? roundTo(p95Sum / evaluatedWeightSum, TWO_DECIMAL_FACTOR) : 0,
            totalCostUsd: roundTo(costSum, COST_ROUNDING_FACTOR),
            targetCount: pillar.targets.length,
            evaluatedCount,
        },
        targetScores,
        evaluatedFraction: totalTargetWeight > 0 ? evaluatedWeightSum / totalTargetWeight : 0,
        incompleteTargets,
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
 * `mj-bench/runs/<mjVersion>/<YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json`.
 */
export function BuildBenchmarkRunRelativePath(
    artifact: Pick<BenchmarkRunArtifact, 'mjVersion' | 'runDate' | 'configSlug' | 'gitSha' | 'benchmarkRunId'>,
    subDir: string = 'runs',
): string {
    const safeVersion = sanitizePathSegment(artifact.mjVersion, '0.0.0');
    const datePart = artifact.runDate.slice(0, 10).replace(/[^0-9-]/g, '') || '1970-01-01';
    const slug = BuildBenchmarkConfigSlug(artifact.configSlug);
    const sha7 = artifact.gitSha.trim().toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, GIT_SHA_SHORT_LENGTH) || '0000000';
    const runId8 = crypto
        .createHash('sha256')
        .update((artifact.benchmarkRunId || `${datePart}-${slug}-${sha7}`).trim())
        .digest('hex')
        .slice(0, RUN_ID_SHORT_LENGTH);
    const cleanSubDir = trimEdgeChar(subDir, '/') || 'runs';
    return path.posix.join(MJ_BENCH_DIR_NAME, cleanSubDir, safeVersion, `${datePart}_${slug}_${sha7}_${runId8}.json`);
}

function sanitizePathSegment(value: string, fallback: string): string {
    const cleaned = value.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
}

/**
 * Atomically writes a benchmark run JSON artifact under `mj-bench/runs/<mjVersion>/`
 * via temp-file + rename so readers never observe partially written JSON.
 * Refuses to overwrite an existing artifact whose `benchmarkRunId` differs or cannot be parsed
 * unless `options.force` is `true`.
 */
export function ExportBenchmarkRun(
    repoRoot: string,
    artifact: BenchmarkRunArtifact,
    options?: ExportBenchmarkRunOptions,
): ExportBenchmarkRunResult {
    const relativePath = BuildBenchmarkRunRelativePath(artifact, options?.subDir);
    const absolutePath = path.join(repoRoot, relativePath);
    if (fs.existsSync(absolutePath) && !options?.force) {
        const existing = SafeJSONParse<{ benchmarkRunId?: string }>(fs.readFileSync(absolutePath, 'utf8'));
        if (!existing?.benchmarkRunId || existing.benchmarkRunId !== artifact.benchmarkRunId) {
            throw new Error(
                `Refusing to overwrite existing benchmark artifact '${relativePath}' (existing benchmarkRunId='${existing?.benchmarkRunId ?? 'unknown'}', incoming='${artifact.benchmarkRunId}').`,
            );
        }
    }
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
 * Partial (incomplete-coverage) runs are excluded from `latest.json` unless `options.includePartial` is true.
 */
export function RegenerateLeaderboards(
    repoRoot: string,
    generatedAt?: string,
    options?: RegenerateLeaderboardsOptions,
): RegenerateLeaderboardsResult {
    const runsDir = path.join(repoRoot, MJ_BENCH_DIR_NAME, 'runs');
    const runFiles = collectRunJsonFiles(runsDir);
    const loaded: Array<{ artifact: BenchmarkRunArtifact; runPath: string }> = runFiles.map((absPath) => ({
        artifact: JSON.parse(fs.readFileSync(absPath, 'utf8')) as BenchmarkRunArtifact,
        runPath: path.relative(repoRoot, absPath).split(path.sep).join('/'),
    }));

    const includePartial = options?.includePartial === true;
    const includeUnverified = options?.includeUnverified === true;
    const includeInconclusive = options?.includeInconclusive === true;
    const timestamp = generatedAt ?? new Date().toISOString();
    const sortedByDate = [...loaded].sort((a, b) => a.artifact.runDate.localeCompare(b.artifact.runDate));
    const latestPool = sortedByDate.filter((item) => {
        if (!includePartial && isPartialArtifact(item.artifact)) return false;
        if (!includeUnverified && item.artifact.configMatchVerified === false) return false;
        if (!includeInconclusive && item.artifact.verdict === 'inconclusive') return false;
        return true;
    });
    const latestMjVersion = latestPool.length > 0
        ? findLatestMjVersion(latestPool.map((x) => x.artifact.mjVersion))
        : null;

    const historyEntries = buildRankedEntries(sortedByDate);
    const latestCandidates = selectLatestPerConfig(latestPool, latestMjVersion);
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

function isPartialArtifact(artifact: BenchmarkRunArtifact): boolean {
    if (artifact.status === 'partial') return true;
    if (typeof artifact.coverageRatio === 'number' && artifact.coverageRatio < 1 - COVERAGE_EPSILON) {
        return true;
    }
    return false;
}

function buildRankedEntries(
    items: readonly { artifact: BenchmarkRunArtifact; runPath: string }[],
): LeaderboardEntry[] {
    const raw = items.map(({ artifact, runPath }) => {
        const modelsUsed =
            artifact.modelsUsed && artifact.modelsUsed.length > 0
                ? [...artifact.modelsUsed]
                : artifact.resolvedModels && artifact.resolvedModels.length > 0
                  ? [...artifact.resolvedModels]
                  : artifact.modelOverrideName
                    ? [artifact.modelOverrideName]
                    : undefined;
        const base: LeaderboardEntry = {
            rank: 1,
            benchmarkRunId: artifact.benchmarkRunId,
            configSlug: artifact.configSlug,
            ...(artifact.aiConfigurationId ? { aiConfigurationId: artifact.aiConfigurationId } : {}),
            aiConfigurationName: artifact.aiConfigurationName,
            ...(artifact.configKind ? { configKind: artifact.configKind } : {}),
            ...(artifact.vendor ? { vendor: artifact.vendor } : {}),
            ...(artifact.modelFamily ? { modelFamily: artifact.modelFamily } : {}),
            ...(modelsUsed ? { modelsUsed } : {}),
            mjVersion: artifact.mjVersion,
            gitSha: artifact.gitSha,
            runDate: artifact.runDate,
            runPath,
            ...(artifact.status ? { status: artifact.status } : {}),
            ...(artifact.verdict ? { verdict: artifact.verdict } : {}),
            ...(artifact.inconclusiveReason ? { inconclusiveReason: artifact.inconclusiveReason } : {}),
            ...(artifact.inconclusiveDetail ? { inconclusiveDetail: artifact.inconclusiveDetail } : {}),
            ...(typeof artifact.coverageRatio === 'number' ? { coverageRatio: artifact.coverageRatio } : {}),
            ...(typeof artifact.configMatchVerified === 'boolean' ? { configMatchVerified: artifact.configMatchVerified } : {}),
            intelligenceIndex: artifact.indices.intelligenceIndex,
            reliabilityPassK: artifact.indices.reliabilityPassK,
            latencyP50Ms: artifact.indices.latencyP50Ms,
            latencyP95Ms: artifact.indices.latencyP95Ms,
            totalCostUsd: artifact.indices.totalCostUsd,
            valueScore: artifact.indices.valueScore,
            paretoOptimal: false,
            paretoRank: 1,
            pillarScores: artifact.pillarScores,
            targetScores: artifact.targetScores,
        };
        return NormalizeLeaderboardEntryMetadata(base, modelsUsed);
    });

    const withPareto = ComputeParetoFrontier(raw);
    const sorted = [...withPareto].sort((a, b) => {
        if (b.intelligenceIndex !== a.intelligenceIndex) return b.intelligenceIndex - a.intelligenceIndex;
        if (b.reliabilityPassK !== a.reliabilityPassK) return b.reliabilityPassK - a.reliabilityPassK;
        return a.totalCostUsd - b.totalCostUsd;
    });

    return sorted.map((entry, idx) => ({
        ...entry,
        rank: idx + 1,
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
 * thresholds (`maxHeadlineDropPoints`, `failOnTier1Critical`, and target coverage).
 * Throws explicitly if comparing a run against itself.
 */
export function CompareBenchmarkRuns(
    baseline: BenchmarkRunArtifact | LeaderboardEntry,
    candidate: BenchmarkRunArtifact | LeaderboardEntry,
    thresholds: BenchmarkThresholdInput | BenchmarkThresholds,
    options?: CompareBenchmarkRunsOptions,
): BenchmarkComparison {
    if (
        baseline.benchmarkRunId &&
        candidate.benchmarkRunId &&
        baseline.benchmarkRunId === candidate.benchmarkRunId
    ) {
        throw new Error(
            `Refusing to compare benchmark run '${candidate.benchmarkRunId}' against itself.`,
        );
    }

    const maxHeadlineDropPoints =
        'maxHeadlineDropPoints' in thresholds
            ? thresholds.maxHeadlineDropPoints
            : thresholds.MaxHeadlineDropPoints;
    const maxCriticalDropPoints =
        ('maxCriticalDropPoints' in thresholds
            ? thresholds.maxCriticalDropPoints
            : 'MaxCriticalDropPoints' in thresholds
              ? thresholds.MaxCriticalDropPoints
              : undefined) ?? DEFAULT_MAX_CRITICAL_DROP_POINTS;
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
    const candidateById = new Map<string, TargetScore>();
    for (const target of candidate.targetScores) {
        candidateById.set(target.targetId.trim().toLowerCase(), target);
    }

    const missingTargetIds = new Set<string>();
    const missingTargetLabels: string[] = [];
    for (const baseTarget of baseline.targetScores) {
        const key = baseTarget.targetId.trim().toLowerCase();
        if (!candidateById.has(key) && !missingTargetIds.has(key)) {
            missingTargetIds.add(key);
            missingTargetLabels.push(
                baseTarget.critical ? `${baseTarget.targetName} [critical]` : baseTarget.targetName,
            );
        }
    }
    for (const criticalId of options?.criticalTargetIds ?? []) {
        const key = criticalId.trim().toLowerCase();
        if (!candidateById.has(key) && !missingTargetIds.has(key)) {
            missingTargetIds.add(key);
            missingTargetLabels.push(`${criticalId} [critical]`);
        }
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
        if (delta.critical && delta.deltaPoints < -maxCriticalDropPoints) {
            tier1CriticalRegressions.push(delta);
        }
    }

    const failureReasons: string[] = [];
    const baselineInconclusive =
        baseline.verdict === 'inconclusive' || baseline.configMatchVerified === false;
    const candidateInconclusive =
        candidate.verdict === 'inconclusive' ||
        (candidate.configMatchVerified === false && candidate.verdict !== 'regression');

    let inconclusiveReason: BenchmarkInconclusiveReason | undefined =
        candidate.verdict === 'inconclusive'
            ? candidate.inconclusiveReason
            : baseline.verdict === 'inconclusive'
              ? baseline.inconclusiveReason
              : undefined;
    let inconclusiveDetail: string | undefined =
        candidate.verdict === 'inconclusive'
            ? candidate.inconclusiveDetail
            : baseline.verdict === 'inconclusive'
              ? baseline.inconclusiveDetail
              : undefined;

    if (baseline.verdict === 'inconclusive' || baseline.configMatchVerified === false) {
        inconclusiveReason =
            inconclusiveReason ??
            (baseline.configMatchVerified === false ? 'model-substitution' : 'unknown');
        inconclusiveDetail =
            inconclusiveDetail ??
            'Baseline run is inconclusive and cannot be used for regression gating.';
        failureReasons.push(
            `Baseline run is inconclusive (${inconclusiveReason}); cannot trust comparison against an unreliable baseline.`,
        );
    }
    if (candidate.verdict === 'inconclusive') {
        inconclusiveReason = inconclusiveReason ?? 'unknown';
        const reasonDetail = inconclusiveDetail
            ? `${inconclusiveReason}: ${inconclusiveDetail}`
            : inconclusiveReason;
        failureReasons.push(
            `Candidate run was classified as inconclusive (${reasonDetail}); cannot trust score comparison as a code regression.`,
        );
    }
    if (candidate.configMatchVerified === false) {
        if (!inconclusiveReason) {
            inconclusiveReason = 'model-substitution';
            inconclusiveDetail = 'Executed models did not match declared configuration (configMatchVerified is false).';
        }
        failureReasons.push(
            `Candidate run failed config-match verification (configMatchVerified is false); executed models did not match declared configuration.`,
        );
    }
    if (candidate.status === 'partial') {
        failureReasons.push(
            `Candidate run has status 'partial' and cannot pass release regression gating.`,
        );
    }
    const incompleteIdSet = new Set<string>();
    for (const target of candidate.targetScores) {
        if (target.incomplete) {
            incompleteIdSet.add(target.targetId);
        }
    }
    if ('incompleteTargets' in candidate && Array.isArray(candidate.incompleteTargets)) {
        for (const targetId of candidate.incompleteTargets) {
            if (targetId?.trim()) {
                incompleteIdSet.add(targetId.trim());
            }
        }
    }
    if (incompleteIdSet.size > 0) {
        failureReasons.push(
            `Candidate run has incomplete target(s): ${[...incompleteIdSet].join(', ')}.`,
        );
    }
    if (missingTargetLabels.length > 0) {
        failureReasons.push(
            `Candidate run is missing required baseline/critical target(s): ${missingTargetLabels.join(', ')}.`,
        );
    }
    if (headlineDeltaPoints < -maxHeadlineDropPoints) {
        failureReasons.push(
            `Headline Intelligence Index dropped ${Math.abs(headlineDeltaPoints).toFixed(2)} pts (exceeds maxHeadlineDropPoints=${maxHeadlineDropPoints}).`,
        );
    }
    if (failOnTier1Critical && tier1CriticalRegressions.length > 0) {
        const names = tier1CriticalRegressions.map((r) => `${r.targetName} (${r.deltaPoints.toFixed(2)} pts)`).join(', ');
        failureReasons.push(
            `Tier-1 critical target regressions detected (exceeds maxCriticalDropPoints=${maxCriticalDropPoints}): ${names}.`,
        );
    }

    const advisoryRequested =
        options?.advisory === true ||
        ('advisoryMode' in thresholds && thresholds.advisoryMode === true) ||
        ('AdvisoryMode' in thresholds && thresholds.AdvisoryMode === true);
    const isInconclusive = baselineInconclusive || candidateInconclusive;

    let verdict: BenchmarkVerdict;
    let exitCode: 0 | 1 | 2;
    let advisoryOnly = false;
    if (isInconclusive) {
        verdict = 'inconclusive';
        exitCode = 2;
    } else if (failureReasons.length > 0) {
        verdict = 'regression';
        advisoryOnly = advisoryRequested;
        exitCode = advisoryRequested ? 0 : 1;
    } else {
        verdict = 'pass';
        exitCode = 0;
    }

    return {
        baselineLabel: extractLabel(baseline),
        candidateLabel: extractLabel(candidate),
        baselineIntelligenceIndex: baselineIntel,
        candidateIntelligenceIndex: candidateIntel,
        headlineDeltaPoints,
        maxHeadlineDropPoints,
        maxCriticalDropPoints,
        failOnTier1Critical,
        tier1CriticalRegressions,
        missingTargets: [...missingTargetIds],
        perTargetDeltas,
        failureReasons,
        passed: failureReasons.length === 0,
        verdict,
        exitCode,
        ...(advisoryOnly ? { advisoryOnly: true } : {}),
        ...(isInconclusive && inconclusiveReason ? { inconclusiveReason } : {}),
        ...(isInconclusive && inconclusiveDetail ? { inconclusiveDetail } : {}),
        ...(isInconclusive ? { recommendedAction: 'retry-or-alert-ops' as const } : {}),
    };
}

/**
 * Resolves a baseline entry from a leaderboard file by exact normalized `configSlug`.
 * Returns `null` when no matching configuration exists (never silently substituting another config).
 */
export function FindBaselineInLeaderboard(
    leaderboard: Leaderboard,
    configSlug: string,
): LeaderboardEntry | null {
    if (leaderboard.entries.length === 0 || !configSlug.trim()) return null;
    const normalized = BuildBenchmarkConfigSlug(configSlug);
    return (
        leaderboard.entries.find((e) => BuildBenchmarkConfigSlug(e.configSlug) === normalized) ??
        null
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

    public ExportBenchmarkRun(
        repoRoot: string,
        artifact: BenchmarkRunArtifact,
        options?: ExportBenchmarkRunOptions,
    ): ExportBenchmarkRunResult {
        return ExportBenchmarkRun(repoRoot, artifact, options);
    }

    public RegenerateLeaderboards(
        repoRoot: string,
        generatedAt?: string,
        options?: RegenerateLeaderboardsOptions,
    ): RegenerateLeaderboardsResult {
        return RegenerateLeaderboards(repoRoot, generatedAt, options);
    }

    public CompareRuns(
        baseline: BenchmarkRunArtifact | LeaderboardEntry,
        candidate: BenchmarkRunArtifact | LeaderboardEntry,
        thresholds: BenchmarkThresholdInput | BenchmarkThresholds,
        options?: CompareBenchmarkRunsOptions,
    ): BenchmarkComparison {
        return CompareBenchmarkRuns(baseline, candidate, thresholds, options);
    }

    public ClassifyOutcome(
        input: BenchmarkOutcomeClassificationInput,
    ): BenchmarkOutcomeClassification {
        return ClassifyBenchmarkOutcome(input);
    }

    public CalibrateVariance(
        scores: readonly number[],
        options?: BenchmarkVarianceCalibrationOptions,
    ): BenchmarkVarianceCalibrationResult {
        return CalibrateBenchmarkVariance(scores, options);
    }

    public ExportCalibrationReport(
        repoRoot: string,
        report: BenchmarkCalibrationReport,
    ): ExportCalibrationReportResult {
        return ExportCalibrationReport(repoRoot, report);
    }

    public FindValidatedCalibrationReport(
        repoRoot: string,
        configSlugOrOptions?: string | FindValidatedCalibrationOptions,
    ): BenchmarkCalibrationReport | null {
        return FindValidatedCalibrationReport(repoRoot, configSlugOrOptions);
    }
}
