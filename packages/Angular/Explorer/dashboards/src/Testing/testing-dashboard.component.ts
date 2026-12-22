import { Component, AfterViewInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, inject } from '@angular/core';
import { BaseDashboard, BaseResourceComponent, SharedService } from '@memberjunction/ng-shared';
import { CompositeKey, type IRemoteOperationProvider } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { Subject, firstValueFrom } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { ResourceData } from '@memberjunction/core-entities';
import {
  AdaptHarborImportResultToPreview,
  TestingDialogService,
  TestingExecutionService,
  ActiveRun,
  ResolveInspectableRunEntity,
  type CanaryControlRequestEvent,
  type CanaryDenominatorPolicy,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
  type CalibrationQueueItem,
  type EvalFlywheelMetrics,
  type EvalFlywheelStageKey,
  type HarborImportPreviewData,
  type HarborImportResultPayload,
  type ParetoWidgetCandidate,
  type TestResultsMatrixData,
} from '@memberjunction/ng-testing';
import type { MatrixColumn, RubricVersionCard } from '@memberjunction/ng-rubrics';
import {
  ComputeJudgeCalibrationMetrics,
  DEFAULT_CALIBRATION_PASS_THRESHOLD,
  TestEngineBase,
  type EvalProposal,
  type EvalProposalReviewActionEvent,
  type InspectableRunEntity,
} from '@memberjunction/testing-engine-base';
import {
  FetchCanaryReport,
  LoadSubjectComparisonMatrix,
  LoadTestingWorkbenchSnapshot,
  type AICanaryOption,
  type ComparisonSubjectOption,
} from './testing-workbench-data';
import {
  ClampCopilotWidth,
  ClampSplitterPct,
  CreateDefaultWorkbenchFilters,
  CreateDefaultWorkbenchPrefs,
  LoadTestingWorkbenchFilters,
  LoadTestingWorkbenchPrefs,
  SaveTestingWorkbenchFilters,
  SaveTestingWorkbenchPrefs,
  type TestingWorkbenchFilters,
  type TestingWorkbenchPrefs,
} from './testing-workbench-prefs';
import { MJConfirmService, TabConfig } from '@memberjunction/ng-ui-components';
import { TestingInstrumentationService, TestingDashboardKPIs, TestRunWithFeedbackSummary } from './services/testing-instrumentation.service';
import {
  BuildTestingAgentContext,
  IsValidTestingTab,
  IsValidTestingStatusFilter,
  IsValidTestingTimeRange,
  TESTING_TABS,
  TESTING_STATUS_FILTERS,
  TESTING_TIME_RANGES,
  TestingTab,
  TestingStatusFilter,
  TestingTimeRange,
  TestingReviewView,
  TestingRunsSurfaceState,
  TestingAnalyticsSurfaceState,
  TestingReviewSurfaceState,
} from './testing-agent-context';
import { ValidateStringParam, AgentToolResult } from '../shared/agent-tool-validation';

/**
 * Local alias for the client-tool shape `NavigationService.SetAgentClientTools`
 * accepts. Declared here (not imported) so we don't add a re-export across the
 * shared validation file.
 */
type TestingAgentTool = {
  Name: string;
  Description: string;
  ParameterSchema: Record<string, unknown>;
  Handler: (params: Record<string, unknown>) => Promise<unknown>;
};

interface TestingDashboardState {
  activeTab: string;
  dashboardState: Record<string, unknown>;
  runsState: Record<string, unknown>;
  analyticsState: Record<string, unknown>;
  reviewState: Record<string, unknown>;
}

@Component({
  standalone: false,
  selector: 'mj-testing-dashboard',
  templateUrl: './testing-dashboard.component.html',
  styleUrls: ['./testing-dashboard.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
@RegisterClass(BaseDashboard, 'TestingDashboard')
@RegisterClass(BaseResourceComponent, 'TestingDashboard')
export class TestingDashboardComponent extends BaseDashboard implements AfterViewInit, OnDestroy {

  public isLoading = false;
  public ActiveTab = 'dashboard';

  /** @deprecated Use {@link ActiveTab}. */
  public get activeTab() {
    return this.ActiveTab;
  }
  /** @deprecated Use {@link ActiveTab}. */
  public set activeTab(value) {
    this.ActiveTab = value;
  }
  public SelectedIndex = 0;

  /** @deprecated Use {@link SelectedIndex}. */
  public get selectedIndex() {
    return this.SelectedIndex;
  }
  /** @deprecated Use {@link SelectedIndex}. */
  public set selectedIndex(value) {
    this.SelectedIndex = value;
  }

  // Active test runs from execution service
  public ActiveRuns: ActiveRun[] = [];

  // Latest run-instrumentation KPIs, used to build agent context. Null until the
  // first kpis$ emission arrives.
  private latestKPIs: TestingDashboardKPIs | null = null;

  // The tab the agent tool-set was last registered for. Mode-scoping guard: the
  // tool surface differs per tab, so we only re-register on a tab transition
  // (mirrors the Data Explorer's `lastRegisteredToolMode`).
  private lastRegisteredToolMode: TestingTab | null = null;

  // Component states
  public DashboardState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link DashboardState}. */
  public get dashboardState(): Record<string, unknown> | null {
    return this.DashboardState;
  }
  /** @deprecated Use {@link DashboardState}. */
  public set dashboardState(value: Record<string, unknown> | null) {
    this.DashboardState = value;
  }
  public RunsState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link RunsState}. */
  public get runsState(): Record<string, unknown> | null {
    return this.RunsState;
  }
  /** @deprecated Use {@link RunsState}. */
  public set runsState(value: Record<string, unknown> | null) {
    this.RunsState = value;
  }
  public AnalyticsState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link AnalyticsState}. */
  public get analyticsState(): Record<string, unknown> | null {
    return this.AnalyticsState;
  }
  /** @deprecated Use {@link AnalyticsState}. */
  public set analyticsState(value: Record<string, unknown> | null) {
    this.AnalyticsState = value;
  }
  public ReviewState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link ReviewState}. */
  public get reviewState(): Record<string, unknown> | null {
    return this.ReviewState;
  }
  /** @deprecated Use {@link ReviewState}. */
  public set reviewState(value: Record<string, unknown> | null) {
    this.ReviewState = value;
  }

  // Track visited tabs for lazy loading
  private visitedTabs = new Set<string>();

  // Navigation items
  public NavigationItems: string[] = ['dashboard', 'runs', 'analytics', 'matrix', 'mj-bench', 'canaries', 'review', 'harbor'];

  /** @deprecated Use {@link NavigationItems}. */
  public get navigationItems(): string[] {
    return this.NavigationItems;
  }
  /** @deprecated Use {@link NavigationItems}. */
  public set navigationItems(value: string[]) {
    this.NavigationItems = value;
  }

  public NavigationConfig = [
    { text: 'Overview', icon: 'fa-solid fa-gauge-high', selected: false },
    { text: 'Runs & Evidence', icon: 'fa-solid fa-play-circle', selected: false },
    { text: 'Analytics', icon: 'fa-solid fa-chart-bar', selected: false },
    { text: 'Matrix', icon: 'fa-solid fa-table-cells', selected: false },
    { text: 'MJ Bench', icon: 'fa-solid fa-ranking-star', selected: false },
    { text: 'Live Canaries', icon: 'fa-solid fa-heart-pulse', selected: false },
    { text: 'Judges & Calibration', icon: 'fa-solid fa-scale-balanced', selected: false },
    { text: 'Harbor', icon: 'fa-solid fa-box-archive', selected: false }
  ];

  // Unified workbench persisted preferences & filters (strictly UserInfoEngine.Instance)
  public WorkbenchPrefs: TestingWorkbenchPrefs = CreateDefaultWorkbenchPrefs();
  public WorkbenchFilters: TestingWorkbenchFilters = CreateDefaultWorkbenchFilters();
  public PrefsSyncLabel = 'Saved via UserInfoEngine';

  // Worksurface state (loaded from real RunView / RouteOperation calls — zero placeholder rows)
  public EvidenceView: 'tape' | 'diff' | 'promote' = 'tape';
  public ParetoCandidates: readonly ParetoWidgetCandidate[] = [];
  public MatrixData: TestResultsMatrixData | null = null;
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
  public ComparisonSubjectOptions: ComparisonSubjectOption[] = [];
  public SelectedComparisonSubjectKey = '';
  public ComparisonKeys: string[] = [];
  public ComparisonColumns: MatrixColumn[] = [];
  public ComparisonLoading = false;
  public ComparisonErrorMessage: string | null = null;
  public RubricVersionCards: RubricVersionCard[] = [];
  public ArchitectProposals: readonly EvalProposal[] = [];
  public ArchitectDataAvailable = false;
  public readonly ArchitectUnavailableMessage = 'No Eval Proposal persistence source is configured on this server yet. Proposals appear here once Eval Architect run storage is enabled.';
  public SelectedProposalId: string | null = null;
  public SelectedProposal: EvalProposal | null = null;
  public HarborPreview: HarborImportPreviewData | null = null;
  public HarborJsonDraft = '';
  public HarborErrorMessage: string | null = null;
  public SuiteOptions: Array<{ ID: string; Name: string }> = [];
  public InspectableRuns: Array<{ Key: string; RunId: string; Entity: InspectableRunEntity; Label: string }> = [];
  public SelectedEvidenceRunId: string | null = null;
  public SelectedEvidenceEntity: InspectableRunEntity | null = null;
  public WorkbenchLoadError: string | null = null;

  private readonly confirmService = inject(MJConfirmService);
  private latestTestRuns: TestRunWithFeedbackSummary[] = [];
  private hasTabQueryParam = false;
  private activeCopilotDragCleanup: (() => void) | null = null;
  private workbenchLoadSeq = 0;
  private canaryLoadSeq = 0;
  private comparisonLoadSeq = 0;

  public get SelectedEvidenceKey(): string {
    if (!this.SelectedEvidenceEntity || !this.SelectedEvidenceRunId) {
      return '';
    }
    return `${this.SelectedEvidenceEntity}::${this.SelectedEvidenceRunId}`;
  }

  public get FlywheelMetrics(): EvalFlywheelMetrics {
    const k = this.latestKPIs;
    const hasCalibrationSamples = this.CalibrationAvailable && this.CalibrationSamples.length > 0;
    const openConflicts = hasCalibrationSamples
      ? this.CalibrationSamples.filter(s => s.Status === 'Open').length
      : null;
    const judgeKappa = hasCalibrationSamples
      ? ComputeJudgeCalibrationMetrics(this.CalibrationSamples).CohensKappa
      : null;
    const benchmarkEligible = this.MatrixData?.rows.some(
      (r) => r.passAtK != null && Object.keys(r.passAtK).length > 0,
    )
      ? true
      : null;
    return {
      TotalRuns: k?.TotalTestRuns ?? 0,
      FailedRuns: k?.FailedTests ?? 0,
      PiiVerifiedClean: null,
      PendingProposals: this.ArchitectDataAvailable
        ? this.ArchitectProposals.filter(p => p.Status === 'Pending').length
        : null,
      TestCount: this.computeActiveTestCount(k),
      PassRatePct: k ? k.PassRateThisMonth : null,
      TrialsCount: this.MaxExecutedTrials,
      EnabledModelCount: this.ObservedModelCount,
      BenchmarkEligible: benchmarkEligible,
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

  /** @deprecated Use {@link NavigationConfig}. */
  public get navigationConfig() {
    return this.NavigationConfig;
  }
  /** @deprecated Use {@link NavigationConfig}. */
  public set navigationConfig(value) {
    this.NavigationConfig = value;
  }

  public get Tabs(): TabConfig[] {
    return [
      { key: 'dashboard', label: 'Overview', icon: 'fa-solid fa-gauge-high' },
      {
        key: 'runs',
        label: 'Runs & Evidence',
        icon: 'fa-solid fa-play-circle',
        badge: this.ActiveRuns.length > 0 ? this.ActiveRuns.length : null,
        badgeVariant: this.ActiveRuns.length > 0 ? 'warning' : 'default'
      },
      { key: 'analytics', label: 'Analytics', icon: 'fa-solid fa-chart-bar' },
      { key: 'matrix', label: 'Matrix', icon: 'fa-solid fa-table-cells' },
      { key: 'mj-bench', label: 'MJ Bench', icon: 'fa-solid fa-ranking-star' },
      { key: 'canaries', label: 'Live Canaries', icon: 'fa-solid fa-heart-pulse' },
      { key: 'review', label: 'Judges & Calibration', icon: 'fa-solid fa-scale-balanced' },
      { key: 'harbor', label: 'Harbor', icon: 'fa-solid fa-box-archive' }
    ];
  }

  private stateChangeSubject = new Subject<TestingDashboardState>();
  protected override destroy$ = new Subject<void>();

  constructor(
    private cdr: ChangeDetectorRef,
    public TestingDialogService: TestingDialogService,
    private executionService: TestingExecutionService,
    private instrumentationService: TestingInstrumentationService
  ) {
    super();
    this.setupStateManagement();
    this.updateNavigationSelection();
  }

  /** @deprecated Use {@link TestingDialogService}. */
  public get testingDialogService(): TestingDialogService {
    return this.TestingDialogService;
  }
  /** @deprecated Use {@link TestingDialogService}. */
  public set testingDialogService(value: TestingDialogService) {
    this.TestingDialogService = value;
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Testing';
  }

  override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }

  ngAfterViewInit(): void {
    this.visitedTabs.add(this.ActiveTab);
    this.updateNavigationSelection();
    this.emitStateChange();

    this.executionService.ActiveRuns$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(runs => {
      this.ActiveRuns = runs;
      this.emitAgentContext();
      this.cdr.markForCheck();
    });

    // Keep agent context in sync with the run-instrumentation KPIs (pass rate,
    // failures, cost, pending review, etc.).
    this.instrumentationService.kpis$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(kpis => {
      this.latestKPIs = kpis;
      this.emitAgentContext();
      this.cdr.markForCheck();
    });

    this.instrumentationService.testRunsWithFeedback$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(runs => {
      this.latestTestRuns = runs;
      this.syncInspectableRuns(runs);
      this.cdr.markForCheck();
    });

    this.emitAgentContext();
    this.syncAgentToolsForMode();

    this.TestingDialogService.PanelStateChanged$.pipe(
      takeUntil(this.destroy$)
    ).subscribe((isOpen) => {
      console.log('[TestingDashboard] PanelStateChanged$:', isOpen, 'IsPanelOpen:', this.TestingDialogService.IsPanelOpen);
      this.cdr.detectChanges();
    });

    this.cdr.detectChanges();
  }

  ngOnDestroy(): void {
    this.cleanupCopilotDrag();
    super.ngOnDestroy();
    this.destroy$.next();
    this.destroy$.complete();
    this.stateChangeSubject.complete();
  }

  public OnTabChange(tabId: string): void {
    const resolvedTab = IsValidTestingTab(tabId) ? tabId : 'dashboard';
    this.ActiveTab = resolvedTab;
    const index = this.NavigationItems.indexOf(resolvedTab);
    this.SelectedIndex = index >= 0 ? index : 0;
    this.visitedTabs.add(resolvedTab);
    this.WorkbenchPrefs.ActiveView = resolvedTab;
    this.persistWorkbenchPrefs();
    this.UpdateQueryParams({ tab: resolvedTab });
    this.updateNavigationSelection();
    this.emitStateChange();
    this.emitAgentContext();
    this.syncAgentToolsForMode();
    this.cdr.markForCheck();
  }

  public OnFlywheelStageSelected(stage: EvalFlywheelStageKey): void {
    switch (stage) {
      case 'observe':
        this.EvidenceView = 'tape';
        this.OnTabChange('runs');
        break;
      case 'synthesize':
        this.WorkbenchPrefs.CopilotOpen = true;
        this.persistWorkbenchPrefs();
        this.cdr.markForCheck();
        break;
      case 'benchmark':
        this.OnTabChange('matrix');
        break;
      case 'calibrate':
        this.OnTabChange('review');
        break;
      case 'deploy':
        this.OnTabChange('canaries');
        break;
    }
  }

  public OnToggleCopilot(): void {
    this.WorkbenchPrefs.CopilotOpen = !this.WorkbenchPrefs.CopilotOpen;
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnTopologyExpandedChange(expanded: boolean): void {
    this.WorkbenchPrefs.TopologyExpanded = expanded;
    this.persistWorkbenchPrefs();
  }

  public OnResetLayout(): void {
    this.WorkbenchPrefs = CreateDefaultWorkbenchPrefs();
    this.WorkbenchFilters = CreateDefaultWorkbenchFilters();
    this.persistWorkbenchPrefs();
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    this.OnTabChange('dashboard');
    this.PrefsSyncLabel = 'Layout reset · UserInfoEngine';
    this.cdr.markForCheck();
  }

  public OnParetoPointSelected(modelId: string): void {
    this.WorkbenchFilters.Matrix.SelectedModelId = modelId;
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    this.OnTabChange('matrix');
  }

  public OnMatrixPassKChange(passK: number): void {
    this.WorkbenchFilters.Matrix.PassK = passK;
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    this.cdr.markForCheck();
  }

  public OnCanaryDenominatorChange(policy: CanaryDenominatorPolicy): void {
    this.WorkbenchFilters.Canary.DenominatorMode = policy;
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    if (this.ActiveCanarySplitTestId) {
      void this.loadCanaryReport(this.ActiveCanarySplitTestId);
    }
    this.cdr.markForCheck();
  }

  public OnSelectCanary(splitTestId: string): void {
    this.canaryLoadSeq += 1;
    this.ActiveCanarySplitTestId = splitTestId || null;
    this.WorkbenchFilters.Canary.SelectedCanaryId = this.ActiveCanarySplitTestId;
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    this.ActiveCanaryReport = null;
    this.CanaryErrorMessage = null;
    this.CanaryLoading = false;
    if (this.ActiveCanarySplitTestId) {
      void this.loadCanaryReport(this.ActiveCanarySplitTestId);
    }
    this.cdr.markForCheck();
  }

  public OnPromoteCanaryRun(event?: CanaryPromoteRunEvent): void {
    if (event?.RunID) {
      this.SelectedEvidenceRunId = event.RunID;
      this.SelectedEvidenceEntity = event.RunEntity ?? 'MJ: AI Agent Runs';
    }
    this.EvidenceView = 'promote';
    this.OnTabChange('runs');
  }

  public async OnCanaryControlRequested(event: CanaryControlRequestEvent): Promise<void> {
    const confirmed = await this.confirmService.Confirm(
      `Confirm canary action "${event.Action}" for experiment ${event.SplitTestID}?`,
    );
    if (!confirmed) {
      return;
    }
    const provider = this.ProviderToUse as Partial<IRemoteOperationProvider> | null | undefined;
    if (!provider || typeof provider.RouteOperation !== 'function') {
      this.CanaryErrorMessage = 'Current provider does not support remote operation Testing.ControlCanary.';
      SharedService.Instance.CreateSimpleNotification(this.CanaryErrorMessage, 'error', 4000);
      this.cdr.markForCheck();
      return;
    }
    this.CanaryErrorMessage = null;
    try {
      const result = await provider.RouteOperation<CanaryControlRequestEvent, unknown>(
        'Testing.ControlCanary',
        { SplitTestID: event.SplitTestID, Action: event.Action },
        { provider: this.ProviderToUse },
      );
      if (result.Success) {
        SharedService.Instance.CreateSimpleNotification(`Canary ${event.Action} succeeded.`, 'success', 2500);
        await this.loadCanaryReport(event.SplitTestID);
      } else {
        this.CanaryErrorMessage = result.ErrorMessage ?? `Canary ${event.Action} failed.`;
        SharedService.Instance.CreateSimpleNotification(this.CanaryErrorMessage, 'error', 4000);
      }
    } catch (error) {
      this.CanaryErrorMessage = error instanceof Error ? error.message : String(error);
      SharedService.Instance.CreateSimpleNotification(this.CanaryErrorMessage, 'error', 4000);
    } finally {
      this.cdr.markForCheck();
    }
  }

  public OnProposalReviewAction(_event: EvalProposalReviewActionEvent): void {
    SharedService.Instance.CreateSimpleNotification(this.ArchitectUnavailableMessage, 'warning', 4000);
  }

  public OnApproveProposalBatch(_ids: string[]): void {
    SharedService.Instance.CreateSimpleNotification(this.ArchitectUnavailableMessage, 'warning', 4000);
  }

  public OnSelectEvidenceRun(key: string): void {
    if (!key) {
      this.SelectedEvidenceEntity = null;
      this.SelectedEvidenceRunId = null;
      this.cdr.markForCheck();
      return;
    }
    const match = this.InspectableRuns.find((r) => r.Key === key);
    if (match) {
      this.SelectedEvidenceEntity = match.Entity;
      this.SelectedEvidenceRunId = match.RunId;
      this.cdr.markForCheck();
    }
  }

  public OnParseHarborPreview(): void {
    this.HarborErrorMessage = null;
    const raw = this.HarborJsonDraft.trim();
    if (!raw) {
      this.HarborPreview = null;
      this.cdr.markForCheck();
      return;
    }
    try {
      const parsed = JSON.parse(raw) as HarborImportResultPayload;
      const adapted = AdaptHarborImportResultToPreview(parsed);
      if (!adapted) {
        this.HarborErrorMessage = 'JSON payload is not a valid Harbor import result.';
        this.HarborPreview = null;
      } else {
        this.HarborPreview = adapted;
      }
    } catch (error) {
      this.HarborErrorMessage = error instanceof Error ? error.message : 'Invalid JSON payload.';
      this.HarborPreview = null;
    }
    this.cdr.markForCheck();
  }

  public OnCalibrationThresholdChange(threshold: number): void {
    if (!Number.isFinite(threshold)) {
      return;
    }
    this.WorkbenchFilters.Calibration.Threshold = Math.max(0, Math.min(1, threshold));
    SaveTestingWorkbenchFilters(this.WorkbenchFilters);
    this.PrefsSyncLabel = 'Saved via UserInfoEngine';
    this.cdr.markForCheck();
  }

  public OnOpenRubricVersion(versionId: string): void {
    if (!versionId) {
      return;
    }
    SharedService.Instance.OpenEntityRecord('MJ: Rubric Versions', CompositeKey.FromID(versionId));
  }

  public async OnSelectComparisonSubject(key: string): Promise<void> {
    const seq = ++this.comparisonLoadSeq;
    this.SelectedComparisonSubjectKey = key;
    this.ComparisonErrorMessage = null;
    if (!key) {
      this.ComparisonKeys = [];
      this.ComparisonColumns = [];
      this.ComparisonLoading = false;
      this.cdr.markForCheck();
      return;
    }
    const match = this.ComparisonSubjectOptions.find((opt) => opt.Key === key);
    if (!match) {
      this.ComparisonKeys = [];
      this.ComparisonColumns = [];
      this.ComparisonLoading = false;
      this.cdr.markForCheck();
      return;
    }
    this.ComparisonLoading = true;
    this.cdr.markForCheck();
    try {
      const matrix = await LoadSubjectComparisonMatrix(this.ProviderToUse, match);
      if (seq === this.comparisonLoadSeq && this.SelectedComparisonSubjectKey === key) {
        this.ComparisonKeys = matrix.Keys;
        this.ComparisonColumns = matrix.Columns;
        this.ComparisonErrorMessage = matrix.ErrorMessage;
      }
    } catch (error) {
      if (seq === this.comparisonLoadSeq && this.SelectedComparisonSubjectKey === key) {
        this.ComparisonKeys = [];
        this.ComparisonColumns = [];
        this.ComparisonErrorMessage = error instanceof Error ? error.message : 'Failed to load rubric comparison matrix.';
      }
    } finally {
      if (seq === this.comparisonLoadSeq && this.SelectedComparisonSubjectKey === key) {
        this.ComparisonLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnOpenProposal(proposalId: string): void {
    this.SelectedProposalId = proposalId;
    this.SelectedProposal = this.ArchitectProposals.find(p => p.Id === proposalId) ?? null;
    this.WorkbenchPrefs.CopilotOpen = true;
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnProposalSelected(proposal: EvalProposal | null): void {
    this.SelectedProposal = proposal;
    this.SelectedProposalId = proposal?.Id ?? null;
    this.cdr.markForCheck();
  }

  public OnTapeSplitResizeEnd(sizePct: number): void {
    this.WorkbenchPrefs.Splitters.TapeLeftPct = ClampSplitterPct(sizePct, 30, 72);
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnCalibrationSplitResizeEnd(sizePct: number): void {
    this.WorkbenchPrefs.Splitters.CalibrationLeftPct = ClampSplitterPct(sizePct, 30, 72);
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  public OnStartCopilotResize(event: PointerEvent): void {
    this.cleanupCopilotDrag();
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = this.WorkbenchPrefs.CopilotWidthPx;
    const onMove = (moveEvent: PointerEvent): void => {
      const delta = startX - moveEvent.clientX;
      this.WorkbenchPrefs.CopilotWidthPx = ClampCopilotWidth(startWidth + delta);
      this.cdr.markForCheck();
    };
    const finish = (): void => {
      this.cleanupCopilotDrag();
      this.persistWorkbenchPrefs();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    this.activeCopilotDragCleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }

  public OnCopilotHandleKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 48 : 16; // Matches MJSplitPaneComponent keyboard step sizes
    let nextWidth: number | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        nextWidth = this.WorkbenchPrefs.CopilotWidthPx + step;
        break;
      case 'ArrowRight':
        nextWidth = this.WorkbenchPrefs.CopilotWidthPx - step;
        break;
      case 'Home':
        nextWidth = 300;
        break;
      case 'End':
        nextWidth = 680;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.WorkbenchPrefs.CopilotWidthPx = ClampCopilotWidth(nextWidth);
    this.persistWorkbenchPrefs();
    this.cdr.markForCheck();
  }

  private cleanupCopilotDrag(): void {
    if (this.activeCopilotDragCleanup) {
      this.activeCopilotDragCleanup();
      this.activeCopilotDragCleanup = null;
    }
  }

  private persistWorkbenchPrefs(): void {
    SaveTestingWorkbenchPrefs(this.WorkbenchPrefs);
    this.PrefsSyncLabel = 'Saved via UserInfoEngine';
  }

  /** @deprecated Use {@link OnTabChange}. */
  public onTabChange(tabId: string): void {
    return this.OnTabChange(tabId);
  }

  public HasVisited(tabId: string): boolean {
    return this.visitedTabs.has(tabId);
  }

  /** @deprecated Use {@link HasVisited}. */
  public hasVisited(tabId: string): boolean {
    return this.HasVisited(tabId);
  }

  private setupStateManagement(): void {
    this.stateChangeSubject.pipe(
      debounceTime(50),
      takeUntil(this.destroy$)
    ).subscribe(state => {
      this.UserStateChanged.emit(state);
    });
  }

  private emitStateChange(): void {
    const state: TestingDashboardState = {
      activeTab: this.ActiveTab,
      dashboardState: (this.DashboardState || {}) as Record<string, unknown>,
      runsState: (this.RunsState || {}) as Record<string, unknown>,
      analyticsState: (this.AnalyticsState || {}) as Record<string, unknown>,
      reviewState: (this.ReviewState || {}) as Record<string, unknown>
    };

    this.stateChangeSubject.next(state);
  }

  public OnDashboardStateChange(state: Record<string, unknown>): void {
    this.DashboardState = state;
    this.emitStateChange();
    this.emitAgentContext();
  }

  /** @deprecated Use {@link OnDashboardStateChange}. */
  public onDashboardStateChange(state: Record<string, unknown>): void {
    return this.OnDashboardStateChange(state);
  }

  public OnRunsStateChange(state: Record<string, unknown>): void {
    this.RunsState = state;
    const selectedId = typeof state['selectedRunId'] === 'string' ? state['selectedRunId'] : null;
    if (selectedId) {
      this.syncEvidenceSelectionFromTestRunId(selectedId);
    }
    this.emitStateChange();
    this.emitAgentContext();
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnRunsStateChange}. */
  public onRunsStateChange(state: Record<string, unknown>): void {
    return this.OnRunsStateChange(state);
  }

  public OnAnalyticsStateChange(state: Record<string, unknown>): void {
    this.AnalyticsState = state;
    this.emitStateChange();
    this.emitAgentContext();
  }

  /** @deprecated Use {@link OnAnalyticsStateChange}. */
  public onAnalyticsStateChange(state: Record<string, unknown>): void {
    return this.OnAnalyticsStateChange(state);
  }

  public OnReviewStateChange(state: Record<string, unknown>): void {
    this.ReviewState = state;
    this.emitStateChange();
    this.emitAgentContext();
  }

  /** @deprecated Use {@link OnReviewStateChange}. */
  public onReviewStateChange(state: Record<string, unknown>): void {
    return this.OnReviewStateChange(state);
  }

  public LoadUserState(state: Partial<TestingDashboardState>): void {
    if (!this.hasTabQueryParam && state.activeTab && IsValidTestingTab(state.activeTab)) {
      this.ActiveTab = state.activeTab;
      const index = this.NavigationItems.indexOf(state.activeTab);
      this.SelectedIndex = index >= 0 ? index : 0;
      this.visitedTabs.add(state.activeTab);
      this.updateNavigationSelection();
    }

    if (state.dashboardState) this.DashboardState = state.dashboardState;
    if (state.runsState) this.RunsState = state.runsState;
    if (state.analyticsState) this.AnalyticsState = state.analyticsState;
    if (state.reviewState) this.ReviewState = state.reviewState;

    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link LoadUserState}. */
  public loadUserState(state: Partial<TestingDashboardState>): void {
    return this.LoadUserState(state);
  }

  initDashboard(): void {
    try {
      this.isLoading = true;
      this.instrumentationService.Provider = this.ProviderToUse;
      this.WorkbenchPrefs = LoadTestingWorkbenchPrefs();
      this.WorkbenchFilters = LoadTestingWorkbenchFilters();
      const params = this.GetQueryParams();
      const paramTab = params['tab'];
      this.hasTabQueryParam = IsValidTestingTab(paramTab);
      const initialTab = IsValidTestingTab(paramTab)
        ? paramTab
        : (IsValidTestingTab(this.WorkbenchPrefs.ActiveView) ? this.WorkbenchPrefs.ActiveView : 'dashboard');
      this.ActiveTab = initialTab;
      this.SelectedIndex = Math.max(0, this.NavigationItems.indexOf(initialTab));
      this.visitedTabs.add(initialTab);
      this.updateNavigationSelection();
    } catch (error) {
      console.error('Error initializing Testing dashboard:', error);
      this.Error.emit(new Error('Failed to initialize Testing dashboard. Please try again.'));
    } finally {
      this.isLoading = false;
    }
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const paramTab = params['tab'];
    if (IsValidTestingTab(paramTab) && paramTab !== this.ActiveTab) {
      this.hasTabQueryParam = true;
      this.ActiveTab = paramTab;
      this.SelectedIndex = Math.max(0, this.NavigationItems.indexOf(paramTab));
      this.visitedTabs.add(paramTab);
      this.WorkbenchPrefs.ActiveView = paramTab;
      this.updateNavigationSelection();
      this.emitAgentContext();
      this.syncAgentToolsForMode();
      this.cdr.markForCheck();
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

  /** Loads real workbench data across Matrix, Canaries, Calibration, and Rubrics. */
  public async LoadWorkbenchData(): Promise<void> {
    const seq = ++this.workbenchLoadSeq;
    this.WorkbenchLoadError = null;
    try {
      const snapshot = await LoadTestingWorkbenchSnapshot(this.ProviderToUse);
      if (seq !== this.workbenchLoadSeq) {
        return;
      }
      this.ParetoCandidates = snapshot.ParetoCandidates;
      this.MatrixData = snapshot.MatrixData;
      this.CanaryOptions = snapshot.CanaryOptions;
      this.CalibrationSamples = snapshot.CalibrationSamples;
      this.CalibrationDecisionLabel = snapshot.CalibrationDecisionLabel;
      this.CalibrationReferenceLabel = snapshot.CalibrationReferenceLabel;
      this.CalibrationAvailable = snapshot.CalibrationAvailable;
      this.ObservedModelCount = snapshot.ObservedModelCount;
      this.MaxExecutedTrials = snapshot.MaxExecutedTrials;
      this.comparisonLoadSeq += 1;
      this.ComparisonSubjectOptions = snapshot.ComparisonSubjectOptions;
      this.SelectedComparisonSubjectKey = '';
      this.ComparisonKeys = [];
      this.ComparisonColumns = [];
      this.ComparisonLoading = false;
      this.ComparisonErrorMessage = null;
      this.RubricVersionCards = snapshot.RubricVersionCards;
      this.SuiteOptions = snapshot.SuiteOptions;
      this.WorkbenchLoadError = snapshot.LoadErrors.length > 0 ? snapshot.LoadErrors.join(' ') : null;

      const preferredId = this.WorkbenchFilters.Canary.SelectedCanaryId;
      const matched = preferredId
        ? this.CanaryOptions.find((c) => UUIDsEqual(c.SplitTestID, preferredId))
        : null;
      this.ActiveCanarySplitTestId = matched?.SplitTestID ?? this.CanaryOptions[0]?.SplitTestID ?? null;
      if (this.ActiveCanarySplitTestId) {
        await this.loadCanaryReport(this.ActiveCanarySplitTestId);
      } else {
        this.canaryLoadSeq += 1;
        this.ActiveCanaryReport = null;
        this.CanaryErrorMessage = null;
        this.CanaryLoading = false;
      }
    } catch (error) {
      if (seq === this.workbenchLoadSeq) {
        this.WorkbenchLoadError = error instanceof Error ? error.message : 'Failed to load Testing workbench data.';
      }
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
      if (seq === this.canaryLoadSeq && UUIDsEqual(this.ActiveCanarySplitTestId, splitTestId)) {
        this.ActiveCanaryReport = res.Report;
        this.CanaryErrorMessage = res.ErrorMessage;
      }
    } catch (error) {
      if (seq === this.canaryLoadSeq && UUIDsEqual(this.ActiveCanarySplitTestId, splitTestId)) {
        this.ActiveCanaryReport = null;
        this.CanaryErrorMessage = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (seq === this.canaryLoadSeq && UUIDsEqual(this.ActiveCanarySplitTestId, splitTestId)) {
        this.CanaryLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private syncInspectableRuns(runs: TestRunWithFeedbackSummary[]): void {
    const items: Array<{ Key: string; RunId: string; Entity: InspectableRunEntity; Label: string }> = [];
    for (const run of runs) {
      const entity = ResolveInspectableRunEntity(run.targetType);
      if (entity && run.targetLogID) {
        items.push({
          Key: `${entity}::${run.targetLogID}`,
          RunId: run.targetLogID,
          Entity: entity,
          Label: `${run.testName} (${run.status})`,
        });
      }
    }
    this.InspectableRuns = items;
    if (!this.SelectedEvidenceRunId && items.length > 0) {
      const selectedTestRunId = typeof this.RunsState?.['selectedRunId'] === 'string'
        ? this.RunsState['selectedRunId']
        : null;
      if (selectedTestRunId) {
        this.syncEvidenceSelectionFromTestRunId(selectedTestRunId);
      }
      if (!this.SelectedEvidenceRunId) {
        this.SelectedEvidenceEntity = items[0].Entity;
        this.SelectedEvidenceRunId = items[0].RunId;
      }
    }
  }

  private syncEvidenceSelectionFromTestRunId(testRunId: string): void {
    const run = this.latestTestRuns.find((r) => UUIDsEqual(r.id, testRunId));
    if (!run) {
      return;
    }
    const entity = ResolveInspectableRunEntity(run.targetType);
    if (entity && run.targetLogID) {
      this.SelectedEvidenceEntity = entity;
      this.SelectedEvidenceRunId = run.targetLogID;
    }
  }

  public GetCurrentTabLabel(): string {
    const tabIndex = this.NavigationItems.indexOf(this.ActiveTab);
    return tabIndex >= 0 ? this.NavigationConfig[tabIndex].text : 'Testing Dashboard';
  }

  /** @deprecated Use {@link GetCurrentTabLabel}. */
  public getCurrentTabLabel(): string {
    return this.GetCurrentTabLabel();
  }

  public OnPanelClosed(): void {
    this.TestingDialogService.ClosePanel();
    this.cdr.markForCheck();
  }

  public OnViewActiveRun(run: ActiveRun): void {
    this.TestingDialogService.OpenTestPanel(run.TestId);
    this.cdr.markForCheck();
  }

  public OnViewRunningTestFromTab(testId: string): void {
    this.TestingDialogService.OpenTestPanel(testId);
    this.cdr.detectChanges();
  }

  private updateNavigationSelection(): void {
    this.NavigationConfig.forEach((item, index) => {
      item.selected = this.NavigationItems[index] === this.ActiveTab;
    });
  }

  // ================================================================
  // AI Agent context + client tools
  // ================================================================

  /**
   * Report the current Testing surface state to the AI agent (async chat agent
   * + realtime co-agent). Re-emitted on tab switch, active-run changes, child
   * state changes, and on every kpis$ refresh. Always publishes the KPI slice;
   * additionally publishes the detailed slice for the ACTIVE tab (selected run
   * id+NAME, visible run names, analytics breakdowns, review queue depth, etc.)
   * via the pure {@link buildTestingAgentContext} helper.
   */
  private emitAgentContext(): void {
    const k = this.latestKPIs;
    const tab: TestingTab = IsValidTestingTab(this.ActiveTab) ? this.ActiveTab : 'dashboard';
    this.navigationService.SetAgentContext(this, BuildTestingAgentContext({
      ActiveTab: tab,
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
      ActiveRunNames: this.ActiveRuns.map(r => r.TestName),
      Runs: tab === 'runs' ? this.buildRunsSurfaceState() : undefined,
      Analytics: tab === 'analytics' ? this.buildAnalyticsSurfaceState() : undefined,
      Review: tab === 'review' ? this.buildReviewSurfaceState() : undefined,
    }));
  }

  /** Derive the passing-run count from the KPI snapshot (total − failed − skipped, floored at 0). */
  private computePassedCount(k: TestingDashboardKPIs | null): number {
    if (!k) return 0;
    return Math.max(0, k.TotalTestRuns - k.FailedTests - k.SkippedTests);
  }

  /** Active-test-catalog count: prefer the KPI value, fall back to the engine cache. */
  private computeActiveTestCount(k: TestingDashboardKPIs | null): number {
    if (k && k.TotalTestsActive > 0) {
      return k.TotalTestsActive;
    }
    try {
      return TestEngineBase.Instance.Tests.filter(t => t.Status === 'Active').length;
    } catch {
      return k?.TotalTestsActive ?? 0;
    }
  }

  /** Read the Runs-surface slice from the child component's reported state. */
  private buildRunsSurfaceState(): TestingRunsSurfaceState {
    const s = this.RunsState ?? {};
    const status = s['status'];
    const timeRange = s['timeRange'];
    return {
      StatusFilter: IsValidTestingStatusFilter(status) ? status : 'all',
      TimeRange: IsValidTestingTimeRange(timeRange) ? timeRange : 'month',
      SearchText: typeof s['searchText'] === 'string' ? s['searchText'] : '',
      VisibleRunCount: typeof s['visibleRunCount'] === 'number' ? s['visibleRunCount'] : 0,
      VisibleRunNames: this.toStringArray(s['visibleRunNames']),
      SelectedRunId: typeof s['selectedRunId'] === 'string' ? s['selectedRunId'] : null,
      SelectedRunName: typeof s['selectedRunName'] === 'string' ? s['selectedRunName'] : null,
      DetailPanelOpen: s['detailPanelOpen'] === true,
    };
  }

  /** Read the Analytics-surface slice from the child component's reported state. */
  private buildAnalyticsSurfaceState(): TestingAnalyticsSurfaceState {
    const s = this.AnalyticsState ?? {};
    return {
      SelectedDays: typeof s['selectedDays'] === 'number' ? s['selectedDays'] : 30,
      TopFailingTests: this.toStringArray(s['topFailingTests']),
      SlowestTests: this.toStringArray(s['slowestTests']),
      MostExpensiveTests: this.toStringArray(s['mostExpensiveTests']),
      VersionCount: typeof s['versionCount'] === 'number' ? s['versionCount'] : 0,
    };
  }

  /** Read the Review-surface slice from the child component's reported state. */
  private buildReviewSurfaceState(): TestingReviewSurfaceState {
    const s = this.ReviewState ?? {};
    const view = s['viewMode'];
    return {
      View: (view === 'queue' || view === 'history') ? (view as TestingReviewView) : 'queue',
      PendingCount: typeof s['pendingCount'] === 'number' ? s['pendingCount'] : (this.latestKPIs?.TestsPendingReview ?? 0),
      ReviewedCount: typeof s['reviewedCount'] === 'number' ? s['reviewedCount'] : 0,
      AverageHumanRating: typeof s['averageHumanRating'] === 'number' ? s['averageHumanRating'] : 0,
      AgreementRate: typeof s['agreementRate'] === 'number' ? s['agreementRate'] : 0,
      HistorySearchText: typeof s['historySearchText'] === 'string' ? s['historySearchText'] : '',
    };
  }

  /** Coerce an unknown value into a string[] (tolerant of non-array / mixed input). */
  private toStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((v): v is string => typeof v === 'string');
  }

  // ----------------------------------------------------------------
  // Mode-scoped client tools
  // ----------------------------------------------------------------

  /**
   * Register the agent tool-set appropriate for the active tab.
   *
   * MODE-SCOPING (mirrors the Data Explorer's `syncAgentToolsForMode`): the tool
   * surface differs per tab — at Analytics the agent gets the analytics window
   * tool but not run-selection; on Runs it gets run filter/search/select/open;
   * on Review it gets the queue view + feedback tools. `SetAgentClientTools`
   * replaces the registered set wholesale, so we only re-register on a tab
   * transition (guarded by {@link lastRegisteredToolMode}).
   *
   * 🔒 SAFETY BOUNDARY: every tab exposes ONLY navigation, filter, refresh,
   * read-only, run-SELECTION (open the detail panel / open the run's record —
   * both read-only navigation), and the bounded human-feedback write. Test-
   * EXECUTING operations (StartNewTest / RerunTest) are intentionally NEVER
   * exposed on ANY tab — running a test has real side effects (cost, execution,
   * state changes) and must remain a deliberate user action from the UI.
   * SelectTestRun and SubmitTestFeedback are safe: the former is read-only
   * navigation, the latter a bounded evaluation write on an existing run. Do not
   * add execute/run tools without an explicit user-confirmation design.
   */
  private syncAgentToolsForMode(): void {
    const tab: TestingTab = IsValidTestingTab(this.ActiveTab) ? this.ActiveTab : 'dashboard';
    if (this.lastRegisteredToolMode === tab) {
      return;
    }
    this.lastRegisteredToolMode = tab;
    this.navigationService.SetAgentClientTools(this, this.buildToolsForMode(tab));
  }

  /** Compose the tool list for a given tab: common tools + per-tab tools. */
  private buildToolsForMode(tab: TestingTab): TestingAgentTool[] {
    const tools: TestingAgentTool[] = [...this.buildCommonTools()];
    switch (tab) {
      case 'runs':
        tools.push(...this.buildRunsTools());
        break;
      case 'analytics':
        tools.push(...this.buildAnalyticsTools());
        break;
      case 'review':
        tools.push(...this.buildReviewTools());
        break;
      case 'dashboard':
      default:
        // Dashboard (overview) tab: common navigation/refresh/read-only tools only.
        break;
    }
    return tools;
  }

  /** Tools available on EVERY tab: tab switch, refresh, time-range, read-only lookup. */
  private buildCommonTools(): TestingAgentTool[] {
    return [
      {
        Name: 'SwitchTestingTab',
        Description: `Switch the Testing dashboard to a specific tab. One of: ${TESTING_TABS.join(', ')}.`,
        ParameterSchema: { type: 'object', properties: { tab: { type: 'string', enum: [...TESTING_TABS] } }, required: ['tab'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const tab = params['tab'];
          if (!IsValidTestingTab(tab)) {
            return { Success: false, ErrorMessage: `Invalid tab. Expected one of: ${TESTING_TABS.join(', ')}.` };
          }
          this.OnTabChange(tab as TestingTab);
          return { Success: true };
        },
      },
      {
        Name: 'RefreshTestingData',
        Description: 'Refresh all Testing dashboard data (KPIs, runs, analytics) from the server.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async (): Promise<AgentToolResult> => {
          this.instrumentationService.refresh();
          return { Success: true };
        },
      },
      {
        Name: 'FilterTestsByTimeRange',
        Description: `Set the active time range for all Testing data (KPIs, runs, analytics, review). One of: ${TESTING_TIME_RANGES.join(', ')}.`,
        ParameterSchema: { type: 'object', properties: { range: { type: 'string', enum: [...TESTING_TIME_RANGES] } }, required: ['range'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const range = params['range'];
          if (!IsValidTestingTimeRange(range)) {
            return { Success: false, ErrorMessage: `Invalid range. Expected one of: ${TESTING_TIME_RANGES.join(', ')}.` };
          }
          this.instrumentationService.setDateRangeByName(range as TestingTimeRange);
          return { Success: true };
        },
      },
      {
        Name: 'GetTestRunDetails',
        Description: 'Get read-only details for a single test run by its ID (name, status, score, cost, duration, human feedback).',
        ParameterSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> => {
          const validated = ValidateStringParam(params['runId'], 'runId');
          if (!validated.ok) {
            return validated.result;
          }
          return this.getTestRunDetails(validated.value);
        },
      },
    ];
  }

  /** Runs-tab tools: status filter, search, select-run, open-run (all read-only nav). */
  private buildRunsTools(): TestingAgentTool[] {
    return [
      {
        Name: 'FilterTestsByStatus',
        Description: `Filter the test runs list by execution status. One of: ${TESTING_STATUS_FILTERS.join(', ')}.`,
        ParameterSchema: { type: 'object', properties: { status: { type: 'string', enum: [...TESTING_STATUS_FILTERS] } }, required: ['status'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const status = params['status'];
          if (!IsValidTestingStatusFilter(status)) {
            return { Success: false, ErrorMessage: `Invalid status. Expected one of: ${TESTING_STATUS_FILTERS.join(', ')}.` };
          }
          this.OnTabChange('runs');
          this.instrumentationService.setRunsFilterIntent({ status: status as TestingStatusFilter });
          return { Success: true };
        },
      },
      {
        Name: 'SearchTests',
        Description: 'Search/filter the test runs list by test name (substring match). Pass an empty string to clear.',
        ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const validated = ValidateStringParam(params['query'], 'query');
          if (!validated.ok) {
            return validated.result;
          }
          this.OnTabChange('runs');
          this.instrumentationService.setRunsFilterIntent({ searchText: validated.value });
          return { Success: true };
        },
      },
      {
        Name: 'SelectTestRun',
        // 🔒 SAFE: read-only navigation. Selecting opens the run's detail panel;
        // `open: true` additionally opens the run's record in the entity
        // workspace. Neither executes or re-runs a test.
        Description: 'Select a test run by its ID to open its detail panel in the Runs view. Set open=true to also open the run record in the entity workspace. Read-only navigation only.',
        ParameterSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            open: { type: 'boolean' },
          },
          required: ['runId'],
        },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          return this.selectTestRun(params);
        },
      },
    ];
  }

  /** Analytics-tab tools: read-only window narrowing (delegates to the shared time-range). */
  private buildAnalyticsTools(): TestingAgentTool[] {
    return [
      {
        Name: 'SetAnalyticsTimeRange',
        Description: `Set the analytics trailing window. One of: ${TESTING_TIME_RANGES.join(', ')}. Updates the trend, pass-rate, and breakdown charts.`,
        ParameterSchema: { type: 'object', properties: { range: { type: 'string', enum: [...TESTING_TIME_RANGES] } }, required: ['range'] },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          const range = params['range'];
          if (!IsValidTestingTimeRange(range)) {
            return { Success: false, ErrorMessage: `Invalid range. Expected one of: ${TESTING_TIME_RANGES.join(', ')}.` };
          }
          this.OnTabChange('analytics');
          this.instrumentationService.setDateRangeByName(range as TestingTimeRange);
          return { Success: true };
        },
      },
    ];
  }

  /** Review-tab tools: the bounded human-feedback write + select-run for review. */
  private buildReviewTools(): TestingAgentTool[] {
    return [
      {
        Name: 'SubmitTestFeedback',
        // 🔒 SAFE: bounded write that is part of the normal evaluation flow —
        // records a human rating/correctness on an existing test run. Not a
        // test-execution side effect.
        Description: 'Submit human evaluation feedback for an existing test run: a 1-10 rating, whether the result is correct, and optional comments.',
        ParameterSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            rating: { type: 'number', minimum: 1, maximum: 10 },
            isCorrect: { type: 'boolean' },
            comments: { type: 'string' },
          },
          required: ['runId', 'rating', 'isCorrect'],
        },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          return this.submitTestFeedback(params);
        },
      },
      {
        Name: 'SelectTestRun',
        // 🔒 SAFE: read-only navigation (opens the run on the Runs surface so the
        // user can review/feedback it there).
        Description: 'Open a test run by its ID for review (switches to the Runs view and opens its detail panel). Set open=true to also open the run record. Read-only navigation only.',
        ParameterSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            open: { type: 'boolean' },
          },
          required: ['runId'],
        },
        Handler: async (params: Record<string, unknown>): Promise<AgentToolResult> => {
          return this.selectTestRun(params);
        },
      },
    ];
  }

  /**
   * Validate a run-selection request and publish it as a {@link RunSelectionIntent}
   * for the Runs surface to act on. Switches to the Runs tab so the detail panel
   * is visible. Read-only navigation — no test execution.
   */
  private async selectTestRun(params: Record<string, unknown>): Promise<AgentToolResult> {
    const validated = ValidateStringParam(params['runId'], 'runId');
    if (!validated.ok) {
      return validated.result;
    }
    const runId = validated.value.trim();
    if (!runId) {
      return { Success: false, ErrorMessage: 'runId must be a non-empty string.' };
    }
    // Confirm the run exists in the current date range before navigating.
    const lookup = await this.getTestRunDetails(runId);
    if (!lookup.Success) {
      return { Success: false, ErrorMessage: lookup.ErrorMessage };
    }
    const open = params['open'] === true;
    this.OnTabChange('runs');
    this.instrumentationService.setRunSelectionIntent(runId, open);
    return { Success: true };
  }

  /** Read-only lookup of a single test run from the current run-instrumentation cache. */
  private async getTestRunDetails(runId: string): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
    const runs = await firstValueFrom(this.instrumentationService.testRunsWithFeedback$);
    const run = runs.find(r => r.id === runId);
    if (!run) {
      return { Success: false, ErrorMessage: `No test run found with ID "${runId}" in the current date range.` };
    }
    return {
      Success: true,
      Data: {
        ID: run.id,
        TestName: run.testName,
        Status: run.status,
        Score: run.score,
        Cost: run.cost,
        Duration: run.duration,
        RunDateTime: run.runDateTime,
        HasHumanFeedback: run.hasHumanFeedback,
        HumanRating: run.humanRating,
        HumanIsCorrect: run.humanIsCorrect,
        HumanComments: run.humanComments,
      },
    };
  }

  /** Validate and submit human feedback for an existing test run. */
  private async submitTestFeedback(params: Record<string, unknown>): Promise<AgentToolResult> {
    const runIdValidated = ValidateStringParam(params['runId'], 'runId');
    if (!runIdValidated.ok) {
      return runIdValidated.result;
    }
    const rawRating = params['rating'];
    const rating = typeof rawRating === 'number' ? rawRating : Number(rawRating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 10) {
      return { Success: false, ErrorMessage: 'rating must be a number between 1 and 10.' };
    }
    const isCorrect = params['isCorrect'];
    if (typeof isCorrect !== 'boolean') {
      return { Success: false, ErrorMessage: 'isCorrect must be a boolean.' };
    }
    const rawComments = params['comments'];
    const comments = typeof rawComments === 'string' ? rawComments : '';

    const ok = await this.instrumentationService.submitFeedback(
      runIdValidated.value,
      rating,
      isCorrect,
      comments,
    );
    return ok
      ? { Success: true }
      : { Success: false, ErrorMessage: 'Failed to submit feedback for the specified test run.' };
  }
}
