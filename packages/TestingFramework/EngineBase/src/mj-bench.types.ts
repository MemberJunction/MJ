/**
 * @fileoverview Pure, UI-safe types for MJ Bench definitions, run artifacts,
 * leaderboards, and regression comparisons. Mirrors `mj-bench/schema/*.schema.json`.
 * @module @memberjunction/testing-engine-base
 */

export type BenchmarkTargetKind = 'agent' | 'prompt' | 'service';

export interface BenchmarkThresholds {
  MaxHeadlineDropPoints: number;
  MaxCriticalDropPoints?: number;
  FailOnTier1Critical: boolean;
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
  };
  pillars: BenchmarkPillarDefinition[];
  /** Optional repo-relative path (inside mj-bench/) to the latest leaderboard JSON artifact. */
  leaderboardPath?: string;
  /** Optional repo-relative path (inside mj-bench/) to the leaderboard history JSON artifact. */
  historyPath?: string;
}

export interface BenchmarkConfigEntry {
  slug: string;
  aiConfigurationName: string;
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
  mjVersion: string;
  gitSha: string;
  runDate: string;
  configSlug: string;
  aiConfigurationId?: string;
  aiConfigurationName: string;
  judgeConfigName: string;
  resolvedModels?: string[];
  resolvedDecisionModels?: string[];
  resolvedJudgeModels?: string[];
  judgeModelWarnings?: string[];
  configMatchVerified?: boolean;
  configMatchWarnings?: string[];
  status?: 'complete' | 'partial';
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
  mjVersion: string;
  gitSha: string;
  runDate: string;
  runPath?: string;
  status?: 'complete' | 'partial';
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
