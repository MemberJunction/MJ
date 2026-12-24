/**
 * @fileoverview Pure, UI-safe types for MJ Bench definitions, run artifacts,
 * leaderboards, regression comparisons, inconclusive verdicts, and variance calibration.
 * Mirrors `mj-bench/schema/*.schema.json`.
 * @module @memberjunction/testing-engine-base
 */

export type BenchmarkTargetKind = 'agent' | 'prompt' | 'service';

/** Classification of the evaluated benchmark configuration. */
export type BenchmarkConfigKind = 'single-model' | 'model-family' | 'blended-config';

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
  | 'malformed-judge-output'
  | 'unknown';

export interface BenchmarkThresholds {
  MaxHeadlineDropPoints: number;
  MaxCriticalDropPoints?: number;
  FailOnTier1Critical: boolean;
  AdvisoryMode?: boolean;
}

export interface BenchmarkTargetDefinition {
  id: string;
  name: string;
  kind: BenchmarkTargetKind;
  weight: number;
  critical?: boolean;
  suiteName?: string;
  serviceClass?: string;
  notes?: string;
}

export interface BenchmarkPillarDefinition {
  id: string;
  name: string;
  description?: string;
  weight: number;
  tier: number;
  targets: BenchmarkTargetDefinition[];
}

export interface BenchmarkDefinition {
  $schema?: string;
  benchmarkVersion: string;
  name: string;
  description: string;
  createdAt?: string;
  judgeConfigName: string;
  thresholds: {
    maxHeadlineDropPoints: number;
    maxCriticalDropPoints?: number;
    failOnTier1Critical: boolean;
    advisoryMode?: boolean;
  };
  pillars: BenchmarkPillarDefinition[];
  /** Optional repo-relative path (inside mj-bench/) to the latest leaderboard JSON artifact. */
  leaderboardPath?: string;
  /** Optional repo-relative path (inside mj-bench/) to the leaderboard history JSON artifact. */
  historyPath?: string;
  /** Optional repo-relative directory (inside mj-bench/) containing empirical calibration reports. */
  calibrationPath?: string;
}

export interface BenchmarkConfigEntry {
  slug: string;
  aiConfigurationName: string;
  configKind?: BenchmarkConfigKind;
  vendor?: string;
  modelFamily?: string;
  family?: string;
  tier?: string;
}

export interface BenchmarkConfigsIndex {
  version: string;
  judgeConfigName: string;
  configs: BenchmarkConfigEntry[];
}

export interface BenchmarkIndices {
  intelligenceIndex: number;
  reliabilityPassK: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalCostUsd: number;
  valueScore: number;
}

export interface PillarScore {
  pillarId: string;
  pillarName: string;
  weight: number;
  tier: number;
  intelligenceIndex: number;
  reliabilityPassK: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalCostUsd: number;
  targetCount: number;
  evaluatedCount: number;
}

export interface TargetScore {
  targetId: string;
  targetName: string;
  pillarId: string;
  kind: BenchmarkTargetKind;
  critical?: boolean;
  score: number;
  passK: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalCostUsd: number;
  trialsExecuted: number;
  trialsPassed: number;
  incomplete?: boolean;
  testRunIds?: string[];
}

export interface BenchmarkRunArtifact {
  $schema?: string;
  schemaVersion: '1.0.0';
  benchmarkRunId: string;
  benchmarkVersion: string;
  definitionName?: string;
  mjVersion: string;
  gitSha: string;
  runDate: string;
  configSlug: string;
  aiConfigurationId?: string;
  aiConfigurationName: string;
  configKind?: BenchmarkConfigKind;
  vendor?: string;
  modelFamily?: string;
  modelsUsed?: readonly string[];
  modelOverrideId?: string;
  modelOverrideName?: string;
  judgeConfigName: string;
  resolvedModels?: string[];
  resolvedDecisionModels?: string[];
  resolvedJudgeModels?: string[];
  judgeModelWarnings?: string[];
  configMatchVerified?: boolean;
  configMatchWarnings?: string[];
  status?: 'complete' | 'partial';
  verdict?: BenchmarkVerdict;
  inconclusiveReason?: BenchmarkInconclusiveReason;
  inconclusiveDetail?: string;
  recommendedAction?: 'retry-or-alert-ops';
  coverageRatio?: number;
  unmatchedTests?: string[];
  incompleteTargets?: string[];
  kTrials: number;
  suiteRunIds?: string[];
  indices: BenchmarkIndices;
  pillarScores: PillarScore[];
  targetScores: TargetScore[];
  metadata?: Record<string, unknown>;
}

export interface LeaderboardEntry {
  rank: number;
  benchmarkRunId: string;
  configSlug: string;
  aiConfigurationId?: string;
  aiConfigurationName: string;
  configKind?: BenchmarkConfigKind;
  vendor?: string;
  modelFamily?: string;
  modelsUsed?: readonly string[];
  mjVersion: string;
  gitSha: string;
  runDate: string;
  runPath?: string;
  status?: 'complete' | 'partial';
  verdict?: BenchmarkVerdict;
  inconclusiveReason?: BenchmarkInconclusiveReason;
  inconclusiveDetail?: string;
  coverageRatio?: number;
  configMatchVerified?: boolean;
  intelligenceIndex: number;
  reliabilityPassK: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalCostUsd: number;
  valueScore: number;
  paretoOptimal: boolean;
  paretoRank: number;
  pillarScores: PillarScore[];
  targetScores: TargetScore[];
}

/** Alias for {@link LeaderboardEntry} used in MJ Bench v1.1 APIs. */
export type MJBenchEntry = LeaderboardEntry;

/** Alias for {@link LeaderboardEntry} used in leaderboard queries and UI components. */
export type BenchmarkLeaderboardEntry = LeaderboardEntry;

export interface Leaderboard {
  $schema?: string;
  version: string;
  generatedAt: string;
  latestMjVersion: string | null;
  entries: LeaderboardEntry[];
}

export interface LeaderboardHistory {
  $schema?: string;
  version: string;
  generatedAt: string;
  latestMjVersion: string | null;
  entries: LeaderboardEntry[];
}

export interface BenchmarkTargetDelta {
  targetId: string;
  targetName: string;
  pillarId: string;
  critical: boolean;
  baselineScore: number;
  candidateScore: number;
  deltaPoints: number;
  baselinePassK: number;
  candidatePassK: number;
  passKDeltaPoints: number;
}

export interface BenchmarkComparison {
  baselineLabel: string;
  candidateLabel: string;
  baselineIntelligenceIndex: number;
  candidateIntelligenceIndex: number;
  headlineDeltaPoints: number;
  maxHeadlineDropPoints: number;
  maxCriticalDropPoints?: number;
  failOnTier1Critical: boolean;
  tier1CriticalRegressions: BenchmarkTargetDelta[];
  missingTargets?: string[];
  perTargetDeltas: BenchmarkTargetDelta[];
  failureReasons: string[];
  passed: boolean;
  verdict: BenchmarkVerdict;
  exitCode: 0 | 1 | 2;
  advisoryOnly?: boolean;
  inconclusiveReason?: BenchmarkInconclusiveReason;
  inconclusiveDetail?: string;
  recommendedAction?: 'retry-or-alert-ops';
  baselineMissing?: boolean;
}

/** Options controlling empirical variance calibration across repeated identical-config runs. */
export interface BenchmarkVarianceCalibrationOptions {
  HeadlineDropThreshold?: number;
  CriticalDropThreshold?: number;
  /** Optional per-critical-target score vectors (one array of N run scores per Tier-1 critical target). */
  CriticalTargetScoreSeries?: ReadonlyArray<readonly number[]>;
  ExcludedFailedRuns?: number;
  ExcludedInconclusiveRuns?: number;
}

/** Empirical variance calibration statistics computed across N identical-config runs. */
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
  RecommendedHeadlineFloor: number;
  RecommendedCriticalFloor: number;
  ThresholdValidated: boolean;
  ExcludedFailedRuns?: number;
  ExcludedInconclusiveRuns?: number;
}

/** Persisted empirical calibration report saved under `mj-bench/calibration/`. */
export interface BenchmarkCalibrationReport {
  $schema?: string;
  schemaVersion: '1.0.0';
  generatedAt: string;
  benchmarkVersion: string;
  mjVersion: string;
  gitSha: string;
  configSlug: string;
  aiConfigurationName: string;
  configKind?: BenchmarkConfigKind;
  vendor?: string;
  modelFamily?: string;
  scores: number[];
  runArtifacts?: string[];
  calibration: BenchmarkVarianceCalibrationResult;
}

/** Remote operation key for loading benchmark definitions, leaderboards, and trend history. */
export const TESTING_GET_BENCHMARK_LEADERBOARD_KEY = 'Testing.GetBenchmarkLeaderboard' as const;

/** Metadata summary of an available benchmark definition (repo-shipped or live DB). */
export interface BenchmarkDefinitionSummary {
  Id: string;
  Name: string;
  Version: string;
  Description: string;
  Source: 'repository' | 'database';
  PillarCount: number;
  TargetCount: number;
}

/** Input payload for `Testing.GetBenchmarkLeaderboard`. */
export interface GetBenchmarkLeaderboardInput {
  BenchmarkId?: string | null;
}

/** Output payload for `Testing.GetBenchmarkLeaderboard`. */
export interface GetBenchmarkLeaderboardOutput {
  Definitions: BenchmarkDefinitionSummary[];
  ActiveBenchmarkId: string;
  Leaderboard: Leaderboard | null;
  History: LeaderboardHistory | null;
  Source: 'artifact' | 'live-db' | 'none';
  /** Non-fatal warning message (e.g. missing artifact or disjoint live-DB suites). */
  Warning?: string;
  /** For live-db leaderboards, number of shared suites every compared configuration ran. */
  ComparableSuiteCount?: number;
}
