/**
 * @fileoverview Pure builders and real `RunView` loaders for the Unified Testing Workbench
 * (`TestingDashboardComponent`).
 *
 * Strictly zero fake/placeholder rows: every dataset is derived from real MJ entities via
 * `RunView.FromMetadataProvider(provider)` or `IRemoteOperationProvider.RouteOperation(...)`.
 */

import { RunView, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import { EscapeSQLString, GroupByUUID, IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { ComparisonCohortFilter, MatrixColumnsFromRows, type MatrixColumn, type RubricVersionCard } from '@memberjunction/ng-rubrics';
import type {
  CalibrationQueueItem,
  CanaryControlRequestEvent,
  CanaryDenominatorPolicy,
  CanaryReportDTO,
  MatrixCellData,
  MatrixColumnData,
  MatrixRowData,
  ParetoWidgetCandidate,
  TestResultsMatrixData,
} from '@memberjunction/ng-testing';
import {
  ComputeLatencyQuantile,
  ComputePassAtK,
  ComputePassHatK,
  DEFAULT_CALIBRATION_PASS_THRESHOLD,
  DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD,
} from '@memberjunction/testing-engine-base';

/** Minimal row shape for an AI-managed canary Split Test record. */
export interface AICanaryOption {
  SplitTestID: string;
  Name: string;
  Slug: string;
  Status: string;
}

/** Calibration pair dataset with truthful provenance labels. */
export interface CalibrationDataset {
  Samples: CalibrationQueueItem[];
  Mode: 'oracle' | 'human-feedback' | 'none';
  DecisionLabel: string;
  ReferenceLabel: string;
}

/** Single-subject scope required to compare submitted rubric evaluations safely. */
export interface ComparisonSubjectScope {
  RubricID: string;
  RubricMajorVersion: number;
  SubjectEntityID: string;
  SubjectRecordID: string;
}

/** Selectable single-subject option derived from submitted rubric evaluation headers. */
export interface ComparisonSubjectOption extends ComparisonSubjectScope {
  Key: string;
  Label: string;
}

/** Loaded snapshot for the Testing Workbench intelligence widgets. */
export interface TestingWorkbenchSnapshot {
  ParetoCandidates: ParetoWidgetCandidate[];
  MatrixData: TestResultsMatrixData | null;
  CanaryOptions: AICanaryOption[];
  CalibrationSamples: CalibrationQueueItem[];
  CalibrationDecisionLabel: string;
  CalibrationReferenceLabel: string;
  CalibrationAvailable: boolean;
  ObservedModelCount: number | null;
  MaxExecutedTrials: number | null;
  ComparisonSubjectOptions: ComparisonSubjectOption[];
  ComparisonKeys: string[];
  ComparisonColumns: MatrixColumn[];
  RubricVersionCards: RubricVersionCard[];
  SuiteOptions: Array<{ ID: string; Name: string }>;
  LoadErrors: string[];
}

/** Minimal simple-projection rows returned by `RunView`. */
export interface SuiteRunRow {
  ID: string;
  SuiteID: string;
  Suite: string | null;
  Status: string;
  StartedAt: Date | string | null;
  TotalTests: number | null;
  PassedTests: number | null;
  TotalCostUSD: number | null;
  TotalDurationSeconds: number | null;
  GitCommit: string | null;
  AgentVersion: string | null;
  Tags: string | null;
  Configuration: string | null;
}

export interface TestRunMatrixRow {
  ID: string;
  TestID: string;
  Test: string | null;
  TestSuiteRunID: string | null;
  Status: string;
  Score: number | null;
  CostUSD: number | null;
  DurationSeconds: number | null;
  TargetType: string | null;
  TargetLogID: string | null;
  Configuration: string | null;
}

export interface FeedbackRow {
  ID: string;
  TestRunID: string;
  Rating: number | null;
  Comments: string | null;
  CorrectionSummary: string | null;
  IsCorrect: boolean | null;
}

interface SplitTestRow {
  ID: string;
  Name: string;
  Slug: string | null;
  Status: string;
  Configuration: string | null;
}

const DEFAULT_SUITE_RUN_MAX = 40; // Recent suite runs shown in Matrix and Pareto calculations
const DEFAULT_ID_CHUNK_SIZE = 40; // Chunk size for SQL IN(...) queries scoped to loaded IDs
const DEFAULT_MAX_CONCURRENT_CHUNKS = 4; // Batch size cap for RunViews chunked queries to avoid request storms
const DEFAULT_RUBRIC_VERSIONS_MAX = 50; // Recent rubric versions shown on the Version Board
const DEFAULT_EVAL_MAX = 100; // Recent submitted evaluation headers scanned for subject picker options
const DEFAULT_SPLIT_TEST_MAX = 50; // Candidate split tests scanned for aiExperiment config
const DEFAULT_PASS_KS: readonly number[] = [1, 3, 5]; // Standard pass@k / pass^k columns
const MS_PER_SECOND = 1000; // Unit conversion from DurationSeconds to milliseconds
const P50_QUANTILE = 0.5; // Median latency quantile
const P95_QUANTILE = 0.95; // Tail latency quantile
const MAX_FEEDBACK_RATING = 10; // Human feedback Rating scale denominator (1..10)

/** Extracts a human-readable AI configuration / model / version label from a suite run. */
export function ExtractSuiteRunConfigLabel(sr: SuiteRunRow): { Key: string; Label: string } {
  const tags = parseTagsArray(sr.Tags);
  const configTag = tags.find((t) => t.toLowerCase().startsWith('config:'));
  if (configTag) {
    const slug = configTag.slice('config:'.length).trim().toLowerCase();
    if (slug) {
      const pretty = slug.charAt(0).toUpperCase() + slug.slice(1);
      const ver = sr.AgentVersion?.trim() || sr.GitCommit?.trim()?.slice(0, 7) || '';
      return {
        Key: `config:${slug}${ver ? '@' + ver : ''}`,
        Label: ver ? `${pretty} (${ver})` : pretty,
      };
    }
  }
  const versionPart = sr.AgentVersion?.trim() || '';
  const commitPart = sr.GitCommit?.trim()?.slice(0, 7) || '';
  if (versionPart) {
    return { Key: `ver:${versionPart}`, Label: versionPart };
  }
  if (commitPart) {
    return { Key: `sha:${commitPart}`, Label: `Commit ${commitPart}` };
  }
  const dateStr = sr.StartedAt ? new Date(sr.StartedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : sr.ID.slice(0, 6);
  return { Key: `run:${sr.ID.toLowerCase()}`, Label: `Run · ${dateStr}` };
}

/** Formats clean human-readable column tags (Config/Version + short date) instead of raw timestamps. */
function buildMatrixColumnTags(sr: SuiteRunRow): string[] {
  const rawTags = parseTagsArray(sr.Tags);
  const configTag = rawTags.find((t) => t.toLowerCase().startsWith('config:'));
  const labels: string[] = [];
  if (configTag) {
    const slug = configTag.slice('config:'.length).trim();
    if (slug) labels.push(slug.charAt(0).toUpperCase() + slug.slice(1));
  }
  const ver = sr.AgentVersion?.trim() || sr.GitCommit?.trim()?.slice(0, 7) || '';
  if (ver && !labels.includes(ver)) {
    labels.push(ver);
  }
  for (const t of rawTags) {
    if (t.toLowerCase().startsWith('config:') || t.toLowerCase() === 'mj-bench') continue;
    if (!labels.includes(t) && labels.length < 2) labels.push(t);
  }
  return labels.length > 0 ? labels : rawTags;
}

function parseTagsArray(raw: string | null): string[] {
  if (!raw) {
    return [];
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      return [];
    }
  }
  return trimmed.split(',').map((t) => t.trim()).filter(Boolean);
}

function parseJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function suiteRunCandidateKey(sr: SuiteRunRow): string {
  const versionPart = sr.AgentVersion?.trim() || sr.GitCommit?.trim()?.slice(0, 7) || '';
  return versionPart ? `${sr.SuiteID}::${versionPart}` : sr.SuiteID;
}

function hasOracleDisagreementFlag(run: TestRunMatrixRow): boolean {
  const cfg = parseJsonRecord(run.Configuration);
  const od = cfg?.['oracleDisagreement'];
  return Boolean(od && typeof od === 'object' && (od as Record<string, unknown>)['hasDisagreement'] === true);
}

function computeIsCalibrationConflict(decisionScore: number, referenceScore: number): boolean {
  const dPass = decisionScore >= DEFAULT_CALIBRATION_PASS_THRESHOLD;
  const rPass = referenceScore >= DEFAULT_CALIBRATION_PASS_THRESHOLD;
  return dPass !== rPass || Math.abs(decisionScore - referenceScore) >= DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD;
}

/** Filters `MJ: Split Tests` rows to those configured with `Configuration.aiExperiment`. */
export function ParseAICanaryOptions(rows: readonly SplitTestRow[]): AICanaryOption[] {
  const options: AICanaryOption[] = [];
  for (const row of rows) {
    const cfg = parseJsonRecord(row.Configuration);
    if (cfg && cfg['aiExperiment'] && typeof cfg['aiExperiment'] === 'object') {
      options.push({
        SplitTestID: row.ID,
        Name: row.Name,
        Slug: row.Slug ?? row.ID.slice(0, 8),
        Status: row.Status,
      });
    }
  }
  return options;
}

/**
 * Builds a real `TestResultsMatrixData` structure from suite runs and their test runs.
 * - Aggregates ALL trials per `(suiteRunId, testId)` cell (latest trial wins for status/score;
 *   cost and duration are summed/averaged across trials; retries and disagreements are counted).
 * - Scopes `pass@k` / `pass^k` per `(SuiteID, candidateVersion)` so unrelated suites or agent
 *   versions are never pooled together.
 */
export function BuildTestResultsMatrixData(
  suiteRuns: readonly SuiteRunRow[],
  testRuns: readonly TestRunMatrixRow[],
): TestResultsMatrixData | null {
  if (suiteRuns.length === 0) {
    return null;
  }

  const suiteRunById = new Map<string, SuiteRunRow>();
  for (const sr of suiteRuns) {
    suiteRunById.set(sr.ID.toLowerCase(), sr);
  }

  const runsBySuiteRun = new Map<string, TestRunMatrixRow[]>();
  const testNames = new Map<string, string>();
  const scopedRunsByTest = new Map<string, Map<string, TestRunMatrixRow[]>>();
  const testLatestScope = new Map<string, string>();

  for (const run of testRuns) {
    if (!testNames.has(run.TestID)) {
      testNames.set(run.TestID, run.Test || run.TestID);
    }
    if (!run.TestSuiteRunID) {
      continue;
    }
    const srKey = run.TestSuiteRunID.toLowerCase();
    const list = runsBySuiteRun.get(srKey) ?? [];
    list.push(run);
    runsBySuiteRun.set(srKey, list);

    const sr = suiteRunById.get(srKey);
    if (!sr) {
      continue;
    }
    const scopeKey = suiteRunCandidateKey(sr);
    if (!testLatestScope.has(run.TestID)) {
      testLatestScope.set(run.TestID, scopeKey);
    }
    let byScope = scopedRunsByTest.get(run.TestID);
    if (!byScope) {
      byScope = new Map<string, TestRunMatrixRow[]>();
      scopedRunsByTest.set(run.TestID, byScope);
    }
    const scoped = byScope.get(scopeKey) ?? [];
    scoped.push(run);
    byScope.set(scopeKey, scoped);
  }

  const columns: MatrixColumnData[] = suiteRuns.map((sr) => {
    const cellMap = new Map<string, MatrixCellData>();
    const children = runsBySuiteRun.get(sr.ID.toLowerCase()) ?? [];
    const groupedByTest = new Map<string, TestRunMatrixRow[]>();
    for (const child of children) {
      const bucket = groupedByTest.get(child.TestID) ?? [];
      bucket.push(child);
      groupedByTest.set(child.TestID, bucket);
    }

    let passedTestsCount = 0;
    for (const [testId, trials] of groupedByTest.entries()) {
      // Queries are ordered StartedAt DESC so trials[0] is the most recent trial.
      const latest = trials[0];
      if (latest.Status === 'Passed') {
        passedTestsCount++;
      }
      const validScores = trials.map((t) => t.Score).filter((s): s is number => s != null && Number.isFinite(s));
      const validDurations = trials.map((t) => t.DurationSeconds).filter((d): d is number => d != null && Number.isFinite(d));
      const validCosts = trials.map((t) => t.CostUSD).filter((c): c is number => c != null && Number.isFinite(c));
      const anyDisagreement = trials.some((t) => hasOracleDisagreementFlag(t));
      cellMap.set(testId, {
        testRunId: latest.ID,
        testId: latest.TestID,
        testName: latest.Test || latest.TestID,
        status: latest.Status,
        score: validScores.length > 0 ? validScores.reduce((sum, v) => sum + v, 0) / validScores.length : null,
        duration: validDurations.length > 0 ? validDurations.reduce((sum, v) => sum + v, 0) / validDurations.length : null,
        cost: validCosts.length > 0 ? validCosts.reduce((sum, v) => sum + v, 0) : null,
        retryCount: trials.length > 1 ? trials.length - 1 : undefined,
        hasDisagreement: anyDisagreement || undefined,
        trialTotal: trials.length > 1 ? trials.length : undefined,
      });
    }

    const total = sr.TotalTests ?? groupedByTest.size;
    const passed = sr.PassedTests ?? passedTestsCount;
    return {
      suiteRunId: sr.ID,
      date: sr.StartedAt ? new Date(sr.StartedAt) : new Date(),
      tags: buildMatrixColumnTags(sr),
      status: sr.Status,
      passRate: total > 0 ? (passed / total) * 100 : 0,
      testResults: cellMap,
    };
  });

  const rows: MatrixRowData[] = Array.from(testNames.entries()).map(([testId, testName]) => {
    const scopeKey = testLatestScope.get(testId);
    const scopedRuns = scopeKey ? (scopedRunsByTest.get(testId)?.get(scopeKey) ?? []) : [];
    const n = scopedRuns.length;
    const c = scopedRuns.filter((r) => r.Status === 'Passed').length;
    const passAtK: Record<number, number> = {};
    const passHatK: Record<number, number> = {};
    for (const k of DEFAULT_PASS_KS) {
      if (k <= n) {
        const atK = ComputePassAtK(n, c, k);
        const hatK = ComputePassHatK(n, c, k);
        if (atK != null) passAtK[k] = atK;
        if (hatK != null) passHatK[k] = hatK;
      }
    }
    const latenciesMs = scopedRuns
      .map((r) => r.DurationSeconds != null ? r.DurationSeconds * MS_PER_SECOND : null)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const costs = scopedRuns
      .map((r) => r.CostUSD)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const disagreementCount = scopedRuns.filter((r) => hasOracleDisagreementFlag(r)).length;
    return {
      testId,
      testName,
      passAtK: Object.keys(passAtK).length > 0 ? passAtK : undefined,
      passHatK: Object.keys(passHatK).length > 0 ? passHatK : undefined,
      totalCostUSD: costs.length > 0 ? costs.reduce((sum, v) => sum + v, 0) : null,
      medianLatencyMs: ComputeLatencyQuantile(latenciesMs, P50_QUANTILE),
      p95LatencyMs: ComputeLatencyQuantile(latenciesMs, P95_QUANTILE),
      disagreementCount: disagreementCount > 0 ? disagreementCount : undefined,
    };
  });

  return { columns, rows };
}

/**
 * Builds real Pareto frontier candidates grouped by suite + agent version from suite runs.
 * When `testRuns` are supplied, populates `PassAtKByK` per candidate so switching `pass@k`
 * dynamically updates the plotted frontier.
 */
export function BuildParetoCandidates(
  suiteRuns: readonly SuiteRunRow[],
  testRuns: readonly TestRunMatrixRow[] = [],
  selectedSuiteId?: string | null,
): ParetoWidgetCandidate[] {
  if (suiteRuns.length === 0) {
    return [];
  }
  // Scope strictly to a single suite so we compare AI configurations / models / versions
  // on the same evaluation workload (never apples-to-oranges across different suites).
  let effectiveSuiteId = selectedSuiteId?.trim() || null;
  if (!effectiveSuiteId) {
    // Pick the suite with the richest set of distinct config/version runs (fallback: most runs)
    const runsBySuite = GroupByUUID(suiteRuns, (sr) => sr.SuiteID);
    let bestScore = -1;
    for (const groupRuns of runsBySuite.Values()) {
      const distinctConfigs = new Set(groupRuns.map((r) => ExtractSuiteRunConfigLabel(r).Key)).size;
      const rank = distinctConfigs * 100 + groupRuns.length;
      if (rank > bestScore) {
        bestScore = rank;
        effectiveSuiteId = groupRuns[0].SuiteID;
      }
    }
  }
  const targetSuiteId = effectiveSuiteId;
  const scopedSuiteRuns = targetSuiteId
    ? suiteRuns.filter((sr) => UUIDsEqual(sr.SuiteID, targetSuiteId))
    : suiteRuns;
  if (scopedSuiteRuns.length === 0) {
    return [];
  }

  const suiteRunKeyById = new Map<string, string>();
  const grouped = new Map<string, { label: string; runs: SuiteRunRow[] }>();
  for (const sr of scopedSuiteRuns) {
    const cfg = ExtractSuiteRunConfigLabel(sr);
    const key = `${sr.SuiteID.toLowerCase()}::${cfg.Key}`;
    const label = cfg.Label;
    suiteRunKeyById.set(sr.ID.toLowerCase(), key);
    const entry = grouped.get(key) ?? { label, runs: [] };
    entry.runs.push(sr);
    grouped.set(key, entry);
  }

  const runsByCandidateAndTest = new Map<string, Map<string, TestRunMatrixRow[]>>();
  for (const run of testRuns) {
    if (!run.TestSuiteRunID) {
      continue;
    }
    const candidateKey = suiteRunKeyById.get(run.TestSuiteRunID.toLowerCase());
    if (!candidateKey) {
      continue;
    }
    let byTest = runsByCandidateAndTest.get(candidateKey);
    if (!byTest) {
      byTest = new Map<string, TestRunMatrixRow[]>();
      runsByCandidateAndTest.set(candidateKey, byTest);
    }
    const list = byTest.get(run.TestID) ?? [];
    list.push(run);
    byTest.set(run.TestID, list);
  }

  const candidates: ParetoWidgetCandidate[] = [];
  for (const [id, entry] of grouped.entries()) {
    const totalTests = entry.runs.reduce((sum, r) => sum + (r.TotalTests ?? 0), 0);
    const passedTests = entry.runs.reduce((sum, r) => sum + (r.PassedTests ?? 0), 0);
    const totalCost = entry.runs.reduce((sum, r) => sum + (r.TotalCostUSD ?? 0), 0);
    const durationsMs = entry.runs
      .map((r) => r.TotalDurationSeconds != null ? r.TotalDurationSeconds * MS_PER_SECOND : null)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const avgCost = entry.runs.length > 0 ? totalCost / entry.runs.length : 0;
    const accuracy = totalTests > 0 ? passedTests / totalTests : 0;

    const passAtKByK: Record<number, number> = {};
    const byTest = runsByCandidateAndTest.get(id);
    if (byTest && byTest.size > 0) {
      for (const k of DEFAULT_PASS_KS) {
        const vals: number[] = [];
        for (const trials of byTest.values()) {
          if (k <= trials.length) {
            const passed = trials.filter((t) => t.Status === 'Passed').length;
            const p = ComputePassAtK(trials.length, passed, k);
            if (p != null) {
              vals.push(p);
            }
          }
        }
        if (vals.length > 0) {
          passAtKByK[k] = vals.reduce((sum, v) => sum + v, 0) / vals.length;
        }
      }
    }

    candidates.push({
      Id: id,
      Label: entry.label,
      Accuracy: accuracy,
      CostUSD: avgCost,
      LatencyMs: ComputeLatencyQuantile(durationsMs, P50_QUANTILE) ?? undefined,
      PassAtKByK: Object.keys(passAtKByK).length > 0 ? passAtKByK : undefined,
    });
  }
  return candidates;
}

/**
 * Builds truthful calibration pairs:
 * 1. Prefers true `DecisionJudge` vs `LLMJudge` pairs stored in `Configuration.oracleDisagreement`.
 * 2. Otherwise pairs automated `TestRun.Score` with human `Feedback.Rating / 10` and labels both
 *    sides truthfully (`'Automated Score'` vs `'Human Feedback'`).
 * 3. Marks `Status: 'Open'` ONLY when verdicts differ or `|delta| >= DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD`;
 *    agreeing pairs are `'Resolved'` so they never inflate open conflict counts.
 */
export function BuildCalibrationDataset(
  testRuns: readonly TestRunMatrixRow[],
  feedbacks: readonly FeedbackRow[],
): CalibrationDataset {
  const oracleSamples: CalibrationQueueItem[] = [];
  for (const run of testRuns) {
    const cfg = parseJsonRecord(run.Configuration);
    const od = cfg?.['oracleDisagreement'];
    if (!od || typeof od !== 'object') {
      continue;
    }
    const payload = od as Record<string, unknown>;
    const decisionScore = payload['decisionScore'];
    const llmJudgeScore = payload['llmJudgeScore'];
    if (
      typeof decisionScore !== 'number' || !Number.isFinite(decisionScore) ||
      typeof llmJudgeScore !== 'number' || !Number.isFinite(llmJudgeScore)
    ) {
      continue;
    }
    const hasDisagreement = typeof payload['hasDisagreement'] === 'boolean'
      ? payload['hasDisagreement']
      : computeIsCalibrationConflict(decisionScore, llmJudgeScore);
    oracleSamples.push({
      Id: `oracle::${run.ID}`,
      RunId: run.ID,
      CriterionKey: run.Test || run.TestID,
      DecisionScore: decisionScore,
      ReferenceScore: llmJudgeScore,
      Status: hasDisagreement ? 'Open' : 'Resolved',
    });
  }

  if (oracleSamples.length > 0) {
    return {
      Samples: oracleSamples,
      Mode: 'oracle',
      DecisionLabel: 'DecisionJudge',
      ReferenceLabel: 'LLMJudge',
    };
  }

  const byRunId = new Map<string, TestRunMatrixRow>();
  for (const run of testRuns) {
    byRunId.set(run.ID.toLowerCase(), run);
  }
  const humanSamples: CalibrationQueueItem[] = [];
  for (const fb of feedbacks) {
    if (fb.Rating == null || !Number.isFinite(fb.Rating)) {
      continue;
    }
    const run = byRunId.get(fb.TestRunID.toLowerCase());
    if (!run || run.Score == null || !Number.isFinite(run.Score)) {
      continue;
    }
    const referenceScore = Math.max(0, Math.min(1, fb.Rating / MAX_FEEDBACK_RATING));
    const isConflict = computeIsCalibrationConflict(run.Score, referenceScore);
    humanSamples.push({
      Id: fb.ID,
      RunId: run.ID,
      CriterionKey: run.Test || run.TestID,
      DecisionScore: run.Score,
      ReferenceScore: referenceScore,
      ReferenceRationale: fb.CorrectionSummary || fb.Comments || undefined,
      Status: isConflict ? 'Open' : 'Resolved',
    });
  }

  if (humanSamples.length > 0) {
    return {
      Samples: humanSamples,
      Mode: 'human-feedback',
      DecisionLabel: 'Automated Score',
      ReferenceLabel: 'Human Feedback',
    };
  }

  return {
    Samples: [],
    Mode: 'none',
    DecisionLabel: 'DecisionJudge',
    ReferenceLabel: 'LLMJudge',
  };
}

/** @deprecated Prefer {@link BuildCalibrationDataset} for truthful provenance labels. */
export function BuildCalibrationSamples(
  testRuns: readonly TestRunMatrixRow[],
  feedbacks: readonly FeedbackRow[],
): CalibrationQueueItem[] {
  return BuildCalibrationDataset(testRuns, feedbacks).Samples;
}

function buildVersionCards(
  versions: Record<string, unknown>[],
  criteria: Record<string, unknown>[],
  bands: Record<string, unknown>[],
): RubricVersionCard[] {
  const criteriaByVersion = GroupByUUID(criteria, (c) => String(c['RubricVersionID'] ?? ''));
  const bandsByVersion = GroupByUUID(bands, (b) => String(b['RubricVersionID'] ?? ''));
  return versions.map((row) => {
    const id = String(row['ID'] ?? '');
    const versionNodes = criteriaByVersion.Get(id) ?? [];
    const versionBands = bandsByVersion.Get(id) ?? [];
    const status = String(row['Status'] ?? '');
    const numbered = row['MajorVersion'] == null || row['MajorVersion'] === ''
      ? ''
      : `${row['MajorVersion']}.${row['MinorVersion'] ?? 0}.${row['PatchVersion'] ?? 0}`;
    return {
      id,
      status,
      label: status === 'Draft' ? 'Draft' : (numbered || status),
      bump: String(row['AppliedBump'] ?? row['ComputedBump'] ?? ''),
      threshold: row['PassThreshold'] == null || row['PassThreshold'] === '' ? '' : String(row['PassThreshold']),
      criteria: versionNodes.filter((c) => c['NodeType'] === 'Criterion' || c['NodeType'] == null).length,
      gates: versionNodes.filter((c) => c['IsGate'] === true || c['IsGate'] === 1).length,
      bands: versionBands.map((b) => String(b['Label'] ?? '')).filter(Boolean).join(', '),
      summary: row['ChangeSummary'] == null ? '' : String(row['ChangeSummary']),
    };
  });
}

function sqlIdList(ids: readonly string[]): string {
  return ids.filter(Boolean).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
}

function chunkIds(ids: readonly string[], size: number = DEFAULT_ID_CHUNK_SIZE): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

function computeObservedModelCount(suiteRuns: readonly SuiteRunRow[]): number | null {
  const modelIds = new Set<string>();
  for (const sr of suiteRuns) {
    const cfg = parseJsonRecord(sr.Configuration);
    const fingerprint = cfg?.['candidateFingerprint'];
    if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) {
      continue;
    }
    const rawIds = (fingerprint as Record<string, unknown>)['modelIds'];
    if (!Array.isArray(rawIds)) {
      continue;
    }
    for (const id of rawIds) {
      if (typeof id === 'string') {
        const trimmed = id.trim();
        if (trimmed) {
          modelIds.add(trimmed.toLowerCase());
        }
      }
    }
  }
  return modelIds.size > 0 ? modelIds.size : null;
}

/** Builds a cohort filter scoped to one rubric, major version, subject entity, and subject record. */
export function BuildSubjectComparisonFilter(scope: ComparisonSubjectScope): string {
  return `${ComparisonCohortFilter(scope.RubricID, scope.RubricMajorVersion, scope.SubjectEntityID)} AND SubjectRecordID='${EscapeSQLString(scope.SubjectRecordID)}'`;
}

/** Deduplicates submitted evaluation headers into deterministic single-subject picker options. */
export function BuildComparisonSubjectOptions(
  evaluations: readonly Record<string, unknown>[],
): ComparisonSubjectOption[] {
  const seen = new Set<string>();
  const options: ComparisonSubjectOption[] = [];
  for (const row of evaluations) {
    const rubricId = String(row['RubricID'] ?? '').trim();
    const majorRaw = row['RubricMajorVersion'];
    const major = majorRaw == null || majorRaw === '' ? Number.NaN : Number(majorRaw);
    const subjectEntityId = String(row['SubjectEntityID'] ?? '').trim();
    const subjectRecordId = String(row['SubjectRecordID'] ?? '').trim();
    if (!rubricId || !subjectEntityId || !subjectRecordId || !Number.isFinite(major)) {
      continue;
    }
    const key = `${rubricId.toLowerCase()}::${major}::${subjectEntityId.toLowerCase()}::${subjectRecordId.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const rubricLabel = String(row['Rubric'] ?? '').trim() || rubricId.slice(0, 8);
    const entityLabel = String(row['SubjectEntity'] ?? '').trim() || subjectEntityId.slice(0, 8);
    options.push({
      Key: key,
      Label: `${entityLabel} · ${subjectRecordId} (${rubricLabel} v${major})`,
      RubricID: rubricId,
      RubricMajorVersion: major,
      SubjectEntityID: subjectEntityId,
      SubjectRecordID: subjectRecordId,
    });
  }
  return options.sort((a, b) => a.Label.localeCompare(b.Label) || a.Key.localeCompare(b.Key));
}

function isValidComparisonScope(scope: ComparisonSubjectScope | null | undefined): scope is ComparisonSubjectScope {
  return Boolean(
    scope &&
    scope.RubricID.trim().length > 0 &&
    scope.SubjectEntityID.trim().length > 0 &&
    scope.SubjectRecordID.trim().length > 0 &&
    Number.isFinite(scope.RubricMajorVersion),
  );
}

/**
 * Loads submitted rubric evaluations and their scores scoped strictly to one
 * `(RubricID, RubricMajorVersion, SubjectEntityID, SubjectRecordID)` subject.
 */
export async function LoadSubjectComparisonMatrix(
  provider: IMetadataProvider,
  scope: ComparisonSubjectScope | null | undefined,
): Promise<{ Keys: string[]; Columns: MatrixColumn[]; ErrorMessage: string | null }> {
  if (!isValidComparisonScope(scope)) {
    return { Keys: [], Columns: [], ErrorMessage: null };
  }
  const rv = RunView.FromMetadataProvider(provider);
  const evalsRes = await rv.RunView<Record<string, unknown>>({
    EntityName: 'MJ: Rubric Evaluations',
    ExtraFilter: BuildSubjectComparisonFilter(scope),
    ResultType: 'simple',
    IgnoreMaxRows: true,
  }, provider.CurrentUser);
  if (!evalsRes.Success) {
    return {
      Keys: [],
      Columns: [],
      ErrorMessage: evalsRes.ErrorMessage || 'Failed to load rubric evaluations for selected subject.',
    };
  }
  const evaluations = evalsRes.Results ?? [];
  if (evaluations.length === 0) {
    return { Keys: [], Columns: [], ErrorMessage: null };
  }
  const evalIn = sqlIdList(evaluations.map((e) => String(e['ID'] ?? '')));
  if (!evalIn) {
    return { Keys: [], Columns: [], ErrorMessage: null };
  }
  const scoresRes = await rv.RunView<Record<string, unknown>>({
    EntityName: 'MJ: Rubric Evaluation Scores',
    ExtraFilter: `IsComputed=0 AND EvaluationID IN (${evalIn})`,
    ResultType: 'simple',
    IgnoreMaxRows: true,
  }, provider.CurrentUser);
  if (!scoresRes.Success) {
    return {
      Keys: [],
      Columns: [],
      ErrorMessage: scoresRes.ErrorMessage || 'Failed to load rubric evaluation scores for selected subject.',
    };
  }
  const columns = MatrixColumnsFromRows(evaluations, scoresRes.Results ?? []);
  const keys = [...new Set(columns.flatMap((col) => col.scores.map((s) => s.key)).filter(Boolean))];
  return { Keys: keys, Columns: columns, ErrorMessage: null };
}

async function runBatchedChunkedViews<T>(
  rv: RunView,
  provider: IMetadataProvider,
  chunks: readonly string[][],
  buildParams: (chunk: readonly string[]) => {
    EntityName: string;
    Fields: string[];
    ExtraFilter: string;
    OrderBy: string;
    ResultType: 'simple';
    IgnoreMaxRows: true;
  },
  fallbackError: string,
): Promise<{ rows: T[]; success: boolean; errors: string[] }> {
  const rows: T[] = [];
  const errors: string[] = [];
  let success = true;
  const batches = chunkIds(chunks.map((_, idx) => String(idx)), DEFAULT_MAX_CONCURRENT_CHUNKS);
  for (const batch of batches) {
    const batchParams = batch.map((idxStr) => buildParams(chunks[Number(idxStr)]));
    const responses = await rv.RunViews<T>(batchParams, provider.CurrentUser);
    for (const res of responses) {
      if (!res.Success) {
        success = false;
        errors.push(res.ErrorMessage || fallbackError);
      } else if (res.Results) {
        rows.push(...res.Results);
      }
    }
  }
  return { rows, success, errors };
}

function computeMaxExecutedTrials(testRuns: readonly TestRunMatrixRow[]): number | null {
  const counts = new Map<string, number>();
  let max = 0;
  for (const run of testRuns) {
    if (!run.TestSuiteRunID) {
      continue;
    }
    const key = `${run.TestSuiteRunID.toLowerCase()}::${run.TestID.toLowerCase()}`;
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    if (next > max) {
      max = next;
    }
  }
  return max > 0 ? max : null;
}

/** Loads real data for all wired Testing Workbench surfaces using `provider`. */
export async function LoadTestingWorkbenchSnapshot(
  provider: IMetadataProvider,
  options?: { SuiteId?: string | null },
): Promise<TestingWorkbenchSnapshot> {
  const rv = RunView.FromMetadataProvider(provider);
  const loadErrors: string[] = [];

  const [suitesRes, suiteRunsRes, splitTestsRes, rubricVersionsRes, evaluationsRes] = await Promise.all([
    rv.RunView<{ ID: string; Name: string }>({
      EntityName: 'MJ: Test Suites',
      Fields: ['ID', 'Name'],
      OrderBy: 'Name ASC',
      ResultType: 'simple',
      MaxRows: 200, // Suite selector list bound
    }, provider.CurrentUser),
    rv.RunView<SuiteRunRow>({
      EntityName: 'MJ: Test Suite Runs',
      ExtraFilter: options?.SuiteId ? `SuiteID='${EscapeSQLString(options.SuiteId)}'` : undefined,
      Fields: ['ID', 'SuiteID', 'Suite', 'Status', 'StartedAt', 'TotalTests', 'PassedTests', 'TotalCostUSD', 'TotalDurationSeconds', 'GitCommit', 'AgentVersion', 'Tags', 'Configuration'],
      OrderBy: 'StartedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SUITE_RUN_MAX,
    }, provider.CurrentUser),
    rv.RunView<SplitTestRow>({
      EntityName: 'MJ: Split Tests',
      Fields: ['ID', 'Name', 'Slug', 'Status', 'Configuration'],
      OrderBy: '__mj_UpdatedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SPLIT_TEST_MAX,
    }, provider.CurrentUser),
    rv.RunView<Record<string, unknown>>({
      EntityName: 'MJ: Rubric Versions',
      OrderBy: '__mj_UpdatedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_RUBRIC_VERSIONS_MAX,
    }, provider.CurrentUser),
    rv.RunView<Record<string, unknown>>({
      EntityName: 'MJ: Rubric Evaluations',
      Fields: ['ID', 'RubricID', 'Rubric', 'RubricMajorVersion', 'SubjectEntityID', 'SubjectEntity', 'SubjectRecordID'],
      ExtraFilter: `Status='Submitted'`,
      OrderBy: '__mj_UpdatedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_EVAL_MAX,
    }, provider.CurrentUser),
  ]);

  if (!suiteRunsRes.Success) loadErrors.push(suiteRunsRes.ErrorMessage || 'Failed to load test suite runs.');
  if (!splitTestsRes.Success) loadErrors.push(splitTestsRes.ErrorMessage || 'Failed to load AI canary split tests.');
  if (!rubricVersionsRes.Success) loadErrors.push(rubricVersionsRes.ErrorMessage || 'Failed to load rubric versions.');
  if (!evaluationsRes.Success) loadErrors.push(evaluationsRes.ErrorMessage || 'Failed to load rubric evaluations.');

  const suiteRuns = suiteRunsRes.Success ? (suiteRunsRes.Results ?? []) : [];
  const splitTests = splitTestsRes.Success ? (splitTestsRes.Results ?? []) : [];
  const versions = rubricVersionsRes.Success ? (rubricVersionsRes.Results ?? []) : [];
  const evaluations = evaluationsRes.Success ? (evaluationsRes.Results ?? []) : [];

  // Load test runs scoped strictly to the loaded TestSuiteRunIDs in bounded RunViews batches.
  let testRunsSuccess = true;
  let testRuns: TestRunMatrixRow[] = [];
  if (suiteRuns.length > 0) {
    const suiteRunChunks = chunkIds(suiteRuns.map((sr) => sr.ID));
    const batchedRuns = await runBatchedChunkedViews<TestRunMatrixRow>(
      rv,
      provider,
      suiteRunChunks,
      (chunk) => ({
        EntityName: 'MJ: Test Runs',
        Fields: ['ID', 'TestID', 'Test', 'TestSuiteRunID', 'Status', 'Score', 'CostUSD', 'DurationSeconds', 'TargetType', 'TargetLogID', 'Configuration'],
        ExtraFilter: `TestSuiteRunID IN (${sqlIdList(chunk)})`,
        OrderBy: 'StartedAt DESC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }),
      'Failed to load test runs.',
    );
    testRunsSuccess = batchedRuns.success;
    testRuns = batchedRuns.rows;
    loadErrors.push(...batchedRuns.errors);
  }

  // Load human feedbacks scoped to the loaded TestRunIDs in bounded RunViews batches.
  let feedbacksSuccess = true;
  let feedbacks: FeedbackRow[] = [];
  if (testRuns.length > 0) {
    const runIdChunks = chunkIds(testRuns.map((r) => r.ID));
    const batchedFeedbacks = await runBatchedChunkedViews<FeedbackRow>(
      rv,
      provider,
      runIdChunks,
      (chunk) => ({
        EntityName: 'MJ: Test Run Feedbacks',
        Fields: ['ID', 'TestRunID', 'Rating', 'Comments', 'CorrectionSummary', 'IsCorrect'],
        ExtraFilter: `TestRunID IN (${sqlIdList(chunk)})`,
        OrderBy: '__mj_CreatedAt DESC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }),
      'Failed to load test run feedback.',
    );
    feedbacksSuccess = batchedFeedbacks.success;
    feedbacks = batchedFeedbacks.rows;
    loadErrors.push(...batchedFeedbacks.errors);
  }

  let rubricVersionCards: RubricVersionCard[] = [];
  if (versions.length > 0) {
    const versionIn = sqlIdList(versions.map((v) => String(v['ID'] ?? '')));
    const [criteriaRes, bandsRes] = await Promise.all([
      rv.RunView<Record<string, unknown>>({
        EntityName: 'MJ: Rubric Criteria',
        ExtraFilter: `RubricVersionID IN (${versionIn})`,
        OrderBy: 'Sequence ASC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }, provider.CurrentUser),
      rv.RunView<Record<string, unknown>>({
        EntityName: 'MJ: Rubric Bands',
        ExtraFilter: `RubricVersionID IN (${versionIn})`,
        OrderBy: 'Sequence ASC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }, provider.CurrentUser),
    ]);
    rubricVersionCards = buildVersionCards(
      versions,
      criteriaRes.Success ? (criteriaRes.Results ?? []) : [],
      bandsRes.Success ? (bandsRes.Results ?? []) : [],
    );
  }

  const comparisonSubjectOptions = BuildComparisonSubjectOptions(evaluations);

  const calibration = BuildCalibrationDataset(testRuns, feedbacks);

  return {
    ParetoCandidates: BuildParetoCandidates(suiteRuns, testRuns, options?.SuiteId ?? null),
    MatrixData: BuildTestResultsMatrixData(suiteRuns, testRuns),
    CanaryOptions: ParseAICanaryOptions(splitTests),
    CalibrationSamples: calibration.Samples,
    CalibrationDecisionLabel: calibration.DecisionLabel,
    CalibrationReferenceLabel: calibration.ReferenceLabel,
    CalibrationAvailable: testRunsSuccess && feedbacksSuccess,
    ObservedModelCount: computeObservedModelCount(suiteRuns),
    MaxExecutedTrials: computeMaxExecutedTrials(testRuns),
    ComparisonSubjectOptions: comparisonSubjectOptions,
    ComparisonKeys: [],
    ComparisonColumns: [],
    RubricVersionCards: rubricVersionCards,
    SuiteOptions: suitesRes.Success ? (suitesRes.Results ?? []) : [],
    LoadErrors: loadErrors,
  };
}

/** Loads a live canary report via `Testing.GetCanaryReport` when supported by `provider`. */
export async function FetchCanaryReport(
  provider: IMetadataProvider,
  splitTestId: string,
  denominatorPolicy: CanaryDenominatorPolicy,
): Promise<{ Report: CanaryReportDTO | null; ErrorMessage: string | null }> {
  const remote = provider as Partial<IRemoteOperationProvider>;
  if (typeof remote.RouteOperation !== 'function') {
    return { Report: null, ErrorMessage: 'Current provider does not support remote operation Testing.GetCanaryReport.' };
  }
  const res = await remote.RouteOperation<{ SplitTestID: string; DenominatorPolicy: CanaryDenominatorPolicy }, CanaryReportDTO>(
    'Testing.GetCanaryReport',
    { SplitTestID: splitTestId, DenominatorPolicy: denominatorPolicy },
    { provider },
  );
  if (res.Success && res.Output) {
    return { Report: res.Output, ErrorMessage: null };
  }
  return { Report: null, ErrorMessage: res.ErrorMessage ?? 'Failed to load canary report.' };
}


/** Lightweight loader for AI canary split test options (avoids loading the entire workbench snapshot). */
export async function LoadCanaryOptions(
  provider: IMetadataProvider,
): Promise<{ Options: AICanaryOption[]; ErrorMessage: string | null }> {
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<SplitTestRow>({
    EntityName: 'MJ: Split Tests',
    Fields: ['ID', 'Name', 'Slug', 'Status', 'Configuration'],
    OrderBy: '__mj_UpdatedAt DESC',
    ResultType: 'simple',
    MaxRows: DEFAULT_SPLIT_TEST_MAX,
  }, provider.CurrentUser);
  if (!res.Success) {
    return { Options: [], ErrorMessage: res.ErrorMessage || 'Failed to load AI canary split tests.' };
  }
  return { Options: ParseAICanaryOptions(res.Results ?? []), ErrorMessage: null };
}

/**
 * Lightweight loader for Benchmark suite selector options.
 * Ranks suites by distinct executed config count so the UI defaults to the richest
 * multi-config comparison suite without hardcoding any suite name.
 */
export async function LoadBenchmarkSuiteOptions(
  provider: IMetadataProvider,
): Promise<{ Suites: Array<{ ID: string; Name: string }>; RecommendedSuiteId: string; ErrorMessage: string | null }> {
  const rv = RunView.FromMetadataProvider(provider);
  const [suitesRes, runsRes] = await Promise.all([
    rv.RunView<{ ID: string; Name: string }>({
      EntityName: 'MJ: Test Suites',
      Fields: ['ID', 'Name'],
      OrderBy: 'Name ASC',
      ResultType: 'simple',
      MaxRows: 200,
    }, provider.CurrentUser),
    rv.RunView<SuiteRunRow>({
      EntityName: 'MJ: Test Suite Runs',
      Fields: ['ID', 'SuiteID', 'Suite', 'Status', 'StartedAt', 'AgentVersion', 'Tags', 'Configuration'],
      OrderBy: 'StartedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SUITE_RUN_MAX,
    }, provider.CurrentUser),
  ]);
  const suites = suitesRes.Success ? (suitesRes.Results ?? []) : [];
  const runs = runsRes.Success ? (runsRes.Results ?? []) : [];
  const errors: string[] = [];
  if (!suitesRes.Success) errors.push(suitesRes.ErrorMessage || 'Failed to load test suites.');
  if (!runsRes.Success) errors.push(runsRes.ErrorMessage || 'Failed to load recent suite runs.');

  let recommendedSuiteId = suites[0]?.ID ?? '';
  if (runs.length > 0) {
    const suiteById = IndexByUUID(suites, (st) => st.ID);
    const runsBySuite = GroupByUUID(runs, (sr) => sr.SuiteID);
    let bestScore = -1;
    for (const groupRuns of runsBySuite.Values()) {
      const distinctConfigs = new Set(groupRuns.map((r) => ExtractSuiteRunConfigLabel(r).Key)).size;
      const score = distinctConfigs * 100 + groupRuns.length;
      if (score > bestScore) {
        bestScore = score;
        const suiteId = groupRuns[0].SuiteID;
        recommendedSuiteId = suiteById.Get(suiteId)?.ID ?? suiteId;
      }
    }
  }
  return {
    Suites: suites,
    RecommendedSuiteId: recommendedSuiteId,
    ErrorMessage: errors.length > 0 ? errors.join(' ') : null,
  };
}

/** Shared authoritative canary lifecycle controller (`Testing.ControlCanary`). */
export async function ExecuteCanaryControl(
  provider: IMetadataProvider,
  event: CanaryControlRequestEvent,
): Promise<{ Success: boolean; ErrorMessage: string | null }> {
  const remote = provider as Partial<IRemoteOperationProvider>;
  if (typeof remote.RouteOperation !== 'function') {
    return { Success: false, ErrorMessage: 'Current provider does not support remote operation Testing.ControlCanary.' };
  }
  try {
    const res = await remote.RouteOperation<CanaryControlRequestEvent, unknown>(
      'Testing.ControlCanary',
      { SplitTestID: event.SplitTestID, Action: event.Action },
      { provider },
    );
    if (res.Success) {
      return { Success: true, ErrorMessage: null };
    }
    return { Success: false, ErrorMessage: res.ErrorMessage ?? `Canary ${event.Action} failed.` };
  } catch (error) {
    return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
  }
}


/** Lightweight snapshot tailored strictly to the Overview surface (no Rubric Versions/Criteria/Evaluations/Suites). */
export interface OverviewWorkbenchData {
  CanaryOptions: AICanaryOption[];
  CalibrationSamples: CalibrationQueueItem[];
  CalibrationDecisionLabel: string;
  CalibrationReferenceLabel: string;
  CalibrationAvailable: boolean;
  ObservedModelCount: number | null;
  MaxExecutedTrials: number | null;
  ParetoCandidates: ParetoWidgetCandidate[];
  LoadErrors: string[];
}

export async function LoadOverviewWorkbenchData(
  provider: IMetadataProvider,
): Promise<OverviewWorkbenchData> {
  const rv = RunView.FromMetadataProvider(provider);
  const loadErrors: string[] = [];

  const [suiteRunsRes, splitTestsRes] = await Promise.all([
    rv.RunView<SuiteRunRow>({
      EntityName: 'MJ: Test Suite Runs',
      Fields: ['ID', 'SuiteID', 'Suite', 'Status', 'StartedAt', 'TotalTests', 'PassedTests', 'TotalCostUSD', 'TotalDurationSeconds', 'GitCommit', 'AgentVersion', 'Tags', 'Configuration'],
      OrderBy: 'StartedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SUITE_RUN_MAX,
    }, provider.CurrentUser),
    rv.RunView<SplitTestRow>({
      EntityName: 'MJ: Split Tests',
      Fields: ['ID', 'Name', 'Slug', 'Status', 'Configuration'],
      OrderBy: '__mj_UpdatedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SPLIT_TEST_MAX,
    }, provider.CurrentUser),
  ]);

  if (!suiteRunsRes.Success) loadErrors.push(suiteRunsRes.ErrorMessage || 'Failed to load test suite runs.');
  if (!splitTestsRes.Success) loadErrors.push(splitTestsRes.ErrorMessage || 'Failed to load AI canary split tests.');

  const suiteRuns = suiteRunsRes.Success ? (suiteRunsRes.Results ?? []) : [];
  const splitTests = splitTestsRes.Success ? (splitTestsRes.Results ?? []) : [];

  let testRunsSuccess = true;
  let testRuns: TestRunMatrixRow[] = [];
  if (suiteRuns.length > 0) {
    const batchedRuns = await runBatchedChunkedViews<TestRunMatrixRow>(
      rv,
      provider,
      chunkIds(suiteRuns.map((sr) => sr.ID)),
      (chunk) => ({
        EntityName: 'MJ: Test Runs',
        Fields: ['ID', 'TestID', 'Test', 'TestSuiteRunID', 'Status', 'Score', 'CostUSD', 'DurationSeconds', 'TargetType', 'TargetLogID', 'Configuration'],
        ExtraFilter: `TestSuiteRunID IN (${sqlIdList(chunk)})`,
        OrderBy: 'StartedAt DESC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }),
      'Failed to load test runs.',
    );
    testRunsSuccess = batchedRuns.success;
    testRuns = batchedRuns.rows;
    loadErrors.push(...batchedRuns.errors);
  }

  let feedbacksSuccess = true;
  let feedbacks: FeedbackRow[] = [];
  if (testRuns.length > 0) {
    const batchedFeedbacks = await runBatchedChunkedViews<FeedbackRow>(
      rv,
      provider,
      chunkIds(testRuns.map((r) => r.ID)),
      (chunk) => ({
        EntityName: 'MJ: Test Run Feedbacks',
        Fields: ['ID', 'TestRunID', 'Rating', 'Comments', 'CorrectionSummary', 'IsCorrect'],
        ExtraFilter: `TestRunID IN (${sqlIdList(chunk)})`,
        OrderBy: '__mj_CreatedAt DESC',
        ResultType: 'simple',
        IgnoreMaxRows: true,
      }),
      'Failed to load test run feedback.',
    );
    feedbacksSuccess = batchedFeedbacks.success;
    feedbacks = batchedFeedbacks.rows;
    loadErrors.push(...batchedFeedbacks.errors);
  }

  const calibration = BuildCalibrationDataset(testRuns, feedbacks);
  return {
    CanaryOptions: ParseAICanaryOptions(splitTests),
    CalibrationSamples: calibration.Samples,
    CalibrationDecisionLabel: calibration.DecisionLabel,
    CalibrationReferenceLabel: calibration.ReferenceLabel,
    CalibrationAvailable: testRunsSuccess && feedbacksSuccess,
    ObservedModelCount: computeObservedModelCount(suiteRuns),
    MaxExecutedTrials: computeMaxExecutedTrials(testRuns),
    ParetoCandidates: BuildParetoCandidates(suiteRuns, testRuns, null),
    LoadErrors: loadErrors,
  };
}
