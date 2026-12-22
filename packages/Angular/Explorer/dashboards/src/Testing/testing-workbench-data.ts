/**
 * @fileoverview Pure builders and real `RunView` loaders for the Unified Testing Workbench
 * (`TestingDashboardComponent`).
 *
 * Strictly zero fake/placeholder rows: every dataset is derived from real MJ entities via
 * `RunView.FromMetadataProvider(provider)` or `IRemoteOperationProvider.RouteOperation(...)`.
 */

import { RunView, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { MatrixColumnsFromRows, type MatrixColumn, type RubricVersionCard } from '@memberjunction/ng-rubrics';
import type {
  CalibrationQueueItem,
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
  type InspectableRunEntity,
} from '@memberjunction/testing-engine-base';

/** Minimal row shape for an AI-managed canary Split Test record. */
export interface AICanaryOption {
  SplitTestID: string;
  Name: string;
  Slug: string;
  Status: string;
}

/** Loaded snapshot for the Testing Workbench intelligence widgets. */
export interface TestingWorkbenchSnapshot {
  ParetoCandidates: ParetoWidgetCandidate[];
  MatrixData: TestResultsMatrixData | null;
  CanaryOptions: AICanaryOption[];
  CalibrationSamples: CalibrationQueueItem[];
  CalibrationAvailable: boolean;
  ComparisonKeys: string[];
  ComparisonColumns: MatrixColumn[];
  RubricVersionCards: RubricVersionCard[];
  SuiteOptions: Array<{ ID: string; Name: string }>;
  LoadErrors: string[];
}

/** Minimal simple-projection rows returned by `RunView`. */
interface SuiteRunRow {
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

interface TestRunMatrixRow {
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

interface FeedbackRow {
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
const DEFAULT_TEST_RUN_MAX = 400; // Corresponding test run slice fetched for matrix/calibration
const DEFAULT_FEEDBACK_MAX = 400; // Feedback slice paired with test runs for calibration
const DEFAULT_RUBRIC_VERSIONS_MAX = 50; // Recent rubric versions shown on the Version Board
const DEFAULT_EVAL_MAX = 100; // Recent submitted rubric evaluations for comparison matrix
const DEFAULT_SCORE_MAX = 1000; // Evaluation score rows joined onto loaded evaluations
const DEFAULT_SPLIT_TEST_MAX = 50; // Candidate split tests scanned for aiExperiment config
const DEFAULT_PASS_KS: readonly number[] = [1, 3, 5]; // Standard pass@k / pass^k columns
const MS_PER_SECOND = 1000; // Unit conversion from DurationSeconds to milliseconds
const P50_QUANTILE = 0.5; // Median latency quantile
const P95_QUANTILE = 0.95; // Tail latency quantile
const MAX_FEEDBACK_RATING = 10; // Human feedback Rating scale denominator (1..10)

/** Resolves an inspectable entity literal accepted by `mj-run-tape-viewer` and promotion dialog. */
export function ResolveInspectableRunEntity(targetType: string | null | undefined): InspectableRunEntity | null {
  if (!targetType) {
    return null;
  }
  const normalized = targetType.trim().toLowerCase();
  if (normalized === 'mj: ai agent runs' || normalized === 'ai agent run' || normalized === 'agent' || normalized === 'ai agent') {
    return 'MJ: AI Agent Runs';
  }
  if (normalized === 'mj: ai prompt runs' || normalized === 'ai prompt run' || normalized === 'prompt' || normalized === 'ai prompt') {
    return 'MJ: AI Prompt Runs';
  }
  return null;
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

/** Builds a real `TestResultsMatrixData` structure from suite runs and their test runs. */
export function BuildTestResultsMatrixData(
  suiteRuns: readonly SuiteRunRow[],
  testRuns: readonly TestRunMatrixRow[],
): TestResultsMatrixData | null {
  if (suiteRuns.length === 0) {
    return null;
  }

  const runsBySuiteRun = new Map<string, TestRunMatrixRow[]>();
  const testMeta = new Map<string, { name: string; runs: TestRunMatrixRow[] }>();

  for (const run of testRuns) {
    if (run.TestSuiteRunID) {
      const list = runsBySuiteRun.get(run.TestSuiteRunID) ?? [];
      list.push(run);
      runsBySuiteRun.set(run.TestSuiteRunID, list);
    }
    const existing = testMeta.get(run.TestID) ?? { name: run.Test || run.TestID, runs: [] };
    existing.runs.push(run);
    testMeta.set(run.TestID, existing);
  }

  const columns: MatrixColumnData[] = suiteRuns.map((sr) => {
    const cellMap = new Map<string, MatrixCellData>();
    const children = runsBySuiteRun.get(sr.ID) ?? [];
    for (const child of children) {
      cellMap.set(child.TestID, {
        testRunId: child.ID,
        testId: child.TestID,
        testName: child.Test || child.TestID,
        status: child.Status,
        score: child.Score,
        duration: child.DurationSeconds,
        cost: child.CostUSD,
      });
    }
    const total = sr.TotalTests ?? children.length;
    const passed = sr.PassedTests ?? children.filter((c) => c.Status === 'Passed').length;
    return {
      suiteRunId: sr.ID,
      date: sr.StartedAt ? new Date(sr.StartedAt) : new Date(),
      tags: parseTagsArray(sr.Tags),
      status: sr.Status,
      passRate: total > 0 ? (passed / total) * 100 : 0,
      testResults: cellMap,
    };
  });

  const rows: MatrixRowData[] = Array.from(testMeta.entries()).map(([testId, meta]) => {
    const n = meta.runs.length;
    const c = meta.runs.filter((r) => r.Status === 'Passed').length;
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
    const latenciesMs = meta.runs
      .map((r) => r.DurationSeconds != null ? r.DurationSeconds * MS_PER_SECOND : null)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const costs = meta.runs
      .map((r) => r.CostUSD)
      .filter((v): v is number => v != null && Number.isFinite(v));
    return {
      testId,
      testName: meta.name,
      passAtK: Object.keys(passAtK).length > 0 ? passAtK : undefined,
      passHatK: Object.keys(passHatK).length > 0 ? passHatK : undefined,
      totalCostUSD: costs.length > 0 ? costs.reduce((sum, v) => sum + v, 0) : null,
      medianLatencyMs: ComputeLatencyQuantile(latenciesMs, P50_QUANTILE),
      p95LatencyMs: ComputeLatencyQuantile(latenciesMs, P95_QUANTILE),
    };
  });

  return { columns, rows };
}

/** Builds real Pareto frontier candidates grouped by suite + agent version from suite runs. */
export function BuildParetoCandidates(suiteRuns: readonly SuiteRunRow[]): ParetoWidgetCandidate[] {
  if (suiteRuns.length === 0) {
    return [];
  }
  const grouped = new Map<string, { label: string; runs: SuiteRunRow[] }>();
  for (const sr of suiteRuns) {
    const versionPart = sr.AgentVersion?.trim() || sr.GitCommit?.trim()?.slice(0, 7) || '';
    const suiteLabel = sr.Suite?.trim() || sr.SuiteID.slice(0, 8);
    const key = versionPart ? `${sr.SuiteID}::${versionPart}` : sr.SuiteID;
    const label = versionPart ? `${suiteLabel} (${versionPart})` : suiteLabel;
    const entry = grouped.get(key) ?? { label, runs: [] };
    entry.runs.push(sr);
    grouped.set(key, entry);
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
    candidates.push({
      Id: id,
      Label: entry.label,
      Accuracy: accuracy,
      CostUSD: avgCost,
      LatencyMs: ComputeLatencyQuantile(durationsMs, P50_QUANTILE) ?? undefined,
    });
  }
  return candidates;
}

/** Pairs real test run automated scores with submitted human feedback ratings (0..1 scale). */
export function BuildCalibrationSamples(
  testRuns: readonly TestRunMatrixRow[],
  feedbacks: readonly FeedbackRow[],
): CalibrationQueueItem[] {
  const byRunId = new Map<string, TestRunMatrixRow>();
  for (const run of testRuns) {
    byRunId.set(run.ID.toLowerCase(), run);
  }
  const samples: CalibrationQueueItem[] = [];
  for (const fb of feedbacks) {
    if (fb.Rating == null || !Number.isFinite(fb.Rating)) {
      continue;
    }
    const run = byRunId.get(fb.TestRunID.toLowerCase());
    if (!run || run.Score == null || !Number.isFinite(run.Score)) {
      continue;
    }
    samples.push({
      Id: fb.ID,
      RunId: run.ID,
      CriterionKey: run.Test || run.TestID,
      DecisionScore: run.Score,
      ReferenceScore: Math.max(0, Math.min(1, fb.Rating / MAX_FEEDBACK_RATING)),
      ReferenceRationale: fb.CorrectionSummary || fb.Comments || undefined,
      Status: 'Open',
    });
  }
  return samples;
}

function buildVersionCards(
  versions: Record<string, unknown>[],
  criteria: Record<string, unknown>[],
  bands: Record<string, unknown>[],
): RubricVersionCard[] {
  return versions.map((row) => {
    const id = String(row['ID'] ?? '');
    const versionNodes = criteria.filter((c) => UUIDsEqual(String(c['RubricVersionID'] ?? ''), id));
    const versionBands = bands.filter((b) => UUIDsEqual(String(b['RubricVersionID'] ?? ''), id));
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

/** Loads real data for all wired Testing Workbench surfaces using `provider`. */
export async function LoadTestingWorkbenchSnapshot(provider: IMetadataProvider): Promise<TestingWorkbenchSnapshot> {
  const rv = RunView.FromMetadataProvider(provider);
  const loadErrors: string[] = [];

  const [suitesRes, suiteRunsRes, testRunsRes, feedbacksRes, splitTestsRes, rubricVersionsRes, evaluationsRes] = await Promise.all([
    rv.RunView<{ ID: string; Name: string }>({
      EntityName: 'MJ: Test Suites',
      Fields: ['ID', 'Name'],
      OrderBy: 'Name ASC',
      ResultType: 'simple',
      MaxRows: 200, // Suite selector list bound
    }, provider.CurrentUser),
    rv.RunView<SuiteRunRow>({
      EntityName: 'MJ: Test Suite Runs',
      Fields: ['ID', 'SuiteID', 'Suite', 'Status', 'StartedAt', 'TotalTests', 'PassedTests', 'TotalCostUSD', 'TotalDurationSeconds', 'GitCommit', 'AgentVersion', 'Tags', 'Configuration'],
      OrderBy: 'StartedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_SUITE_RUN_MAX,
    }, provider.CurrentUser),
    rv.RunView<TestRunMatrixRow>({
      EntityName: 'MJ: Test Runs',
      Fields: ['ID', 'TestID', 'Test', 'TestSuiteRunID', 'Status', 'Score', 'CostUSD', 'DurationSeconds', 'TargetType', 'TargetLogID', 'Configuration'],
      OrderBy: 'StartedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_TEST_RUN_MAX,
    }, provider.CurrentUser),
    rv.RunView<FeedbackRow>({
      EntityName: 'MJ: Test Run Feedbacks',
      Fields: ['ID', 'TestRunID', 'Rating', 'Comments', 'CorrectionSummary', 'IsCorrect'],
      ResultType: 'simple',
      MaxRows: DEFAULT_FEEDBACK_MAX,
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
      ExtraFilter: `Status='Submitted'`,
      OrderBy: '__mj_UpdatedAt DESC',
      ResultType: 'simple',
      MaxRows: DEFAULT_EVAL_MAX,
    }, provider.CurrentUser),
  ]);

  if (!suiteRunsRes.Success) loadErrors.push(suiteRunsRes.ErrorMessage || 'Failed to load test suite runs.');
  if (!testRunsRes.Success) loadErrors.push(testRunsRes.ErrorMessage || 'Failed to load test runs.');
  if (!feedbacksRes.Success) loadErrors.push(feedbacksRes.ErrorMessage || 'Failed to load test run feedback.');
  if (!splitTestsRes.Success) loadErrors.push(splitTestsRes.ErrorMessage || 'Failed to load AI canary split tests.');
  if (!rubricVersionsRes.Success) loadErrors.push(rubricVersionsRes.ErrorMessage || 'Failed to load rubric versions.');
  if (!evaluationsRes.Success) loadErrors.push(evaluationsRes.ErrorMessage || 'Failed to load rubric evaluations.');

  const suiteRuns = suiteRunsRes.Success ? (suiteRunsRes.Results ?? []) : [];
  const testRuns = testRunsRes.Success ? (testRunsRes.Results ?? []) : [];
  const feedbacks = feedbacksRes.Success ? (feedbacksRes.Results ?? []) : [];
  const splitTests = splitTestsRes.Success ? (splitTestsRes.Results ?? []) : [];
  const versions = rubricVersionsRes.Success ? (rubricVersionsRes.Results ?? []) : [];
  const evaluations = evaluationsRes.Success ? (evaluationsRes.Results ?? []) : [];

  let rubricVersionCards: RubricVersionCard[] = [];
  if (versions.length > 0) {
    const versionIn = sqlIdList(versions.map((v) => String(v['ID'] ?? '')));
    const [criteriaRes, bandsRes] = await Promise.all([
      rv.RunView<Record<string, unknown>>({
        EntityName: 'MJ: Rubric Criteria',
        ExtraFilter: `RubricVersionID IN (${versionIn})`,
        ResultType: 'simple',
        MaxRows: DEFAULT_SCORE_MAX,
      }, provider.CurrentUser),
      rv.RunView<Record<string, unknown>>({
        EntityName: 'MJ: Rubric Bands',
        ExtraFilter: `RubricVersionID IN (${versionIn})`,
        ResultType: 'simple',
        MaxRows: DEFAULT_SCORE_MAX,
      }, provider.CurrentUser),
    ]);
    rubricVersionCards = buildVersionCards(
      versions,
      criteriaRes.Success ? (criteriaRes.Results ?? []) : [],
      bandsRes.Success ? (bandsRes.Results ?? []) : [],
    );
  }

  let comparisonKeys: string[] = [];
  let comparisonColumns: MatrixColumn[] = [];
  if (evaluations.length > 0) {
    const evalIn = sqlIdList(evaluations.map((e) => String(e['ID'] ?? '')));
    const scoresRes = await rv.RunView<Record<string, unknown>>({
      EntityName: 'MJ: Rubric Evaluation Scores',
      ExtraFilter: `IsComputed=0 AND EvaluationID IN (${evalIn})`,
      ResultType: 'simple',
      MaxRows: DEFAULT_SCORE_MAX,
    }, provider.CurrentUser);
    if (scoresRes.Success) {
      comparisonColumns = MatrixColumnsFromRows(evaluations, scoresRes.Results ?? []);
      comparisonKeys = [...new Set(comparisonColumns.flatMap((col) => col.scores.map((s) => s.key)).filter(Boolean))];
    }
  }

  return {
    ParetoCandidates: BuildParetoCandidates(suiteRuns),
    MatrixData: BuildTestResultsMatrixData(suiteRuns, testRuns),
    CanaryOptions: ParseAICanaryOptions(splitTests),
    CalibrationSamples: BuildCalibrationSamples(testRuns, feedbacks),
    CalibrationAvailable: testRunsRes.Success && feedbacksRes.Success,
    ComparisonKeys: comparisonKeys,
    ComparisonColumns: comparisonColumns,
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
