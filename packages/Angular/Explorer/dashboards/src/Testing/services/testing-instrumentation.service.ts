import { Injectable } from '@angular/core';
import { Observable, BehaviorSubject, from, combineLatest } from 'rxjs';
import { map, switchMap, shareReplay, tap } from 'rxjs/operators';
import { RunView, Metadata, IMetadataProvider } from '@memberjunction/core';
import { MJTestRunFeedbackEntity } from '@memberjunction/core-entities';
import { GroupByUUID, UUIDMap } from '@memberjunction/global';
import { TestEngineBase } from '@memberjunction/testing-engine-base';

export interface TestingDashboardKPIs {
  TotalTestsActive: number;
  PassRateThisMonth: number;
  TotalCostThisMonth: number;
  AverageDuration: number;
  TestsPendingReview: number;
  TotalTestRuns: number;
  FailedTests: number;
  SkippedTests: number;
  PassRateTrend: number; // Percentage change from previous period
}

export interface TestRunSummary {
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  testId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  testName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  suiteName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  testType: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  status: 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Running' | 'Timeout';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  score: number | null; // 0-1.0000 or null while Running — case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  duration: number; // milliseconds — case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  cost: number; // USD — case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runDateTime: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  targetType: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  targetLogID: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Execution context (machine / CI / run-by) — present for runs persisted with this metadata.
  machineName?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  machineID?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runByUserName?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runByUserEmail?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runContextDetails?: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface SuiteHierarchyNode {
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  name: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  parentID: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  level: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  children: SuiteHierarchyNode[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  testCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  passRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalCost: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  averageScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  RunCount?: number;
  expanded?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface VersionMetrics {
  version: string; // GitCommit + AgentVersion combination — case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  gitCommit: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  agentVersion: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runDate: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalTests: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  passRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  averageScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalCost: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  averageDuration: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  newFailures: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  newPasses: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface TestTrendData {
  timestamp: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalRuns: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  passed: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  failed: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  skipped: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  errors: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  averageScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalCost: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  averageDuration: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface FeedbackPending {
  testRunID: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  testName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  automatedScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  automatedStatus: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  runDateTime: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  reason: 'no-feedback' | 'high-score-failed' | 'low-score-passed';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  failureHint?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface TestAnalytics {
  topFailingTests: Array<{ testName: string; failureCount: number; failureRate: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  mostExpensiveTests: Array<{ testName: string; totalCost: number; avgCost: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  slowestTests: Array<{ testName: string; avgDuration: number; maxDuration: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  costByType: Array<{ testType: string; totalCost: number; testCount: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  costBySuite: Array<{ suiteName: string; totalCost: number; testCount: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  passingRateByType: Array<{ testType: string; passRate: number; totalTests: number }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface FeedbackStats {
  TotalFeedback: number;
  ReviewedCount: number;
  AvgRating: number;
  AgreementRate: number;
  DisagreementRate: number;
  AccuracyRate: number;
}

/**
 * Extended test run summary with human feedback data included
 */
export interface TestRunWithFeedbackSummary extends TestRunSummary {
  // Human feedback
  humanRating: number | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  humanIsCorrect: boolean | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  humanComments: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  hasHumanFeedback: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  feedbackId: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Checks (from automated evaluation)
  passedChecks: number | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  failedChecks: number | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  totalChecks: number | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Aggregated evaluation metrics
 */
export interface EvaluationSummaryMetrics {
  totalRuns: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Execution
  execCompletedCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  execErrorCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  execSuccessRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Human
  humanReviewedCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  humanPendingCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  humanAvgRating: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  humanCorrectRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Auto
  autoEvaluatedCount: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  autoAvgScore: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  autoPassRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  // Agreement
  agreementRate: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

// Simple result types for optimized queries (only fields needed for display)
interface TestRunSimple {
  ID: string;
  TestID: string;
  Test: string;
  Status: string;
  Score: number;
  CostUSD: number;
  StartedAt: Date;
  CompletedAt: Date | null;
  TargetType: string;
  TargetLogID: string;
}

interface TestSuiteRunSimple {
  ID: string;
  TestSuiteID: string;
  TotalTests: number;
  PassedTests: number;
  TotalCostUSD: number;
  StartedAt: Date;
  GitCommit: string;
  AgentVersion: string;
}

interface TestRunFeedbackSimple {
  ID: string;
  TestRunID: string;
  Rating: number;
  IsCorrect: boolean;
  Comments: string;
  CreatedAt: Date;
}

/**
 * A filter intent published by the AI agent (via the Testing dashboard's client
 * tools) for the Runs surface to apply. Both fields are optional — only the
 * provided ones are applied. This decouples the agent-actionable Runs filters
 * from any specific component instance: the agent sets an intent on this shared
 * root service, and the (possibly not-yet-mounted) Runs component consumes it.
 */
export interface RunsFilterIntent {
  status?: 'all' | 'running' | 'passed' | 'failed' | 'error';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  searchText?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * A run-selection intent published by the AI agent (via the Testing dashboard's
 * `SelectTestRun` client tool) for the Runs surface to act on. The Runs component
 * owns the actual `SelectedRun` UI state (per the data-down/events-up Angular
 * convention), so the agent publishes the target run ID here and the (possibly
 * not-yet-mounted) Runs component consumes it when it mounts / when it changes.
 *
 * `open` distinguishes "open the detail panel for this run" (select) from
 * "open the run's record in the entity workspace" — both are read-only,
 * navigational affordances (no test execution side effects).
 */
export interface RunSelectionIntent {
  /** Target test-run ID to select (and optionally open). */
  runId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** When true, also open the run's record in the entity workspace. */
  open?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Monotonic nonce so re-selecting the SAME run id still replays the intent. */
  nonce: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

@Injectable({
  providedIn: 'root'
})
export class TestingInstrumentationService {
  private readonly _dateRange$ = new BehaviorSubject<{ start: Date; end: Date }>({
    start: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // Last 30 days
    end: new Date()
  });

  /**
   * Agent-driven filter intents for the Runs surface. Published by the Testing
   * dashboard's client tools; consumed by the Runs component. Starts as null
   * (no pending intent).
   */
  private readonly _runsFilterIntent$ = new BehaviorSubject<RunsFilterIntent | null>(null);

  /** Observable of agent-driven Runs filter intents. */
  readonly RunsFilterIntent$ = this._runsFilterIntent$.asObservable();

  /** @deprecated Use {@link RunsFilterIntent$}. */
  get runsFilterIntent$() {
    return this.RunsFilterIntent$;
  }

  /** Publish an agent-driven filter intent for the Runs surface to apply. */
  SetRunsFilterIntent(intent: RunsFilterIntent): void {
    this._runsFilterIntent$.next(intent);
  }

  /** @deprecated Use {@link SetRunsFilterIntent}. */
  setRunsFilterIntent(intent: RunsFilterIntent): void {
    return this.SetRunsFilterIntent(intent);
  }

  /**
   * Agent-driven run-SELECTION intents for the Runs surface. Published by the
   * Testing dashboard's `SelectTestRun` / open-run client tools; consumed by the
   * Runs component (which owns the actual {@link TestRunWithFeedbackSummary}
   * `SelectedRun` UI state). Starts as null (no pending intent). A monotonic
   * nonce on each intent lets the Runs component replay the SAME run id again
   * (re-select / re-open) even though the BehaviorSubject would otherwise
   * de-duplicate identical references.
   */
  private readonly _runSelectionIntent$ = new BehaviorSubject<RunSelectionIntent | null>(null);

  /** Observable of agent-driven run-selection intents. */
  readonly RunSelectionIntent$ = this._runSelectionIntent$.asObservable();

  /** @deprecated Use {@link RunSelectionIntent$}. */
  get runSelectionIntent$() {
    return this.RunSelectionIntent$;
  }

  /** Monotonic source for {@link RunSelectionIntent.nonce}. */
  private _runSelectionNonce = 0;

  /**
   * Publish an agent-driven run-selection intent for the Runs surface to act on.
   * Assigns the next monotonic nonce so re-selecting the same run id still
   * replays. Returns the published intent (with its assigned nonce).
   */
  SetRunSelectionIntent(runId: string, open: boolean = false): RunSelectionIntent {
    const intent: RunSelectionIntent = { runId, open, nonce: ++this._runSelectionNonce };
    this._runSelectionIntent$.next(intent);
    return intent;
  }

  /** @deprecated Use {@link SetRunSelectionIntent}. */
  setRunSelectionIntent(runId: string, open: boolean = false): RunSelectionIntent {
    return this.SetRunSelectionIntent(runId, open);
  }

  private readonly _suiteFilter$ = new BehaviorSubject<string | null>(null);
  private readonly _testTypeFilter$ = new BehaviorSubject<string | null>(null);
  private readonly _refreshTrigger$ = new BehaviorSubject<number>(0);
  private readonly _isLoading$ = new BehaviorSubject<boolean>(false);
  private _provider: IMetadataProvider | null = null;

  /** Set the metadata provider this service should use. Components should call this after injection. */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  private get metadata(): IMetadataProvider {
    return this.Provider;
  }

  // Expose observables
  readonly IsLoading$ = this._isLoading$.asObservable();

  /** @deprecated Use {@link IsLoading$}. */
  get isLoading$() {
    return this.IsLoading$;
  }
  readonly DateRange$ = this._dateRange$.asObservable();

  /** @deprecated Use {@link DateRange$}. */
  get dateRange$() {
    return this.DateRange$;
  }

  constructor() {}

  // Main data streams
  readonly Kpis$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadKPIs())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link Kpis$}. */
  get kpis$() {
    return this.Kpis$;
  }

  readonly TestRuns$ = combineLatest([
    this._refreshTrigger$,
    this._dateRange$,
    this._suiteFilter$,
    this._testTypeFilter$
  ]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadTestRuns())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link TestRuns$}. */
  get testRuns$() {
    return this.TestRuns$;
  }

  readonly SuiteHierarchy$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadSuiteHierarchy())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link SuiteHierarchy$}. */
  get suiteHierarchy$() {
    return this.SuiteHierarchy$;
  }

  readonly Trends$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadTrends())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link Trends$}. */
  get trends$() {
    return this.Trends$;
  }

  readonly Analytics$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadAnalytics())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link Analytics$}. */
  get analytics$() {
    return this.Analytics$;
  }

  readonly PendingFeedback$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadPendingFeedback())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link PendingFeedback$}. */
  get pendingFeedback$() {
    return this.PendingFeedback$;
  }

  readonly FeedbackStats$ = combineLatest([this._refreshTrigger$, this._dateRange$]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadFeedbackStats())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link FeedbackStats$}. */
  get feedbackStats$() {
    return this.FeedbackStats$;
  }

  /**
   * Test runs with feedback data joined - for evaluation display
   */
  readonly TestRunsWithFeedback$ = combineLatest([
    this._refreshTrigger$,
    this._dateRange$,
    this._suiteFilter$,
    this._testTypeFilter$
  ]).pipe(
    tap(() => this._isLoading$.next(true)),
    switchMap(() => from(this.loadTestRunsWithFeedback())),
    tap(() => this.checkLoadingComplete()),
    shareReplay(1)
  );

  /** @deprecated Use {@link TestRunsWithFeedback$}. */
  get testRunsWithFeedback$() {
    return this.TestRunsWithFeedback$;
  }

  /**
   * Aggregated evaluation metrics from test runs with feedback
   */
  readonly EvaluationMetrics$ = this.TestRunsWithFeedback$.pipe(
    map(runs => this.calculateEvaluationMetrics(runs)),
    shareReplay(1)
  );

  /** @deprecated Use {@link EvaluationMetrics$}. */
  get evaluationMetrics$() {
    return this.EvaluationMetrics$;
  }

  private checkLoadingComplete(): void {
    setTimeout(() => {
      this._isLoading$.next(false);
    }, 100);
  }

  SetDateRange(start: Date, end: Date): void {
    this._dateRange$.next({ start, end });
  }

  /** @deprecated Use {@link SetDateRange}. */
  setDateRange(start: Date, end: Date): void {
    return this.SetDateRange(start, end);
  }

  /**
   * Set the active date range from a named time range. Centralizes the
   * range-to-dates computation so both the Runs surface UI and the agent's
   * `FilterTestsByTimeRange` tool resolve identical windows.
   */
  SetDateRangeByName(range: 'today' | 'week' | 'month' | '90days'): void {
    const now = new Date();
    let start: Date;
    switch (range) {
      case 'today':
        start = new Date(now);
        start.setHours(0, 0, 0, 0);
        break;
      case 'week':
        start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case '90days':
        start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
      default:
        start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
    }
    this.SetDateRange(start, now);
  }

  /** @deprecated Use {@link SetDateRangeByName}. */
  setDateRangeByName(range: 'today' | 'week' | 'month' | '90days'): void {
    return this.SetDateRangeByName(range);
  }

  SetSuiteFilter(suiteId: string | null): void {
    this._suiteFilter$.next(suiteId);
  }

  /** @deprecated Use {@link SetSuiteFilter}. */
  setSuiteFilter(suiteId: string | null): void {
    return this.SetSuiteFilter(suiteId);
  }

  SetTestTypeFilter(typeId: string | null): void {
    this._testTypeFilter$.next(typeId);
  }

  /** @deprecated Use {@link SetTestTypeFilter}. */
  setTestTypeFilter(typeId: string | null): void {
    return this.SetTestTypeFilter(typeId);
  }

  Refresh(): void {
    this._refreshTrigger$.next(this._refreshTrigger$.value + 1);
  }

  /** @deprecated Use {@link Refresh}. */
  refresh(): void {
    return this.Refresh();
  }

  private async loadKPIs(): Promise<TestingDashboardKPIs> {
    const { start, end } = this._dateRange$.value;
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Get Tests from TestEngineBase cache instead of querying DB
    const engine = TestEngineBase.Instance;
    const activeTests = engine.Tests.filter(t => t.Status === 'Active');

    // Only load runs via RunView (not cached in engine) - use simple result type with only needed fields
    const [testRunsResult] = await rv.RunViews([
      {
        EntityName: 'MJ: Test Runs',
        ExtraFilter: `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`,
        Fields: ['ID', 'Status', 'Score', 'CostUSD', 'StartedAt', 'CompletedAt'],
        ResultType: 'simple',
        CacheLocal: true
      }
    ]);

    const testRuns = testRunsResult.Results as TestRunSimple[];

    // Calculate KPIs
    const totalTestsActive = activeTests.length;
    const totalTestRuns = testRuns.length;

    const passedRuns = testRuns.filter(r => r.Status === 'Passed');
    const failedRuns = testRuns.filter(r => r.Status === 'Failed');
    const skippedRuns = testRuns.filter(r => r.Status === 'Skipped');

    const passRateThisMonth = totalTestRuns > 0 ? (passedRuns.length / totalTestRuns) * 100 : 0;

    const totalCostThisMonth = testRuns.reduce((sum, r) => sum + (r.CostUSD || 0), 0);

    const completedRuns = testRuns.filter(r => r.CompletedAt != null && r.StartedAt != null);
    const averageDuration = completedRuns.length > 0
      ? completedRuns.reduce((sum, r) => {
          const startTime = r.StartedAt instanceof Date ? r.StartedAt.getTime() : new Date(r.StartedAt).getTime();
          const endTime = r.CompletedAt instanceof Date ? r.CompletedAt.getTime() : new Date(r.CompletedAt!).getTime();
          return sum + (endTime - startTime);
        }, 0) / completedRuns.length
      : 0;

    // Count tests pending review (no feedback)
    const testRunIDs = testRuns.map(r => r.ID);
    const testsPendingReview = await this.countTestsPendingReview(testRunIDs);

    // Calculate trend (compare to previous period)
    const periodDuration = end.getTime() - start.getTime();
    const previousStart = new Date(start.getTime() - periodDuration);
    const previousEnd = new Date(start.getTime());

    const previousRunsResult = await rv.RunView<TestRunSimple>({
      EntityName: 'MJ: Test Runs',
      ExtraFilter: `StartedAt >= '${previousStart.toISOString()}' AND StartedAt < '${previousEnd.toISOString()}'`,
      Fields: ['ID', 'Status'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const previousRuns = previousRunsResult.Results || [];
    const previousPassRate = previousRuns.length > 0
      ? (previousRuns.filter(r => r.Status === 'Passed').length / previousRuns.length) * 100
      : 0;

    const passRateTrend = previousPassRate > 0 ? passRateThisMonth - previousPassRate : 0;

    return {
      TotalTestsActive: totalTestsActive,
      PassRateThisMonth: passRateThisMonth,
      TotalCostThisMonth: totalCostThisMonth,
      AverageDuration: averageDuration,
      TestsPendingReview: testsPendingReview,
      TotalTestRuns: totalTestRuns,
      FailedTests: failedRuns.length,
      SkippedTests: skippedRuns.length,
      PassRateTrend: passRateTrend
    };
  }

  private async countTestsPendingReview(testRunIDs: string[]): Promise<number> {
    if (testRunIDs.length === 0) return 0;

    const rv = RunView.FromMetadataProvider(this.Provider);
    const idList = testRunIDs.join("','");

    const feedbackResult = await rv.RunView<{TestRunID: string}>({
      EntityName: 'MJ: Test Run Feedbacks',
      ExtraFilter: `TestRunID IN ('${idList}')`,
      Fields: ['TestRunID'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const feedbackTestRunIDs = new Set((feedbackResult.Results || []).map(f => f.TestRunID));

    return testRunIDs.filter(id => !feedbackTestRunIDs.has(id)).length;
  }

  private async loadTestRuns(): Promise<TestRunSummary[]> {
    const { start, end } = this._dateRange$.value;
    const suiteFilter = this._suiteFilter$.value;
    const typeFilter = this._testTypeFilter$.value;

    let filter = `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`;

    if (suiteFilter) {
      // Need to join through TestSuiteTest
      filter += ` AND TestID IN (SELECT TestID FROM [__mj].[vwTestSuiteTests] WHERE TestSuiteID = '${suiteFilter}')`;
    }

    if (typeFilter) {
      filter += ` AND TestID IN (SELECT ID FROM [__mj].[vwTests] WHERE TypeID = '${typeFilter}')`;
    }

    const rv = RunView.FromMetadataProvider(this.Provider);
    const result = await rv.RunView<TestRunSimple>({
      EntityName: 'MJ: Test Runs',
      ExtraFilter: filter,
      OrderBy: 'StartedAt DESC',
      MaxRows: 1000,
      Fields: ['ID', 'TestID', 'Test', 'Status', 'Score', 'CostUSD', 'StartedAt', 'CompletedAt', 'TargetType', 'TargetLogID'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const testRuns = result.Results || [];

    return testRuns.map(run => {
      const startedAt = run.StartedAt instanceof Date ? run.StartedAt : new Date(run.StartedAt);
      const completedAt = run.CompletedAt
        ? (run.CompletedAt instanceof Date ? run.CompletedAt : new Date(run.CompletedAt))
        : null;

      return {
        id: run.ID,
        testId: run.TestID || '',
        testName: run.Test || 'Unknown Test',
        suiteName: '', // Will be populated from join
        testType: run.Test || 'Unknown',
        status: run.Status as 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Running',
        score: run.Score ?? null,
        duration: completedAt && startedAt
          ? completedAt.getTime() - startedAt.getTime()
          : (startedAt ? Date.now() - startedAt.getTime() : 0),
        cost: run.CostUSD || 0,
        runDateTime: startedAt,
        targetType: run.TargetType || '',
        targetLogID: run.TargetLogID || ''
      };
    });
  }

  private async loadSuiteHierarchy(): Promise<SuiteHierarchyNode[]> {
    const { start, end } = this._dateRange$.value;
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Get Test Suites & TestSuiteTests membership from TestEngineBase cache
    const engine = TestEngineBase.Instance;
    await engine.Config(false);
    const suites = engine.TestSuites.filter(s => s.Status === 'Active');
    const suiteTests = engine.TestSuiteTests ?? [];
    const suiteTestsByTestId = GroupByUUID(suiteTests, st => st.TestID);
    const suiteTestsBySuiteId = GroupByUUID(suiteTests, st => st.SuiteID);

    // Load test runs in period (simple result type)
    type SimpleTestRun = {ID: string; TestID: string; Status: string; Score: number | null; CostUSD: number | null};
    const testRunsResult = await rv.RunView<SimpleTestRun>({
      EntityName: 'MJ: Test Runs',
      ExtraFilter: `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`,
      Fields: ['ID', 'TestID', 'Status', 'Score', 'CostUSD'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const testRuns = testRunsResult.Results || [];

    // Join each test run to its parent suite(s) via TestSuiteTests in O(n) using UUIDMap
    const runsBySuite = new UUIDMap<SimpleTestRun[]>();
    for (const run of testRuns) {
      if (run.Status === 'Running') {
        continue;
      }
      const memberships = suiteTestsByTestId.Get(run.TestID);
      if (!memberships || memberships.length === 0) {
        continue;
      }
      for (const st of memberships) {
        const list = runsBySuite.Get(st.SuiteID) ?? [];
        list.push(run);
        runsBySuite.Set(st.SuiteID, list);
      }
    }

    // Build hierarchy nodes with real member testCount, RunCount, and passRate
    const nodes: SuiteHierarchyNode[] = suites.map(suite => {
      const members = suiteTestsBySuiteId.Get(suite.ID) ?? [];
      const runs = runsBySuite.Get(suite.ID) ?? [];
      const scoredRuns = runs.filter((r): r is SimpleTestRun & { Score: number } => r.Score != null);
      return {
        id: suite.ID,
        name: suite.Name,
        parentID: suite.ParentID || null,
        level: 0,
        children: [],
        testCount: members.length,
        RunCount: runs.length,
        passRate: runs.length > 0
          ? (runs.filter(r => r.Status === 'Passed').length / runs.length) * 100
          : 0,
        totalCost: runs.reduce((sum, r) => sum + (r.CostUSD || 0), 0),
        averageScore: scoredRuns.length > 0
          ? scoredRuns.reduce((sum, r) => sum + r.Score, 0) / scoredRuns.length
          : 0,
        expanded: false
      };
    });

    // Build tree structure using case-insensitive UUIDMap
    const rootNodes: SuiteHierarchyNode[] = [];
    const nodeMap = new UUIDMap<SuiteHierarchyNode>();
    for (const node of nodes) {
      nodeMap.Set(node.id, node);
    }

    for (const node of nodes) {
      if (node.parentID) {
        const parent = nodeMap.Get(node.parentID);
        if (parent) {
          parent.children.push(node);
          node.level = parent.level + 1;
        } else {
          rootNodes.push(node);
        }
      } else {
        rootNodes.push(node);
      }
    }

    return rootNodes;
  }

  private async loadTrends(): Promise<TestTrendData[]> {
    const { start, end } = this._dateRange$.value;

    // Create time buckets
    const buckets = this.createTimeBuckets(start, end);
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Load all test runs for the period - use simple result type with only needed fields
    type TrendRun = {Status: string; Score: number; CostUSD: number; StartedAt: string | Date; CompletedAt: string | Date | null};
    const result = await rv.RunView<TrendRun>({
      EntityName: 'MJ: Test Runs',
      ExtraFilter: `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`,
      OrderBy: 'StartedAt',
      Fields: ['Status', 'Score', 'CostUSD', 'StartedAt', 'CompletedAt'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const allRuns = result.Results || [];

    // Aggregate into buckets
    const trends: TestTrendData[] = buckets.map(bucketStart => {
      const bucketEnd = new Date(bucketStart.getTime() + this.getBucketSize(start, end));

      const bucketRuns = allRuns.filter(r => {
        if (!r.StartedAt) return false;
        const runTime = r.StartedAt instanceof Date ? r.StartedAt : new Date(r.StartedAt);
        return runTime >= bucketStart && runTime < bucketEnd;
      });

      const passed = bucketRuns.filter(r => r.Status === 'Passed').length;
      const failed = bucketRuns.filter(r => r.Status === 'Failed').length;
      const skipped = bucketRuns.filter(r => r.Status === 'Skipped').length;
      const errors = bucketRuns.filter(r => r.Status === 'Error').length;

      const averageScore = bucketRuns.length > 0
        ? bucketRuns.reduce((sum, r) => sum + (r.Score || 0), 0) / bucketRuns.length
        : 0;

      const totalCost = bucketRuns.reduce((sum, r) => sum + (r.CostUSD || 0), 0);

      const completedRuns = bucketRuns.filter(r => r.CompletedAt != null && r.StartedAt != null);
      const averageDuration = completedRuns.length > 0
        ? completedRuns.reduce((sum, r) => {
            const startTime = r.StartedAt instanceof Date ? r.StartedAt.getTime() : new Date(r.StartedAt).getTime();
            const endTime = r.CompletedAt instanceof Date ? r.CompletedAt.getTime() : new Date(r.CompletedAt!).getTime();
            return sum + (endTime - startTime);
          }, 0) / completedRuns.length
        : 0;

      return {
        timestamp: bucketStart,
        totalRuns: bucketRuns.length,
        passed,
        failed,
        skipped,
        errors,
        averageScore,
        totalCost,
        averageDuration
      };
    });

    return trends;
  }

  private async loadAnalytics(): Promise<TestAnalytics> {
    const { start, end } = this._dateRange$.value;
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Use simple result type with only needed fields
    type AnalyticsRun = {Test: string; Status: string; Score: number; CostUSD: number; StartedAt: string | Date; CompletedAt: string | Date | null};
    const result = await rv.RunView<AnalyticsRun>({
      EntityName: 'MJ: Test Runs',
      ExtraFilter: `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`,
      Fields: ['Test', 'Status', 'Score', 'CostUSD', 'StartedAt', 'CompletedAt'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const testRuns = result.Results || [];

    // Group by test name
    const testMetrics = new Map<string, { runs: AnalyticsRun[], failures: number }>();

    testRuns.forEach(run => {
      const testName = run.Test || 'Unknown';
      if (!testMetrics.has(testName)) {
        testMetrics.set(testName, { runs: [], failures: 0 });
      }
      const metrics = testMetrics.get(testName)!;
      metrics.runs.push(run);
      if (run.Status === 'Failed' || run.Status === 'Error') {
        metrics.failures++;
      }
    });

    // Top failing tests
    const topFailingTests = Array.from(testMetrics.entries())
      .map(([testName, metrics]) => ({
        testName,
        failureCount: metrics.failures,
        failureRate: metrics.runs.length > 0 ? (metrics.failures / metrics.runs.length) * 100 : 0
      }))
      .sort((a, b) => b.failureCount - a.failureCount)
      .slice(0, 10);

    // Most expensive tests
    const mostExpensiveTests = Array.from(testMetrics.entries())
      .map(([testName, metrics]) => {
        const totalCost = metrics.runs.reduce((sum, r) => sum + (r.CostUSD || 0), 0);
        const avgCost = metrics.runs.length > 0 ? totalCost / metrics.runs.length : 0;
        return { testName, totalCost, avgCost };
      })
      .sort((a, b) => b.totalCost - a.totalCost)
      .slice(0, 10);

    // Slowest tests
    const slowestTests = Array.from(testMetrics.entries())
      .map(([testName, metrics]) => {
        const durations = metrics.runs
          .filter(r => r.CompletedAt != null && r.StartedAt != null)
          .map(r => {
            const startTime = r.StartedAt instanceof Date ? r.StartedAt.getTime() : new Date(r.StartedAt).getTime();
            const endTime = r.CompletedAt instanceof Date ? r.CompletedAt.getTime() : new Date(r.CompletedAt!).getTime();
            return endTime - startTime;
          });

        const avgDuration = durations.length > 0
          ? durations.reduce((sum, d) => sum + d, 0) / durations.length
          : 0;
        const maxDuration = durations.length > 0 ? Math.max(...durations) : 0;

        return { testName, avgDuration, maxDuration };
      })
      .sort((a, b) => b.avgDuration - a.avgDuration)
      .slice(0, 10);

    // Cost by type (simplified - would need actual type data)
    const typeMetrics = new Map<string, { cost: number, count: number }>();
    testRuns.forEach(run => {
      const type = run.Test || 'Unknown';
      if (!typeMetrics.has(type)) {
        typeMetrics.set(type, { cost: 0, count: 0 });
      }
      const metrics = typeMetrics.get(type)!;
      metrics.cost += run.CostUSD || 0;
      metrics.count++;
    });

    const costByType = Array.from(typeMetrics.entries())
      .map(([testType, metrics]) => ({
        testType,
        totalCost: metrics.cost,
        testCount: metrics.count
      }))
      .sort((a, b) => b.totalCost - a.totalCost);

    // Passing rate by type
    const typePassingMetrics = new Map<string, { total: number, passed: number }>();
    testRuns.forEach(run => {
      const type = run.Test || 'Unknown';
      if (!typePassingMetrics.has(type)) {
        typePassingMetrics.set(type, { total: 0, passed: 0 });
      }
      const metrics = typePassingMetrics.get(type)!;
      metrics.total++;
      if (run.Status === 'Passed') {
        metrics.passed++;
      }
    });

    const passingRateByType = Array.from(typePassingMetrics.entries())
      .map(([testType, metrics]) => ({
        testType,
        passRate: metrics.total > 0 ? (metrics.passed / metrics.total) * 100 : 0,
        totalTests: metrics.total
      }))
      .sort((a, b) => a.passRate - b.passRate);

    return {
      topFailingTests,
      mostExpensiveTests,
      slowestTests,
      costByType,
      costBySuite: [], // Would need suite data
      passingRateByType
    };
  }

  private extractFailureHint(resultDetails: string | null | undefined): string {
    if (!resultDetails) return 'check failed';
    try {
      const parsed = JSON.parse(resultDetails) as unknown;
      if (!Array.isArray(parsed)) return 'check failed';
      const failed = parsed.filter(
        (entry): entry is { oracleType?: unknown; isGate?: unknown; message?: unknown } =>
          typeof entry === 'object' && entry !== null && (entry as { passed?: unknown }).passed === false
      );
      if (failed.length === 0) return 'check failed';
      const hasGate = failed.some(
        (entry) =>
          entry.isGate === true ||
          /gate/i.test(String(entry.oracleType ?? '')) ||
          /gate/i.test(String(entry.message ?? ''))
      );
      if (hasGate) return 'gate failed';
      const oracleType = String(failed[0].oracleType ?? '').trim();
      if (oracleType) return `${oracleType} failed`;
      return 'check failed';
    } catch {
      return 'check failed';
    }
  }

  private async loadPendingFeedback(): Promise<FeedbackPending[]> {
    const { start, end } = this._dateRange$.value;
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Use simple result types with only needed fields
    type FeedbackTestRun = {ID: string; Test: string; Score: number; Status: string; StartedAt: string | Date; ResultDetails?: string | null};
    type FeedbackItem = {TestRunID: string};

    const [testRunsResult, feedbackResult] = await rv.RunViews([
      {
        EntityName: 'MJ: Test Runs',
        ExtraFilter: `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`,
        Fields: ['ID', 'Test', 'Score', 'Status', 'StartedAt', 'ResultDetails'],
        ResultType: 'simple',
        CacheLocal: true
      },
      {
        EntityName: 'MJ: Test Run Feedbacks',
        ExtraFilter: `__mj_CreatedAt >= '${start.toISOString()}'`,
        Fields: ['TestRunID'],
        ResultType: 'simple',
        CacheLocal: true
      }
    ]);

    const testRuns = testRunsResult.Results as FeedbackTestRun[];
    const feedbacks = feedbackResult.Results as FeedbackItem[];

    const feedbackTestRunIDs = new Set(feedbacks.map(f => f.TestRunID));

    const pending: FeedbackPending[] = [];

    testRuns.forEach(run => {
      const hasFeedback = feedbackTestRunIDs.has(run.ID);
      const runDateTime = run.StartedAt instanceof Date ? run.StartedAt : new Date(run.StartedAt);
      const isHighScoreFailed = run.Status === 'Failed' && run.Score != null && run.Score >= 0.8;
      const failureHint = isHighScoreFailed ? this.extractFailureHint(run.ResultDetails) : undefined;

      if (!hasFeedback) {
        pending.push({
          testRunID: run.ID,
          testName: run.Test || 'Unknown',
          automatedScore: run.Score || 0,
          automatedStatus: run.Status,
          runDateTime,
          reason: 'no-feedback',
          ...(failureHint ? { failureHint } : {})
        });
      } else {
        // Check for discrepancies
        if (isHighScoreFailed) {
          pending.push({
            testRunID: run.ID,
            testName: run.Test || 'Unknown',
            automatedScore: run.Score,
            automatedStatus: run.Status,
            runDateTime,
            reason: 'high-score-failed',
            failureHint
          });
        } else if (run.Status === 'Passed' && run.Score != null && run.Score < 0.5) {
          pending.push({
            testRunID: run.ID,
            testName: run.Test || 'Unknown',
            automatedScore: run.Score,
            automatedStatus: run.Status,
            runDateTime,
            reason: 'low-score-passed'
          });
        }
      }
    });

    return pending.sort((a, b) => b.runDateTime.getTime() - a.runDateTime.getTime());
  }

  private async loadFeedbackStats(): Promise<FeedbackStats> {
    const { start, end } = this._dateRange$.value;
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Load all feedback for the period - use simple result type with only needed fields
    type FeedbackStatItem = {Rating: number; IsCorrect: boolean};
    const feedbackResult = await rv.RunView<FeedbackStatItem>({
      EntityName: 'MJ: Test Run Feedbacks',
      ExtraFilter: `__mj_CreatedAt >= '${start.toISOString()}' AND __mj_CreatedAt <= '${end.toISOString()}'`,
      Fields: ['Rating', 'IsCorrect'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const feedbacks = feedbackResult.Results || [];
    const totalFeedback = feedbacks.length;

    if (totalFeedback === 0) {
      return {
        TotalFeedback: 0,
        ReviewedCount: 0,
        AvgRating: 0,
        AgreementRate: 0,
        DisagreementRate: 0,
        AccuracyRate: 0
      };
    }

    // Calculate average rating
    const avgRating = feedbacks.reduce((sum, f) => sum + (f.Rating || 0), 0) / totalFeedback;

    // Calculate agreement/disagreement rates based on IsCorrect field
    const correctCount = feedbacks.filter(f => f.IsCorrect === true).length;
    const incorrectCount = feedbacks.filter(f => f.IsCorrect === false).length;

    const agreementRate = (correctCount / totalFeedback) * 100;
    const disagreementRate = (incorrectCount / totalFeedback) * 100;

    // Accuracy rate is the same as agreement rate (% of times human agreed with automated result)
    const accuracyRate = agreementRate;

    return {
      TotalFeedback: totalFeedback,
      ReviewedCount: totalFeedback, // All feedbacks in this query are reviewed
      AvgRating: avgRating,
      AgreementRate: agreementRate,
      DisagreementRate: disagreementRate,
      AccuracyRate: accuracyRate
    };
  }

  async SubmitFeedback(testRunID: string, rating: number, isCorrect: boolean, comments: string): Promise<boolean> {
    try {
      const feedback = await this.metadata.GetEntityObject<MJTestRunFeedbackEntity>('MJ: Test Run Feedbacks');
      feedback.TestRunID = testRunID;
      feedback.ReviewerUserID = this.metadata.CurrentUser.ID;
      feedback.Rating = rating;
      feedback.IsCorrect = isCorrect;
      feedback.Comments = comments;

      const result = await feedback.Save();
      if (result) {
        this.Refresh(); // Refresh data after submission
        return true;
      }
      console.error('Error submitting feedback:', feedback.LatestResult?.CompleteMessage);
      return false;
    } catch (error) {
      console.error('Error submitting feedback:', error);
      return false;
    }
  }

  /** @deprecated Use {@link SubmitFeedback}. */
  async submitFeedback(testRunID: string, rating: number, isCorrect: boolean, comments: string): Promise<boolean> {
    return this.SubmitFeedback(testRunID, rating, isCorrect, comments);
  }

  async GetVersionMetrics(): Promise<VersionMetrics[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Use simple result type with only needed fields
    type VersionRun = {TotalTests: number; PassedTests: number; TotalCostUSD: number; StartedAt: string | Date; GitCommit: string; AgentVersion: string};
    const result = await rv.RunView<VersionRun>({
      EntityName: 'MJ: Test Suite Runs',
      ExtraFilter: '',
      OrderBy: 'StartedAt DESC',
      MaxRows: 100,
      Fields: ['TotalTests', 'PassedTests', 'TotalCostUSD', 'StartedAt', 'GitCommit', 'AgentVersion'],
      ResultType: 'simple',
      CacheLocal: true
    });

    const suiteRuns = result.Results || [];

    // Group by version combination
    const versionMap = new Map<string, VersionRun[]>();

    suiteRuns.forEach(run => {
      const key = `${run.GitCommit || 'unknown'}_${run.AgentVersion || 'unknown'}`;
      if (!versionMap.has(key)) {
        versionMap.set(key, []);
      }
      versionMap.get(key)!.push(run);
    });

    const metrics: VersionMetrics[] = Array.from(versionMap.entries()).map(([key, runs]) => {
      const [gitCommit, agentVersion] = key.split('_');
      const latest = runs[0];

      const totalTests = runs.reduce((sum, r) => sum + (r.TotalTests || 0), 0);
      const totalPassed = runs.reduce((sum, r) => sum + (r.PassedTests || 0), 0);
      const totalCost = runs.reduce((sum, r) => sum + (r.TotalCostUSD || 0), 0);

      const runDate = latest.StartedAt instanceof Date ? latest.StartedAt : new Date(latest.StartedAt);

      return {
        version: `${gitCommit.substring(0, 7)} / ${agentVersion}`,
        gitCommit,
        agentVersion,
        runDate,
        totalTests,
        passRate: totalTests > 0 ? (totalPassed / totalTests) * 100 : 0,
        averageScore: 0, // Would need to calculate from test runs
        totalCost,
        averageDuration: 0, // Would need to calculate from test runs
        newFailures: 0, // Would need comparison
        newPasses: 0 // Would need comparison
      };
    });

    return metrics.sort((a, b) => b.runDate.getTime() - a.runDate.getTime());
  }

  /** @deprecated Use {@link GetVersionMetrics}. */
  async getVersionMetrics(): Promise<VersionMetrics[]> {
    return this.GetVersionMetrics();
  }

  private createTimeBuckets(start: Date, end: Date): Date[] {
    const buckets: Date[] = [];
    const bucketSize = this.getBucketSize(start, end);
    const current = new Date(start);

    while (current < end) {
      buckets.push(new Date(current));
      current.setTime(current.getTime() + bucketSize);
    }

    return buckets;
  }

  private getBucketSize(start: Date, end: Date): number {
    const duration = end.getTime() - start.getTime();
    const days = duration / (1000 * 60 * 60 * 24);

    if (days <= 1) {
      return 60 * 60 * 1000; // 1 hour
    } else if (days <= 7) {
      return 4 * 60 * 60 * 1000; // 4 hours
    } else if (days <= 30) {
      return 24 * 60 * 60 * 1000; // 1 day
    } else {
      return 7 * 24 * 60 * 60 * 1000; // 1 week
    }
  }

  /**
   * Load test runs with feedback data joined for evaluation display
   */
  private async loadTestRunsWithFeedback(): Promise<TestRunWithFeedbackSummary[]> {
    const { start, end } = this._dateRange$.value;
    const suiteFilter = this._suiteFilter$.value;
    const typeFilter = this._testTypeFilter$.value;

    let filter = `StartedAt >= '${start.toISOString()}' AND StartedAt <= '${end.toISOString()}'`;

    if (suiteFilter) {
      filter += ` AND TestID IN (SELECT TestID FROM [__mj].[vwTestSuiteTests] WHERE TestSuiteID = '${suiteFilter}')`;
    }

    if (typeFilter) {
      filter += ` AND TestID IN (SELECT ID FROM [__mj].[vwTests] WHERE TypeID = '${typeFilter}')`;
    }

    const rv = RunView.FromMetadataProvider(this.Provider);

    // Load test runs with additional fields for evaluation
    type MJTestRunExtended = {
      ID: string;
      TestID: string;
      Test: string;
      Status: string;
      Score: number;
      CostUSD: number;
      StartedAt: Date;
      CompletedAt: Date | null;
      TargetType: string;
      TargetLogID: string;
      PassedChecks: number | null;
      FailedChecks: number | null;
      TotalChecks: number | null;
      MachineName: string | null;
      MachineID: string | null;
      RunByUserName: string | null;
      RunByUserEmail: string | null;
      RunContextDetails: string | null;
    };

    const [testRunsResult, feedbackResult] = await rv.RunViews([
      {
        EntityName: 'MJ: Test Runs',
        ExtraFilter: filter,
        OrderBy: 'StartedAt DESC',
        MaxRows: 1000,
        Fields: ['ID', 'TestID', 'Test', 'Status', 'Score', 'CostUSD', 'StartedAt', 'CompletedAt', 'TargetType', 'TargetLogID', 'PassedChecks', 'FailedChecks', 'TotalChecks', 'MachineName', 'MachineID', 'RunByUserName', 'RunByUserEmail', 'RunContextDetails'],
        ResultType: 'simple',
        CacheLocal: true
      },
      {
        EntityName: 'MJ: Test Run Feedbacks',
        ExtraFilter: `__mj_CreatedAt >= '${start.toISOString()}'`,
        Fields: ['ID', 'TestRunID', 'Rating', 'IsCorrect', 'Comments'],
        ResultType: 'simple',
        CacheLocal: true
      }
    ]);

    const testRuns = (testRunsResult.Results || []) as MJTestRunExtended[];
    const feedbacks = (feedbackResult.Results || []) as TestRunFeedbackSimple[];

    // Create feedback lookup map
    const feedbackMap = new Map<string, TestRunFeedbackSimple>();
    feedbacks.forEach(f => {
      feedbackMap.set(f.TestRunID, f);
    });

    // Map test runs with feedback
    return testRuns.map(run => {
      const startedAt = run.StartedAt instanceof Date ? run.StartedAt : new Date(run.StartedAt);
      const completedAt = run.CompletedAt
        ? (run.CompletedAt instanceof Date ? run.CompletedAt : new Date(run.CompletedAt))
        : null;

      const feedback = feedbackMap.get(run.ID);

      return {
        id: run.ID,
        testId: run.TestID || '',
        testName: run.Test || 'Unknown Test',
        suiteName: '',
        testType: run.Test || 'Unknown',
        status: run.Status as 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Running' | 'Timeout',
        score: run.Score ?? null,
        duration: completedAt && startedAt
          ? completedAt.getTime() - startedAt.getTime()
          : (startedAt ? Date.now() - startedAt.getTime() : 0),
        cost: run.CostUSD || 0,
        runDateTime: startedAt,
        targetType: run.TargetType || '',
        targetLogID: run.TargetLogID || '',
        // Checks
        passedChecks: run.PassedChecks,
        failedChecks: run.FailedChecks,
        totalChecks: run.TotalChecks,
        // Human feedback
        humanRating: feedback?.Rating ?? null,
        humanIsCorrect: feedback?.IsCorrect ?? null,
        humanComments: feedback?.Comments ?? null,
        hasHumanFeedback: !!feedback,
        feedbackId: feedback?.ID ?? null,
        // Execution context
        machineName: run.MachineName,
        machineID: run.MachineID,
        runByUserName: run.RunByUserName,
        runByUserEmail: run.RunByUserEmail,
        runContextDetails: run.RunContextDetails
      };
    });
  }

  /**
   * Calculate aggregated evaluation metrics from test runs with feedback
   */
  private calculateEvaluationMetrics(runs: TestRunWithFeedbackSummary[]): EvaluationSummaryMetrics {
    const totalRuns = runs.length;

    if (totalRuns === 0) {
      return {
        totalRuns: 0,
        execCompletedCount: 0,
        execErrorCount: 0,
        execSuccessRate: 0,
        humanReviewedCount: 0,
        humanPendingCount: 0,
        humanAvgRating: 0,
        humanCorrectRate: 0,
        autoEvaluatedCount: 0,
        autoAvgScore: 0,
        autoPassRate: 0,
        agreementRate: 0
      };
    }

    // Execution metrics
    const execCompleted = runs.filter(r =>
      r.status === 'Passed' || r.status === 'Failed'
    );
    const execErrors = runs.filter(r =>
      r.status === 'Error' || r.status === 'Timeout'
    );
    const execSuccessRate = totalRuns > 0 ? (execCompleted.length / totalRuns) * 100 : 0;

    // Human feedback metrics
    const reviewed = runs.filter(r => r.hasHumanFeedback);
    const pending = runs.filter(r => !r.hasHumanFeedback);
    const withRating = reviewed.filter(r => r.humanRating != null);
    const humanAvgRating = withRating.length > 0
      ? withRating.reduce((sum, r) => sum + (r.humanRating || 0), 0) / withRating.length
      : 0;
    const correct = reviewed.filter(r => r.humanIsCorrect === true);
    const humanCorrectRate = reviewed.length > 0 ? (correct.length / reviewed.length) * 100 : 0;

    // Auto score metrics
    const evaluated = runs.filter((r): r is TestRunWithFeedbackSummary & { score: number } => r.score != null && r.score > 0);
    const autoAvgScore = evaluated.length > 0
      ? evaluated.reduce((sum, r) => sum + r.score, 0) / evaluated.length
      : 0;
    const autoPass = evaluated.filter(r => r.score >= 0.8);
    const autoPassRate = evaluated.length > 0 ? (autoPass.length / evaluated.length) * 100 : 0;

    // Agreement metrics
    const bothEvaluated = runs.filter(r =>
      r.hasHumanFeedback && r.score != null && r.score > 0 && r.humanIsCorrect != null
    );
    let agreementCount = 0;

    bothEvaluated.forEach(r => {
      const autoConsideredPass = (r.score ?? 0) >= 0.5;
      const humanConsideredPass = r.humanIsCorrect === true;

      if (autoConsideredPass === humanConsideredPass) {
        agreementCount++;
      }
    });

    const agreementRate = bothEvaluated.length > 0
      ? (agreementCount / bothEvaluated.length) * 100
      : 0;

    return {
      totalRuns,
      execCompletedCount: execCompleted.length,
      execErrorCount: execErrors.length,
      execSuccessRate,
      humanReviewedCount: reviewed.length,
      humanPendingCount: pending.length,
      humanAvgRating,
      humanCorrectRate,
      autoEvaluatedCount: evaluated.length,
      autoAvgScore,
      autoPassRate,
      agreementRate
    };
  }
}
