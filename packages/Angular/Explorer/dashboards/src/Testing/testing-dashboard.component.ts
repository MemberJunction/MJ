import { Component, AfterViewInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, inject } from '@angular/core';
import { BaseDashboard, BaseResourceComponent, SharedService } from '@memberjunction/ng-shared';
import { CompositeKey } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { ResourceData } from '@memberjunction/core-entities';
import {
  TestingDialogService,
  TestingExecutionService,
  ActiveRun,
  type CanaryControlRequestEvent,
  type CanaryDenominatorPolicy,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
  type CalibrationQueueItem,
  type EvalFlywheelMetrics,
  type EvalFlywheelStageKey,
  type ParetoWidgetCandidate,
} from '@memberjunction/ng-testing';
import {
  ComputeJudgeCalibrationMetrics,
  DEFAULT_CALIBRATION_PASS_THRESHOLD,
  TestEngineBase,
  type EvalProposal,
  type EvalProposalReviewActionEvent,
} from '@memberjunction/testing-engine-base';
import {
  ExecuteCanaryControl,
  FetchCanaryReport,
  LoadOverviewWorkbenchData,
  type AICanaryOption,
} from './testing-workbench-data';
import {
  ClampCopilotWidth,
  CreateDefaultWorkbenchFilters,
  CreateDefaultWorkbenchPrefs,
  LoadTestingWorkbenchFilters,
  LoadTestingWorkbenchPrefs,
  SaveTestingWorkbenchFilters,
  SaveTestingWorkbenchPrefs,
  type TestingWorkbenchFilters,
  type TestingWorkbenchPrefs,
} from './testing-workbench-prefs';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { TestingInstrumentationService, TestingDashboardKPIs } from './services/testing-instrumentation.service';
import {
  BuildTestingAgentContext,
  IsValidTestingTimeRange,
  TESTING_TIME_RANGES,
  TestingTimeRange,
} from './testing-agent-context';
import { AgentToolResult } from '../shared/agent-tool-validation';

type TestingAgentTool = {
  Name: string;
  Description: string;
  ParameterSchema: Record<string, unknown>;
  Handler: (params: Record<string, unknown>) => Promise<unknown>;
};

interface TestingOverviewState {
  dashboardState: Record<string, unknown>;
}

/**
 * Testing Workbench Overview (`TestingDashboard`) — focused single-surface command center.
 * Sibling Testing App views (`Explorer`, `Runs`, `Benchmarks`, `Analytics`, `Review & Judges`,
 * `Canaries`) are top-level Explorer App Nav items registered in `.testing-application.json`.
 */
@Component({
  standalone: false,
  selector: 'mj-testing-dashboard',
  templateUrl: './testing-dashboard.component.html',
  styleUrls: ['./testing-dashboard.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
@RegisterClass(BaseDashboard, 'TestingDashboard')
@RegisterClass(BaseResourceComponent, 'TestingDashboard')
export class TestingDashboardComponent extends BaseDashboard implements AfterViewInit, OnDestroy {
  public isLoading = false;
  public ActiveRuns: ActiveRun[] = [];
  public DashboardState: Record<string, unknown> | null = null;

  public WorkbenchPrefs: TestingWorkbenchPrefs = CreateDefaultWorkbenchPrefs();
  public WorkbenchFilters: TestingWorkbenchFilters = CreateDefaultWorkbenchFilters();

  public ParetoCandidates: readonly ParetoWidgetCandidate[] = [];
  public CanaryOptions: AICanaryOption[] = [];
  public ActiveCanarySplitTestId: string | null = null;
  public ActiveCanaryReport: CanaryReportDTO | null = null;
  public CanaryLoading = false;
  public CanaryErrorMessage: string | null = null;
  public CalibrationSamples: readonly CalibrationQueueItem[] = [];
  public CalibrationDecisionLabel = 'DecisionJudge';
  public CalibrationReferenceLabel = 'LLMJudge';
  public CalibrationAvailable = false;
  public readonly DefaultCalibrationThreshold = DEFAULT_CALIBRATION_PASS_THRESHOLD;
  public ObservedModelCount: number | null = null;
  public MaxExecutedTrials: number | null = null;
  public ArchitectProposals: readonly EvalProposal[] = [];
  public ArchitectDataAvailable = false;
  public readonly ArchitectUnavailableMessage =
    'No Eval Proposal persistence source is configured on this server yet. Proposals appear here once Eval Architect run storage is enabled.';
  public SelectedProposalId: string | null = null;
  public SelectedProposal: EvalProposal | null = null;
  public WorkbenchLoadError: string | null = null;

  private readonly confirmService = inject(MJConfirmService);
  private latestKPIs: TestingDashboardKPIs | null = null;
  private activeCopilotDragCleanup: (() => void) | null = null;
  private workbenchLoadSeq = 0;
  private canaryLoadSeq = 0;
  private stateChangeSubject = new Subject<TestingOverviewState>();
  protected override destroy$ = new Subject<void>();

  constructor(
    private cdr: ChangeDetectorRef,
    public TestingDialogService: TestingDialogService,
    private executionService: TestingExecutionService,
    private instrumentationService: TestingInstrumentationService,
  ) {
    super();
    this.setupStateManagement();
    this.subscribeToActiveRuns();
    this.subscribeToInstrumentation();
  }

  public get FlywheelMetrics(): EvalFlywheelMetrics {
    const k = this.latestKPIs;
    const hasCalibrationSamples = this.CalibrationAvailable && this.CalibrationSamples.length > 0;
    const openConflicts = hasCalibrationSamples
      ? this.CalibrationSamples.filter((s) => s.Status === 'Open').length
      : null;
    const judgeKappa = hasCalibrationSamples
      ? ComputeJudgeCalibrationMetrics(this.CalibrationSamples).CohensKappa
      : null;

    return {
      TotalRuns: k?.TotalTestRuns ?? 0,
      FailedRuns: k?.FailedTests ?? 0,
      PiiVerifiedClean: null,
      PendingProposals: this.ArchitectDataAvailable
        ? this.ArchitectProposals.filter((p) => p.Status === 'Pending').length
        : null,
      TestCount: this.computeActiveTestCount(k),
      PassRatePct: k ? k.PassRateThisMonth : null,
      TrialsCount: this.MaxExecutedTrials,
      EnabledModelCount: this.ObservedModelCount,
      BenchmarkEligible: null,
      OpenConflicts: openConflicts,
      CalibrationSampleCount: this.CalibrationAvailable ? this.CalibrationSamples.length : null,
      CalibrateComparisonLabel: `${this.CalibrationDecisionLabel} ↔ ${this.CalibrationReferenceLabel}`,
      JudgeKappa: judgeKappa,
      CanaryName: this.ActiveCanaryReport?.Name ?? null,
      CanaryStatus: this.ActiveCanaryReport?.Status ?? null,
      CanarySrmTriggered: this.ActiveCanaryReport?.SRM?.AlertTriggered ?? false,
      CanarySrmPValue: this.ActiveCanaryReport?.SRM?.PValue ?? null,
      LosingRunCount: this.ActiveCanaryReport?.LosingRuns?.length ?? 0,
    };
  }

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerOverviewAgentTools();
    this.cdr.detectChanges();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
    this.activeCopilotDragCleanup?.();
    this.activeCopilotDragCleanup = null;
    this.destroy$.next();
    this.destroy$.complete();
    this.stateChangeSubject.complete();
  }

  private subscribeToActiveRuns(): void {
    this.executionService.ActiveRuns$
      .pipe(takeUntil(this.destroy$))
      .subscribe((runs) => {
        this.ActiveRuns = runs;
        this.emitAgentContext();
        this.cdr.markForCheck();
      });
  }

  private subscribeToInstrumentation(): void {
    this.instrumentationService.kpis$
      .pipe(takeUntil(this.destroy$))
      .subscribe((kpis) => {
        this.latestKPIs = kpis;
        this.emitAgentContext();
        this.cdr.markForCheck();
      });
  }

  public OnRunNewTest(): void {
    this.TestingDialogService.OpenAsPanel();
    this.cdr.markForCheck();
  }

  public RefreshData(): void {
    this.instrumentationService.refresh();
    void this.LoadWorkbenchData();
    this.cdr.markForCheck();
  }

  public OnFlywheelStageSelected(stage: EvalFlywheelStageKey): void {
    if (stage === 'synthesize' && this.ArchitectDataAvailable) {
      this.WorkbenchPrefs.CopilotOpen = true;
      this.persistWorkbenchPrefs();
      this.cdr.markForCheck();
      return;
    }
    const navTargetByStage: Record<EvalFlywheelStageKey, string> = {
      observe: 'Runs',
      synthesize: 'Explorer',
      benchmark: 'Benchmarks',
      calibrate: 'Review & Judges',
      deploy: 'Canaries',
    };
    const navLabel = navTargetByStage[stage];
    if (navLabel && this.navigationService) {
      void this.navigationService.OpenNavItemByName(navLabel);
    }
    this.cdr.markForCheck();
  }

  public OnTopologyExpandedChange(expanded: boolean): void {
    this.WorkbenchPrefs.TopologyExpanded = expanded;
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnToggleCopilot(): void {
    this.WorkbenchPrefs.CopilotOpen = !this.WorkbenchPrefs.CopilotOpen;
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnCanaryDenominatorChange(policy: CanaryDenominatorPolicy): void {
    this.WorkbenchFilters.Canary.DenominatorMode = policy;
    this.persistWorkbenchFilters();
    if (this.ActiveCanarySplitTestId) {
      void this.loadCanaryReport(this.ActiveCanarySplitTestId);
    }
    this.cdr.markForCheck();
  }

  public async OnCanaryControlRequested(event: CanaryControlRequestEvent): Promise<void> {
    const confirmed = await this.confirmService.Confirm(
      `Confirm canary action "${event.Action}" for experiment ${event.SplitTestID}?`,
    );
    if (!confirmed) {
      return;
    }
    this.CanaryErrorMessage = null;
    const result = await ExecuteCanaryControl(this.ProviderToUse, event);
    if (result.Success) {
      SharedService.Instance.CreateSimpleNotification(`Canary ${event.Action} succeeded.`, 'success', 2500);
      await this.loadCanaryReport(event.SplitTestID);
    } else {
      this.CanaryErrorMessage = result.ErrorMessage ?? `Canary ${event.Action} failed.`;
      SharedService.Instance.CreateSimpleNotification(this.CanaryErrorMessage, 'error', 4000);
    }
    this.cdr.markForCheck();
  }

  public OnPromoteCanaryRun(event: CanaryPromoteRunEvent): void {
    if (event.RunID && this.navigationService) {
      void this.navigationService.OpenNavItemByName('Canaries');
    }
  }

  public OnOpenProposal(proposalId: string): void {
    this.SelectedProposalId = proposalId;
    this.SelectedProposal = this.ArchitectProposals.find((p) => p.Id === proposalId) ?? null;
    if (this.ArchitectDataAvailable) {
      this.WorkbenchPrefs.CopilotOpen = true;
      this.persistWorkbenchPrefs();
    }
    this.cdr.markForCheck();
  }

  public OnProposalSelected(proposal: EvalProposal | null): void {
    this.SelectedProposalId = proposal?.Id ?? null;
    this.SelectedProposal = proposal;
    this.cdr.markForCheck();
  }

  public OnProposalReviewAction(_event: EvalProposalReviewActionEvent): void {
    SharedService.Instance.CreateSimpleNotification(this.ArchitectUnavailableMessage, 'warning', 4000);
  }

  public OnApproveProposalBatch(_ids: string[]): void {
    SharedService.Instance.CreateSimpleNotification(this.ArchitectUnavailableMessage, 'warning', 4000);
  }

  public OnOpenRubricVersion(versionId: string): void {
    if (versionId) {
      SharedService.Instance.OpenEntityRecord('MJ: Rubric Versions', CompositeKey.FromID(versionId));
    }
  }

  public OnStartCopilotResize(event: PointerEvent): void {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = this.WorkbenchPrefs.CopilotWidthPx;
    const onMove = (moveEvent: PointerEvent) => {
      const deltaX = startX - moveEvent.clientX;
      this.WorkbenchPrefs.CopilotWidthPx = ClampCopilotWidth(startWidth + deltaX);
      this.cdr.markForCheck();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      this.activeCopilotDragCleanup = null;
    };
    const onUp = () => {
      cleanup();
      this.persistWorkbenchPrefs();
    };
    this.activeCopilotDragCleanup?.();
    this.activeCopilotDragCleanup = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  public OnCopilotHandleKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 48 : 16;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = this.WorkbenchPrefs.CopilotWidthPx + step;
    else if (event.key === 'ArrowRight') next = this.WorkbenchPrefs.CopilotWidthPx - step;
    else if (event.key === 'Home') next = 300;
    else if (event.key === 'End') next = 680;
    if (next != null) {
      event.preventDefault();
      this.WorkbenchPrefs.CopilotWidthPx = ClampCopilotWidth(next);
      this.persistWorkbenchPrefs();
      this.cdr.markForCheck();
    }
  }

  private persistWorkbenchPrefs(): void {
    void SaveTestingWorkbenchPrefs(this.WorkbenchPrefs);
  }

  private persistWorkbenchFilters(): void {
    void SaveTestingWorkbenchFilters(this.WorkbenchFilters);
  }

  private setupStateManagement(): void {
    this.stateChangeSubject
      .pipe(debounceTime(300), takeUntil(this.destroy$))
      .subscribe((state) => {
        this.UserStateChanged.emit(state);
      });
  }

  private emitStateChange(): void {
    this.stateChangeSubject.next({
      dashboardState: (this.DashboardState || {}) as Record<string, unknown>,
    });
  }

  public OnDashboardStateChange(state: Record<string, unknown>): void {
    this.DashboardState = state;
    this.emitStateChange();
    this.emitAgentContext();
  }

  public LoadUserState(state: Partial<TestingOverviewState>): void {
    if (state.dashboardState) {
      this.DashboardState = state.dashboardState;
    }
    this.cdr.markForCheck();
  }

  initDashboard(): void {
    try {
      this.isLoading = true;
      this.instrumentationService.Provider = this.ProviderToUse;
      this.WorkbenchPrefs = LoadTestingWorkbenchPrefs();
      this.WorkbenchFilters = LoadTestingWorkbenchFilters();
    } catch (error) {
      console.error('Error initializing Testing dashboard:', error);
      this.Error.emit(new Error('Failed to initialize Testing dashboard. Please try again.'));
    } finally {
      this.isLoading = false;
    }
  }

  loadData(): void {
    if (this.Config?.userState) {
      setTimeout(() => {
        if (this.Config?.userState) {
          this.LoadUserState(this.Config.userState);
        }
      }, 0);
    }

    void this.LoadWorkbenchData();
    this.NotifyLoadComplete();
  }

  public async LoadWorkbenchData(): Promise<void> {
    const seq = ++this.workbenchLoadSeq;
    const provider = this.ProviderToUse;
    if (!provider) {
      return;
    }
    this.WorkbenchLoadError = null;
    try {
      const overview = await LoadOverviewWorkbenchData(provider);
      if (seq !== this.workbenchLoadSeq) {
        return;
      }
      this.ParetoCandidates = overview.ParetoCandidates;
      this.CanaryOptions = overview.CanaryOptions;
      this.CalibrationSamples = overview.CalibrationSamples;
      this.CalibrationDecisionLabel = overview.CalibrationDecisionLabel;
      this.CalibrationReferenceLabel = overview.CalibrationReferenceLabel;
      this.CalibrationAvailable = overview.CalibrationAvailable;
      this.ObservedModelCount = overview.ObservedModelCount;
      this.MaxExecutedTrials = overview.MaxExecutedTrials;
      if (overview.LoadErrors.length > 0) {
        this.WorkbenchLoadError = overview.LoadErrors.join(' ');
      }

      const savedCanary = this.WorkbenchFilters.Canary.SelectedCanaryId;
      const defaultCanary =
        this.CanaryOptions.find((c) => UUIDsEqual(c.SplitTestID, savedCanary)) ??
        this.CanaryOptions.find((c) => c.Status === 'Running') ??
        this.CanaryOptions[0] ??
        null;
      this.ActiveCanarySplitTestId = defaultCanary?.SplitTestID ?? null;
      if (this.ActiveCanarySplitTestId) {
        void this.loadCanaryReport(this.ActiveCanarySplitTestId);
      } else {
        this.canaryLoadSeq++;
        this.ActiveCanaryReport = null;
      }
    } catch (error) {
      if (seq !== this.workbenchLoadSeq) {
        return;
      }
      this.WorkbenchLoadError = error instanceof Error ? error.message : 'Failed to load Testing Overview data.';
    } finally {
      if (seq === this.workbenchLoadSeq) {
        this.cdr.markForCheck();
      }
    }
  }

  private async loadCanaryReport(splitTestId: string): Promise<void> {
    const seq = ++this.canaryLoadSeq;
    this.CanaryLoading = true;
    this.CanaryErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const res = await FetchCanaryReport(
        this.ProviderToUse,
        splitTestId,
        this.WorkbenchFilters.Canary.DenominatorMode,
      );
      if (seq !== this.canaryLoadSeq) {
        return;
      }
      this.ActiveCanaryReport = res.Report;
      this.CanaryErrorMessage = res.ErrorMessage;
    } catch (error) {
      if (seq !== this.canaryLoadSeq) {
        return;
      }
      this.ActiveCanaryReport = null;
      this.CanaryErrorMessage = error instanceof Error ? error.message : 'Failed to load canary report.';
    } finally {
      if (seq === this.canaryLoadSeq) {
        this.CanaryLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnPanelClosed(): void {
    this.TestingDialogService.ClosePanel();
    this.RefreshData();
  }

  public OnViewActiveRun(run: ActiveRun): void {
    this.TestingDialogService.OpenTestPanel(run.TestId);
    this.cdr.markForCheck();
  }

  public OnViewRunningTestFromTab(testId: string): void {
    this.TestingDialogService.OpenTestPanel(testId);
    this.cdr.detectChanges();
  }

  private emitAgentContext(): void {
    const k = this.latestKPIs;
    this.navigationService?.SetAgentContext(
      this,
      BuildTestingAgentContext({
        ActiveTab: 'dashboard',
        ActiveRunCount: this.ActiveRuns.length,
        TotalTestsRun: k?.TotalTestRuns ?? 0,
        PassedCount: this.computePassedCount(k),
        PassRate: k?.PassRateThisMonth ?? 0,
        FailureCount: k?.FailedTests ?? 0,
        SkippedCount: k?.SkippedTests ?? 0,
        ActiveTestCount: this.computeActiveTestCount(k),
        AverageRunDuration: k?.AverageDuration ?? 0,
        TotalTestCost: k?.TotalCostThisMonth ?? 0,
        PendingReviewCount: k?.TestsPendingReview ?? 0,
        PassRateTrend: k?.PassRateTrend ?? 0,
        ActiveRunNames: this.ActiveRuns.map((r) => r.TestName),
      }),
    );
  }

  private computePassedCount(k: TestingDashboardKPIs | null): number {
    if (!k) return 0;
    return Math.max(0, k.TotalTestRuns - k.FailedTests - k.SkippedTests);
  }

  private computeActiveTestCount(k: TestingDashboardKPIs | null): number {
    if (k && k.TotalTestsActive > 0) {
      return k.TotalTestsActive;
    }
    try {
      return TestEngineBase.Instance.Tests.filter((t) => t.Status === 'Active').length;
    } catch {
      return k?.TotalTestsActive ?? 0;
    }
  }

  private registerOverviewAgentTools(): void {
    const tools: TestingAgentTool[] = [
      {
        Name: 'RefreshTestingData',
        Description: 'Refresh Testing Overview metrics, active runs, and live canary telemetry.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async (): Promise<AgentToolResult> => {
          this.RefreshData();
          return { Success: true };
        },
      },
      {
        Name: 'FilterTestsByTimeRange',
        Description: `Set the active time range for Testing metrics. One of: ${TESTING_TIME_RANGES.join(', ')}.`,
        ParameterSchema: {
          type: 'object',
          properties: { range: { type: 'string', enum: [...TESTING_TIME_RANGES] } },
          required: ['range'],
        },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const range = params['range'];
          if (!IsValidTestingTimeRange(range)) {
            return { Success: false, ErrorMessage: `Invalid range. Expected one of: ${TESTING_TIME_RANGES.join(', ')}.` };
          }
          this.instrumentationService.setDateRangeByName(range as TestingTimeRange);
          return { Success: true };
        },
      },
    ];
    this.navigationService?.SetAgentClientTools(this, tools);
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Overview';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }
}
