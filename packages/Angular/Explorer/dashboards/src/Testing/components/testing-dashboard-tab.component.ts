import {
  Component, OnInit, OnDestroy, Input, Output, EventEmitter,
  ChangeDetectorRef, ChangeDetectionStrategy
} from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { takeUntil, map } from 'rxjs/operators';
import { CompositeKey } from '@memberjunction/core';
import { SharedService } from '@memberjunction/ng-shared';
import {
  TestingInstrumentationService,
  TestingDashboardKPIs,
  TestRunSummary,
  SuiteHierarchyNode
} from '../services/testing-instrumentation.service';
import { KPICardData } from '../../AI/components/widgets/kpi-card.component';
import { TestEngineBase } from '@memberjunction/testing-engine-base';
import {
  TestingExecutionService,
  ActiveRun,
  TestingDialogService,
  type CanaryControlRequestEvent,
  type CanaryDenominatorPolicy,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
  type CalibrationQueueItem,
  type EvalFlywheelMetrics,
  type EvalFlywheelStageKey,
  type ParetoWidgetCandidate,
} from '@memberjunction/ng-testing';
import type { EvalProposal } from '@memberjunction/testing-engine-base';

/** Status type union matching TestRunSummary */
type TestRunStatus = 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Running' | 'Timeout';

/** Alert item for the alerts section */
interface TestAlert {
  id: string;
  testName: string;
  reason: 'regression' | 'low-score';
  score: number | null;
  status: TestRunStatus;
  runDateTime: Date;
}

@Component({
  standalone: false,
  selector: 'app-testing-dashboard-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (HideToolbar) {
      <ng-container *ngTemplateOutlet="content"></ng-container>
    } @else {
      <mj-page-layout>
        <mj-page-header
          Title="Testing Overview"
          Icon="fa-solid fa-gauge-high"
          Subtitle="Test health, recent activity, and KPIs">
          <div actions>
            <mj-refresh-button [Loading]="IsLoading" (Clicked)="OnRefresh()"></mj-refresh-button>
          </div>
        </mj-page-header>
        <mj-page-body>
          <ng-container *ngTemplateOutlet="content"></ng-container>
        </mj-page-body>
      </mj-page-layout>
    }

    <ng-template #content>
    <!-- Full-page loading state -->
    @if (IsLoading) {
      <div class="full-page-loading">
        <mj-loading text="Loading Testing Dashboard..."></mj-loading>
      </div>
    } @else {
      <div class="dashboard-container">

        @if (ShowWorkbenchIntelligence) {
          <!-- Option B Closed-Loop Flywheel Pill Bar -->
          <mj-eval-flywheel-widget
            class="overview-flywheel"
            [HideUnconfiguredStages]="true"
            [Metrics]="FlywheelMetrics"
            [TopologyExpanded]="TopologyExpanded"
            (StageSelected)="StageSelected.emit($event)"
            (TopologyExpandedChange)="TopologyExpandedChange.emit($event)">
          </mj-eval-flywheel-widget>
        }

        <!-- KPI Row -->
        <mj-surface class="testing-kpi-surface" Level="bare" [Frameless]="true" Padding="none" aria-label="Testing key metrics">
          <div class="kpi-row" style="margin-bottom: 0;">
            @for (kpi of KpiCards; track kpi.title) {
              <mj-stat-tile
                [Label]="kpi.title"
                [Value]="kpi.loading ? '…' : kpi.value"
                [IconName]="GetKpiIconName(kpi)"
                [IconTone]="kpi.color === 'danger' ? 'error' : kpi.color === 'primary' ? 'info' : kpi.color"
                [Tone]="kpi.color === 'danger' ? 'error' : kpi.color === 'primary' ? 'neutral' : kpi.color"
                Size="sm"
                Level="elevated"
                Elevation="sm"
                [BadgeText]="kpi.subtitle ?? null"
                [BadgeTone]="kpi.color === 'danger' ? 'error' : kpi.color === 'primary' ? 'info' : kpi.color"
                BadgeVariant="subtle" />
            }
          </div>
        </mj-surface>
        @if (ShowWorkbenchIntelligence && (HasActiveCanary || ArchitectDataAvailable)) {
          <div class="intelligence-grid">
            @if (HasActiveCanary) {
              <mj-card class="card intelligence-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
                <mj-canary-health-widget
                  [Report]="ActiveCanaryReport"
                  [DenominatorPolicy]="CanaryDenominatorPolicy"
                  [ShowKillSwitch]="ShowCanaryKillSwitch"
                  (DenominatorPolicyChange)="CanaryDenominatorChange.emit($event)"
                  (KillSwitchRequested)="CanaryControlRequested.emit($event)"
                  (PromoteRun)="PromoteCanaryRun.emit($event)"
                  (OpenDiagnostics)="StageSelected.emit('deploy')">
                </mj-canary-health-widget>
              </mj-card>
            }
            @if (ArchitectDataAvailable) {
              <mj-card class="card intelligence-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
                <mj-eval-architect-queue-widget
                  [Proposals]="ArchitectProposals"
                  (OpenProposal)="ProposalOpened.emit($event)">
                </mj-eval-architect-queue-widget>
              </mj-card>
            }
          </div>
        }

        <!-- Live Activity Section -->
        <mj-card class="live-activity-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
          <div class="section-header">
            @if (RunningTests.length > 0) {
              <span class="live-dot"></span>
              <h3>{{ RunningTests.length }} test{{ RunningTests.length === 1 ? '' : 's' }} running</h3>
            } @else {
              <i class="fa-solid fa-circle-pause live-idle-icon"></i>
              <h3>No tests currently running</h3>
            }
          </div>
          @if (RunningTests.length > 0) {
            <div class="running-tests-list">
              @for (run of RunningTests; track run.id) {
                <div class="running-test-item" (click)="OnViewRunningTest(run)">
                  <div class="running-test-info">
                    <div class="running-test-name">{{ run.testName }}</div>
                    <div class="running-test-step">{{ GetActiveRunStep(run.testId) }}</div>
                  </div>
                  <div class="running-test-meta">
                    <span class="running-elapsed">{{ FormatDuration(run.duration) }}</span>
                    <span class="running-progress-bar">
                      <span class="running-progress-fill" [style.width.%]="GetActiveRunProgress(run.testId)"></span>
                    </span>
                    <span class="running-progress-pct">{{ GetActiveRunProgress(run.testId) }}%</span>
                  </div>
                </div>
              }
            </div>
          }
        </mj-card>

        <!-- Lower Content: 2-column layout -->
        <div class="lower-grid">

          <!-- Left Column: Recent Runs -->
          <mj-card class="card recent-runs-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
            <div class="section-header">
              <h3><i class="fa-solid fa-history"></i> Recent Runs</h3>
            </div>
            <div class="runs-list">
              @for (run of RecentRuns; track run.id) {
                <div class="run-row" (click)="OnOpenRun(run)">
                  <div class="run-row-left">
                    <span class="run-row-name">{{ run.testName }}</span>
                    <span class="run-row-time">{{ FormatTimestamp(run.runDateTime) }}</span>
                  </div>
                  <div class="run-row-right">
                    <app-test-status-badge [status]="run.status"></app-test-status-badge>
                    @if (run.status === 'Running') {
                      <span class="run-in-progress">In progress</span>
                    } @else if (run.score == null) {
                      <span class="run-score-empty">—</span>
                    } @else {
                      <app-score-indicator [score]="run.score" [showBar]="true"></app-score-indicator>
                    }
                    <span class="run-row-duration">{{ FormatDuration(run.duration) }}</span>
                    <app-cost-display [cost]="run.cost"></app-cost-display>
                  </div>
                </div>
              } @empty {
                <mj-empty-state Size="compact" Icon="fa-solid fa-flask-vial"
                  Title="No completed test runs found" />
              }
            </div>
          </mj-card>

          <!-- Right Column: Suite Health + Alerts -->
          <div class="right-column">

            <!-- Suite Health -->
            <mj-card class="card suite-health-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
              <div class="section-header">
                <h3><i class="fa-solid fa-heartbeat"></i> Suite Health</h3>
              </div>
              <div class="suite-health-list">
                @for (suite of SortedSuites; track suite.id) {
                  <div class="suite-health-row">
                    <div class="suite-health-info">
                      <span class="suite-health-name">{{ suite.name }}</span>
                      <span class="suite-health-count">
                        {{ suite.testCount }} {{ suite.testCount === 1 ? 'test' : 'tests' }}
                        @if ((suite.RunCount ?? 0) > 0) {
                          · {{ suite.RunCount }} {{ suite.RunCount === 1 ? 'run' : 'runs' }}
                        }
                      </span>
                    </div>
                    <div class="suite-health-bar-wrapper">
                      @if ((suite.RunCount ?? 0) > 0) {
                        <div class="suite-health-bar">
                          <div
                            class="suite-health-bar-fill"
                            [style.width.%]="suite.passRate"
                            [style.background]="GetPassRateColor(suite.passRate)">
                          </div>
                        </div>
                        <mj-badge class="suite-health-pct" [Tone]="suite.passRate >= 80 ? 'success' : suite.passRate >= 50 ? 'warning' : 'error'" Variant="subtle" Size="xs" Pill>
                          {{ suite.passRate | number:'1.0-0' }}%
                        </mj-badge>
                      } @else {
                        <mj-badge class="suite-health-pct" Tone="neutral" Variant="subtle" Size="xs" Pill>
                          No runs
                        </mj-badge>
                      }
                    </div>
                  </div>
                } @empty {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-layer-group"
                    Title="No test suites found" />
                }
              </div>
            </mj-card>

            <!-- Alerts -->
            <mj-card class="card alerts-card" Level="elevated" Elevation="sm" Padding="none" Gap="none">
              <div class="section-header">
                <h3><i class="fa-solid fa-triangle-exclamation"></i> Alerts</h3>
              </div>
              <div class="alerts-list">
                @for (alert of Alerts; track alert.id) {
                  <div class="alert-row" (click)="OnOpenAlert(alert)">
                    <i class="fa-solid"
                       [class.fa-arrow-trend-down]="alert.reason === 'regression'"
                       [class.fa-circle-exclamation]="alert.reason === 'low-score'"
                       [style.color]="alert.reason === 'regression' ? 'var(--mj-status-error)' : 'var(--mj-status-warning)'">
                    </i>
                    <div class="alert-info">
                      <span class="alert-name">{{ alert.testName }}</span>
                      <span class="alert-reason">
                        @if (alert.reason === 'regression') {
                          Regression detected
                        } @else {
                          Score below 0.5 ({{ alert.score | number:'1.2-2' }})
                        }
                      </span>
                    </div>
                    <mj-badge [Tone]="alert.reason === 'regression' ? 'error' : 'warning'" Variant="subtle" Size="xs" Pill>
                      {{ alert.status }}
                    </mj-badge>
                  </div>
                } @empty {
                  <mj-empty-state Variant="success" Size="compact"
                    Title="No alerts - all tests healthy" />
                }
              </div>
            </mj-card>

          </div>
        </div>
      </div>
    }
    </ng-template>
  `,
  styles: [`
    /* ===== Layout ===== */
    .full-page-loading {
      display: flex;
      justify-content: center;
      align-items: center;
      height: 100%;
      min-height: 400px;
      background: var(--mj-bg-surface-card);
    }

    .dashboard-container {
      padding: 20px;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
    }

    /* ===== Page Header ===== */
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 24px;
    }

    .page-title {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .page-title i { color: var(--mj-brand-primary); }

    .refresh-btn {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      padding: 8px 18px;
      border-radius: 8px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 500;
      transition: background 0.2s ease;
    }

    .refresh-btn:hover:not(:disabled) { background: var(--mj-brand-primary-hover); }
    .refresh-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .refresh-btn i.spinning { animation: spin 1s linear infinite; }

    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* ===== KPI Row ===== */
    .testing-kpi-surface {
      display: block;
      width: 100%;
      min-width: 0;
      container-type: inline-size;
      container-name: testing-kpi;
    }

    .kpi-row {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    .kpi-row mj-stat-tile {
      min-width: 0;
      overflow: hidden;
    }

    :host ::ng-deep .kpi-row .mj-stat-tile-header {
      min-width: 0;
    }

    :host ::ng-deep .kpi-row .mj-stat-tile-badge {
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
    }

    :host ::ng-deep .kpi-row .mj-stat-tile-badge .mj-badge {
      min-width: 0;
      max-width: 100%;
    }

    :host ::ng-deep .kpi-row .mj-stat-tile-badge .mj-badge-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    @container testing-kpi (max-width: 1080px) {
      .kpi-row {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }

    @container testing-kpi (max-width: 680px) {
      .kpi-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @container testing-kpi (max-width: 440px) {
      .kpi-row {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .overview-flywheel {
      display: block;
      margin-bottom: 14px;
    }

    .intelligence-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }

    .intelligence-card {
      padding: 12px;
      min-width: 0;
    }

    @media (max-width: 1100px) {
      .intelligence-grid {
        grid-template-columns: 1fr;
      }
    }

    /* ===== Card Base ===== */
    .card {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      overflow: hidden;
    }

    .section-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .section-header h3 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .section-header h3 i { color: var(--mj-brand-primary); font-size: 13px; }

    /* ===== Live Activity ===== */
    .live-activity-card {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      margin-bottom: 24px;
      overflow: hidden;
    }

    .live-dot {
      width: 10px;
      height: 10px;
      background: var(--mj-status-success);
      border-radius: 50%;
      display: inline-block;
      animation: pulse-dot 1.5s ease-in-out infinite;
    }

    @keyframes pulse-dot {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-status-success) 50%, transparent); }
      50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--mj-status-success) 0%, transparent); }
    }

    .live-idle-icon { color: var(--mj-text-disabled); font-size: 14px; }

    .running-tests-list {
      padding: 0 20px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .running-test-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 14px;
      background: color-mix(in srgb, var(--mj-status-success) 10%, var(--mj-bg-surface));
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--mj-status-success) 25%, var(--mj-bg-surface));
      cursor: pointer;
      transition: background 0.2s;
    }

    .running-test-item:hover {
      background: color-mix(in srgb, var(--mj-status-success) 16%, var(--mj-bg-surface));
    }

    .running-test-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .running-test-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-status-success);
    }

    .running-test-step {
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .running-test-meta {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .running-elapsed {
      font-size: 12px;
      color: var(--mj-status-success);
      font-weight: 500;
    }

    .running-progress-bar {
      width: 80px;
      height: 4px;
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      border-radius: 2px;
      overflow: hidden;
    }

    .running-progress-fill {
      display: block;
      height: 100%;
      background: var(--mj-status-success);
      border-radius: 2px;
      transition: width 0.5s ease;
    }

    .running-progress-pct {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-status-success);
      min-width: 30px;
      text-align: right;
    }

    /* ===== Lower Grid ===== */
    .lower-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 24px;
    }

    .lower-grid > * {
      min-width: 0;
    }

    .right-column {
      display: flex;
      flex-direction: column;
      gap: 24px;
      min-width: 0;
    }

    /* ===== Recent Runs ===== */
    .runs-list {
      max-height: 520px;
      overflow-y: auto;
    }

    .run-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 20px;
      border-bottom: 1px solid var(--mj-bg-surface-card);
      cursor: pointer;
      transition: background 0.15s ease;
    }

    .run-row:hover { background: var(--mj-bg-surface-card); }

    .run-row-left {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
      min-width: 0;
    }

    .run-row-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .run-row-time {
      font-size: 11px;
      color: var(--mj-text-disabled);
    }

    .run-row-right {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-shrink: 0;
    }

    .run-row-duration {
      font-size: 11px;
      color: var(--mj-text-muted);
      min-width: 44px;
      text-align: right;
    }

    /* ===== Suite Health ===== */
    .suite-health-list {
      padding: 8px 0;
      max-height: 260px;
      overflow-y: auto;
    }

    .suite-health-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 20px;
    }

    .suite-health-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
      min-width: 0;
    }

    .suite-health-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .suite-health-count {
      font-size: 11px;
      color: var(--mj-text-disabled);
    }

    .suite-health-bar-wrapper {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .suite-health-bar {
      width: 80px;
      height: 6px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 3px;
      overflow: hidden;
    }

    .suite-health-bar-fill {
      height: 100%;
      border-radius: 3px;
      transition: width 0.3s ease;
    }

    .suite-health-pct {
      font-size: 12px;
      font-weight: 600;
      min-width: 36px;
      text-align: right;
    }

    /* ===== Alerts ===== */
    .alerts-list {
      max-height: 220px;
      overflow-y: auto;
    }

    .alert-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 20px;
      border-bottom: 1px solid var(--mj-bg-surface-card);
      cursor: pointer;
      transition: background 0.15s ease;
    }

    .alert-row:hover { background: color-mix(in srgb, var(--mj-status-error) 8%, var(--mj-bg-surface)); }

    .alert-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
      min-width: 0;
    }

    .alert-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .alert-reason {
      font-size: 11px;
      color: var(--mj-text-disabled);
    }

    /* ===== Responsive ===== */
    @media (max-width: 900px) {
      .lower-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    @media (max-width: 640px) {
      .dashboard-container {
        padding: 16px;
        padding-bottom: 96px;
      }
      .section-header { padding: 14px 16px; }
      .run-row {
        flex-wrap: wrap;
        gap: 8px;
        padding: 10px 14px;
      }
      .run-row-right {
        flex-wrap: wrap;
        gap: 8px;
      }
      .suite-health-row {
        flex-wrap: wrap;
        gap: 8px;
        padding: 8px 14px;
      }
    }
  `]
})
export class TestingDashboardTabComponent implements OnInit, OnDestroy {

  @Input() InitialState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link InitialState}. */
  @Input() set initialState(value: Record<string, unknown> | null) {
    this.InitialState = value;
  }
  /** @deprecated Use {@link InitialState}. */
  get initialState(): Record<string, unknown> | null {
    return this.InitialState;
  }
  /** When true, the inner bespoke .page-header is hidden — the parent shell owns the chrome. */
  @Input() HideToolbar = false;
  /**
   * When true, renders the flywheel bar and 4-card closed-loop intelligence grid.
   * Defaults to false so standalone `<app-testing-dashboard-tab>` hosts never show empty cards or dead controls.
   */
  @Input() ShowWorkbenchIntelligence = false;
  @Input() ArchitectDataAvailable = false;

  public get HasActiveCanary(): boolean {
    return this.ActiveCanaryReport != null && this.ActiveCanaryReport.Status === 'Running';
  }
  @Input() FlywheelMetrics: EvalFlywheelMetrics = {};
  @Input() TopologyExpanded = false;
  @Input() ParetoCandidates: readonly ParetoWidgetCandidate[] = [];
  @Input() ActiveCanaryReport: CanaryReportDTO | null = null;
  @Input() CanaryDenominatorPolicy: CanaryDenominatorPolicy | null = null;
  @Input() ShowCanaryKillSwitch = true;
  @Input() CalibrationSamples: readonly CalibrationQueueItem[] = [];
  @Input() CalibrationDecisionLabel = 'DecisionJudge';
  @Input() CalibrationReferenceLabel = 'LLMJudge';
  @Input() ArchitectProposals: readonly EvalProposal[] = [];
  @Output() StageSelected = new EventEmitter<EvalFlywheelStageKey>();
  @Output() TopologyExpandedChange = new EventEmitter<boolean>();
  @Output() ParetoPointSelected = new EventEmitter<string>();
  @Output() CanaryControlRequested = new EventEmitter<CanaryControlRequestEvent>();
  @Output() PromoteCanaryRun = new EventEmitter<CanaryPromoteRunEvent>();
  @Output() CanaryDenominatorChange = new EventEmitter<CanaryDenominatorPolicy>();
  @Output() ProposalOpened = new EventEmitter<string>();
  @Output() StateChange = new EventEmitter<Record<string, unknown>>();

  /**
   * @deprecated Use {@link StateChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (stateChange) keeps working. Must stay AFTER StateChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() stateChange = this.StateChange;

  private destroy$ = new Subject<void>();

  /** Resolved data for the template */
  IsLoading = false;
  KpiCards: KPICardData[] = [];
  RunningTests: TestRunSummary[] = [];
  RecentRuns: TestRunSummary[] = [];
  SortedSuites: SuiteHierarchyNode[] = [];
  Alerts: TestAlert[] = [];

  private activeRunsMap = new Map<string, ActiveRun>();

  constructor(
    private instrumentationService: TestingInstrumentationService,
    private executionService: TestingExecutionService,
    private testingDialogService: TestingDialogService,
    private cdr: ChangeDetectorRef
  ) {}

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async ngOnInit(): Promise<void> {
    await TestEngineBase.Instance.Config(false);
    this.subscribeToStreams();
    this.instrumentationService.refresh();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ---------------------------------------------------------------------------
  // Public methods (PascalCase)
  // ---------------------------------------------------------------------------

  OnRefresh(): void {
    this.instrumentationService.refresh();
  }

  OnViewRunningTest(run: TestRunSummary): void {
    this.testingDialogService.OpenTestMonitor(run.testId);
  }

  GetActiveRunProgress(testId: string): number {
    return this.activeRunsMap.get(testId)?.Progress ?? 0;
  }

  GetActiveRunStep(testId: string): string {
    const step = this.activeRunsMap.get(testId)?.CurrentStep ?? '';
    // Hide raw internal step identifiers (e.g. "driver_log", "loading_test")
    if (step.includes('_')) return '';
    return step;
  }

  OnOpenRun(run: TestRunSummary): void {
    SharedService.Instance.OpenEntityRecord(
      'MJ: Test Runs',
      CompositeKey.FromID(run.id)
    );
  }

  OnOpenAlert(alert: TestAlert): void {
    SharedService.Instance.OpenEntityRecord(
      'MJ: Test Runs',
      CompositeKey.FromID(alert.id)
    );
  }

  FormatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  FormatTimestamp(date: Date): string {
    if (!date) return '';
    const d = date instanceof Date ? date : new Date(date);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return d.toLocaleDateString();
  }

  FormatCost(cost: number): string {
    return `$${cost.toFixed(4)}`;
  }

  GetPassRateColor(rate: number): string {
    if (rate >= 90) return 'var(--mj-status-success)';
    if (rate >= 70) return 'var(--mj-status-warning)';
    return 'var(--mj-status-error)';
  }

  // ---------------------------------------------------------------------------
  // Private helpers (camelCase)
  // ---------------------------------------------------------------------------

  private subscribeToStreams(): void {
    this.subscribeLoading();
    this.subscribeKpis();
    this.subscribeTestRuns();
    this.subscribeSuites();
    this.subscribeActiveRuns();
  }

  private subscribeActiveRuns(): void {
    this.executionService.ActiveRuns$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(runs => {
      this.activeRunsMap.clear();
      for (const run of runs) {
        this.activeRunsMap.set(run.TestId, run);
      }
      this.cdr.markForCheck();
    });
  }

  private subscribeLoading(): void {
    this.instrumentationService.isLoading$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(loading => {
      this.IsLoading = loading;
      this.cdr.markForCheck();
    });
  }

  private subscribeKpis(): void {
    this.instrumentationService.kpis$.pipe(
      takeUntil(this.destroy$),
      map(kpis => this.buildKpiCards(kpis))
    ).subscribe(cards => {
      this.KpiCards = cards;
      this.cdr.markForCheck();
    });
  }

  private subscribeTestRuns(): void {
    this.instrumentationService.testRuns$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(runs => {
      this.RunningTests = runs.filter(r => r.status === 'Running');
      this.RecentRuns = runs
        .filter(r => r.status !== 'Running')
        .slice(0, 15);
      this.Alerts = this.buildAlerts(runs);
      this.cdr.markForCheck();
    });
  }

  private subscribeSuites(): void {
    this.instrumentationService.suiteHierarchy$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(suites => {
      this.SortedSuites = this.flattenAndSort(suites);
      this.cdr.markForCheck();
    });
  }

  public GetKpiIconName(kpi: KPICardData): string {
    switch (kpi.icon) {
      case 'fa-vial':
        return 'layers';
      case 'fa-check-circle':
        return kpi.color === 'danger' ? 'alert-triangle' : 'check';
      case 'fa-dollar-sign':
        return 'dollar';
      case 'fa-clock':
        return 'clock';
      case 'fa-clipboard-check':
        return 'clipboard';
      default:
        return kpi.color === 'danger' ? 'alert-triangle' : 'activity';
    }
  }

  private buildKpiCards(kpis: TestingDashboardKPIs): KPICardData[] {
    const trendDir = kpis.PassRateTrend > 0
      ? 'up' as const
      : kpis.PassRateTrend < 0
        ? 'down' as const
        : 'stable' as const;

    return [
      {
        title: 'Active Tests',
        value: kpis.TotalTestsActive,
        icon: 'fa-vial',
        color: 'primary',
        subtitle: `${kpis.TotalTestRuns} runs this period`
      },
      {
        title: 'Pass Rate',
        value: `${kpis.PassRateThisMonth.toFixed(1)}%`,
        icon: 'fa-check-circle',
        color: kpis.PassRateThisMonth >= 90 ? 'success' : kpis.PassRateThisMonth >= 75 ? 'warning' : 'danger',
        trend: kpis.PassRateTrend !== 0 ? {
          direction: trendDir,
          percentage: Math.abs(Math.round(kpis.PassRateTrend * 10) / 10),
          period: 'vs previous period'
        } : undefined
      },
      {
        title: 'Total Cost',
        value: `$${kpis.TotalCostThisMonth.toFixed(2)}`,
        icon: 'fa-dollar-sign',
        color: 'info',
        subtitle: 'This period'
      },
      {
        title: 'Avg Duration',
        value: this.FormatDuration(kpis.AverageDuration),
        icon: 'fa-clock',
        color: 'info',
        subtitle: 'Per test run'
      },
      {
        title: 'Pending Review',
        value: kpis.TestsPendingReview,
        icon: 'fa-clipboard-check',
        color: kpis.TestsPendingReview > 10 ? 'warning' : kpis.TestsPendingReview > 0 ? 'info' : 'success',
        subtitle: 'Tests need feedback'
      }
    ];
  }

  private buildAlerts(runs: TestRunSummary[]): TestAlert[] {
    const alerts: TestAlert[] = [];

    // Group runs by test name to detect regressions
    const byTest = new Map<string, TestRunSummary[]>();
    for (const run of runs) {
      const existing = byTest.get(run.testName);
      if (existing) {
        existing.push(run);
      } else {
        byTest.set(run.testName, [run]);
      }
    }

    this.detectRegressions(byTest, alerts);
    this.detectLowScores(runs, alerts);

    return alerts.slice(0, 20);
  }

  /** Find tests that previously passed but now fail */
  private detectRegressions(
    byTest: Map<string, TestRunSummary[]>,
    alerts: TestAlert[]
  ): void {
    const seenIds = new Set<string>();

    byTest.forEach((testRuns, testName) => {
      if (testRuns.length < 2) return;

      // Sort by date descending
      const sorted = [...testRuns].sort(
        (a, b) => b.runDateTime.getTime() - a.runDateTime.getTime()
      );

      const latest = sorted[0];
      const previous = sorted[1];

      if (
        (latest.status === 'Failed' || latest.status === 'Error') &&
        previous.status === 'Passed' &&
        !seenIds.has(latest.id)
      ) {
        seenIds.add(latest.id);
        alerts.push({
          id: latest.id,
          testName,
          reason: 'regression',
          score: latest.score ?? null,
          status: latest.status,
          runDateTime: latest.runDateTime
        });
      }
    });
  }

  /** Flag tests with scores below 0.5 */
  private detectLowScores(runs: TestRunSummary[], alerts: TestAlert[]): void {
    const alertIds = new Set(alerts.map(a => a.id));

    for (const run of runs) {
      if (run.score != null && run.score < 0.5 && run.status !== 'Running' && !alertIds.has(run.id)) {
        alerts.push({
          id: run.id,
          testName: run.testName,
          reason: 'low-score',
          score: run.score,
          status: run.status,
          runDateTime: run.runDateTime
        });
      }
    }
  }

  /** Flatten suite hierarchy and sort by worst health first */
  private flattenAndSort(nodes: SuiteHierarchyNode[]): SuiteHierarchyNode[] {
    const flat: SuiteHierarchyNode[] = [];
    this.collectNodes(nodes, flat);
    return flat.sort((a, b) => {
      const aHasRuns = (a.RunCount ?? 0) > 0 ? 1 : 0;
      const bHasRuns = (b.RunCount ?? 0) > 0 ? 1 : 0;
      if (aHasRuns !== bHasRuns) {
        return bHasRuns - aHasRuns;
      }
      if (aHasRuns === 1) {
        const runDiff = (b.RunCount ?? 0) - (a.RunCount ?? 0);
        if (runDiff !== 0) {
          return runDiff;
        }
        return a.passRate - b.passRate;
      }
      if (b.testCount !== a.testCount) {
        return b.testCount - a.testCount;
      }
      return a.name.localeCompare(b.name);
    });
  }

  private collectNodes(nodes: SuiteHierarchyNode[], out: SuiteHierarchyNode[]): void {
    for (const node of nodes) {
      out.push(node);
      if (node.children.length > 0) {
        this.collectNodes(node.children, out);
      }
    }
  }
}
