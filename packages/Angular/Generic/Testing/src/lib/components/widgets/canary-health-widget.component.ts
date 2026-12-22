/**
 * @fileoverview Standalone L1/L2 `<mj-canary-health-widget>` dashboard card for live AI canaries.
 *
 * Zero `@angular/router` imports, semantic `--mj-*` tokens only, `mjButton` controls,
 * multi-provider safe via `BaseAngularComponent.Provider`, and persists denominator toggle
 * strictly through `UserInfoEngine.Instance` via `CanaryPreferencesService`.
 */

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  type CanaryControlRequestEvent,
  type CanaryDenominatorPolicy,
  type CanaryGoalComparisonDTO,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
  type CanaryVariantGoalStatsDTO,
} from '../../models/canary-stats';
import { CanaryPreferencesService } from '../../services/canary-preferences.service';

@Component({
  standalone: true,
  selector: 'mj-canary-health-widget',
  imports: [MJButtonDirective, SharedGenericModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="canary-health-card" [class.canary-health-card--srm]="Report?.SRM?.AlertTriggered">
      <header class="chw-header">
        <div class="chw-title-group">
          <i class="fa-solid fa-heart-pulse chw-icon"></i>
          <div class="chw-heading">
            <h3 class="chw-title">{{ Report?.Name || 'Live AI Canary' }}</h3>
            @if (Report) {
              <span class="chw-slug">{{ Report.Slug }}</span>
            }
          </div>
        </div>
        @if (Report) {
          <span
            class="chw-badge"
            [class.chw-badge--success]="Report.Status === 'Running'"
            [class.chw-badge--warning]="Report.Status === 'Paused'"
            [class.chw-badge--error]="Report.Status === 'Killed'">
            {{ Report.Status }}
          </span>
        }
      </header>

      @if (Loading) {
        <div class="chw-state">
          <mj-loading Text="Loading canary telemetry..." Size="small"></mj-loading>
        </div>
      } @else if (ErrorMessage) {
        <div class="chw-state chw-state--error" role="alert">{{ ErrorMessage }}</div>
      } @else if (!Report) {
        <div class="chw-state">No canary report loaded.</div>
      } @else {
        <div class="chw-policy-row">
          <span class="chw-policy-label">Denominator</span>
          <div class="chw-policy-group">
            <button
              mjButton
              size="sm"
              [variant]="ActivePolicy === 'Evaluated Only' ? 'primary' : 'outline'"
              (click)="SetDenominatorPolicy('Evaluated Only')">
              Evaluated
            </button>
            <button
              mjButton
              size="sm"
              [variant]="ActivePolicy === 'Full Cohort' ? 'primary' : 'outline'"
              (click)="SetDenominatorPolicy('Full Cohort')">
              Full Cohort
            </button>
          </div>
        </div>

        @if (Report.SRM.AlertTriggered) {
          <div class="chw-srm-banner" role="status">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>
              SRM Alert: χ² = {{ Report.SRM.ChiSquare.toFixed(2) }}, p = {{ FormatPValue(Report.SRM.PValue) }}
            </span>
          </div>
        }

        <div class="chw-metrics">
          <div class="chw-metric">
            <span class="chw-metric-label">P(B &gt; A)</span>
            <strong class="chw-metric-val">{{ FormatPercent(ChallengerStat?.BayesianProbBeatBest ?? null) }}</strong>
            <span class="chw-metric-sub">p = {{ FormatPValue(ChallengerStat?.FrequentistPValue ?? null) }}</span>
          </div>
          <div class="chw-metric">
            <span class="chw-metric-label">WorkQueue Lag</span>
            <strong class="chw-metric-val">{{ PendingLag }}</strong>
            <span class="chw-metric-sub">{{ Report.WorkQueueLag.ScoredCount }} scored</span>
          </div>
          <div class="chw-metric">
            <span class="chw-metric-label">Loss / Actionable</span>
            <strong class="chw-metric-val">{{ Report.LosingRuns.length }}</strong>
            <span class="chw-metric-sub">{{ Report.ExcludedSharedConversationCount }} excl.</span>
          </div>
        </div>

        <footer class="chw-footer">
          @if (ShowKillSwitch && (Report.Status === 'Draft' || Report.Status === 'Scheduled')) {
            <button
              mjButton
              size="sm"
              variant="primary"
              data-testid="canary-activate-btn"
              (click)="RequestControl('Activate')">
              <i class="fa-solid fa-play"></i>
              Activate
            </button>
          } @else if (ShowKillSwitch && Report.Status === 'Running') {
            <button
              mjButton
              size="sm"
              variant="danger"
              data-testid="canary-pause-btn"
              (click)="RequestControl('Pause')">
              <i class="fa-solid fa-power-off"></i>
              Pause
            </button>
          } @else if (ShowKillSwitch && Report.Status === 'Paused') {
            <button
              mjButton
              size="sm"
              variant="success"
              data-testid="canary-resume-btn"
              (click)="RequestControl('Resume')">
              <i class="fa-solid fa-play"></i>
              Resume
            </button>
          }
          <button
            mjButton
            size="sm"
            variant="secondary"
            (click)="OpenDiagnostics.emit(Report.SplitTestID)">
            <i class="fa-solid fa-microscope"></i>
            Diagnostics
          </button>
          @if (FirstLosingRun) {
            <button
              mjButton
              size="sm"
              variant="primary"
              (click)="PromoteFirstLoss()">
              <i class="fa-solid fa-plus"></i>
              Promote Loss
            </button>
          }
        </footer>
      }
    </section>
  `,
  styles: [`
    .canary-health-card {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 16px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }
    .canary-health-card--srm {
      border-color: var(--mj-status-warning-border);
    }
    .chw-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .chw-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .chw-icon {
      color: var(--mj-brand-primary);
      font-size: 16px;
    }
    .chw-heading {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .chw-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }
    .chw-slug {
      font-size: 11px;
      color: var(--mj-text-muted);
    }
    .chw-badge {
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
    .chw-badge--success {
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      border-color: var(--mj-status-success-border);
    }
    .chw-badge--warning {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border-color: var(--mj-status-warning-border);
    }
    .chw-badge--error {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
      border-color: var(--mj-status-error-border);
    }
    .chw-policy-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chw-policy-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      color: var(--mj-text-muted);
    }
    .chw-policy-group {
      display: flex;
      gap: 6px;
    }
    .chw-srm-banner {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      font-size: 12px;
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border: 1px solid var(--mj-status-warning-border);
    }
    .chw-metrics {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    .chw-metric {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 10px;
      border-radius: 8px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-subtle);
    }
    .chw-metric-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      color: var(--mj-text-muted);
    }
    .chw-metric-val {
      font-size: 18px;
      font-variant-numeric: tabular-nums;
      color: var(--mj-text-primary);
    }
    .chw-metric-sub {
      font-size: 11px;
      color: var(--mj-text-secondary);
    }
    .chw-state {
      padding: 14px;
      font-size: 12px;
      color: var(--mj-text-muted);
      text-align: center;
    }
    .chw-state--error {
      color: var(--mj-status-error-text);
    }
    .chw-footer {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 6px;
      border-top: 1px solid var(--mj-border-subtle);
    }
  `],
})
export class CanaryHealthWidgetComponent extends BaseAngularComponent implements OnInit {
  private readonly prefsService = inject(CanaryPreferencesService);
  private readonly cdr = inject(ChangeDetectorRef);

  private _report: CanaryReportDTO | null = null;
  private _reportOverride = false;
  private _splitTestId: string | null = null;
  private _denominatorPolicy: CanaryDenominatorPolicy | null = null;
  private _initialized = false;
  private _loadSequence = 0;

  @Input()
  public set SplitTestId(value: string | null) {
    const changed = value !== this._splitTestId;
    this._splitTestId = value;
    if (changed) {
      this._loadSequence += 1;
      if (this._initialized || (!this._reportOverride && this._report !== null)) {
        if (!this._reportOverride || this._report?.SplitTestID !== value) {
          this._report = null;
          this._reportOverride = false;
        }
        this.ErrorMessage = null;
        this.Loading = false;
      }
      if (this._initialized && value && !this._reportOverride) {
        void this.LoadReport();
      }
    }
    this.cdr.markForCheck();
  }
  public get SplitTestId(): string | null {
    return this._splitTestId;
  }

  @Input()
  public set Report(value: CanaryReportDTO | null) {
    this._report = value;
    this._reportOverride = value !== null;
    this.cdr.markForCheck();
  }
  public get Report(): CanaryReportDTO | null {
    return this._report;
  }

  @Input()
  public set DenominatorPolicy(value: CanaryDenominatorPolicy | null) {
    this._denominatorPolicy = value;
    this.cdr.markForCheck();
  }
  public get DenominatorPolicy(): CanaryDenominatorPolicy | null {
    return this._denominatorPolicy;
  }

  @Input() public ShowKillSwitch = true;
  @Input() public Loading = false;
  @Input() public ErrorMessage: string | null = null;

  @Output() public readonly DenominatorPolicyChange = new EventEmitter<CanaryDenominatorPolicy>();
  @Output() public readonly OpenDiagnostics = new EventEmitter<string>();
  @Output() public readonly KillSwitchRequested = new EventEmitter<CanaryControlRequestEvent>();
  @Output() public readonly PromoteRun = new EventEmitter<CanaryPromoteRunEvent>();

  public ngOnInit(): void {
    this._initialized = true;
    const prefs = this.prefsService.Load();
    if (!this._denominatorPolicy) {
      this._denominatorPolicy = prefs.DenominatorPolicy;
    }
    if (this._splitTestId && !this._reportOverride && !this._report) {
      void this.LoadReport();
    }
  }

  /**
   * Loads `Testing.GetCanaryReport` through `this.ProviderToUse` when embedded with `SplitTestId`
   * (drop-in widget contract per `PARITY_AUDIT.md` §4). No-op when `SplitTestId` is unset.
   * Discards stale responses whose request sequence or `SplitTestId` is no longer current.
   */
  public async LoadReport(): Promise<void> {
    const requestedId = this._splitTestId;
    if (!requestedId) {
      return;
    }
    const seq = ++this._loadSequence;
    const provider = this.ProviderToUse as Partial<IRemoteOperationProvider> | null | undefined;
    if (!provider || typeof provider.RouteOperation !== 'function') {
      if (seq === this._loadSequence && this._splitTestId === requestedId) {
        this.ErrorMessage = 'Provider does not support remote operations (Testing.GetCanaryReport).';
        this.Loading = false;
        this.cdr.markForCheck();
      }
      return;
    }
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const result = await provider.RouteOperation<
        { SplitTestID: string; DenominatorPolicy: CanaryDenominatorPolicy },
        CanaryReportDTO
      >(
        'Testing.GetCanaryReport',
        { SplitTestID: requestedId, DenominatorPolicy: this.ActivePolicy },
        { provider: this.ProviderToUse },
      );
      if (seq !== this._loadSequence || this._splitTestId !== requestedId) {
        return;
      }
      if (result.Success && result.Output) {
        this._report = result.Output;
      } else {
        this.ErrorMessage = result.ErrorMessage ?? 'Failed to load live canary report.';
      }
    } catch (err) {
      if (seq !== this._loadSequence || this._splitTestId !== requestedId) {
        return;
      }
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this._loadSequence && this._splitTestId === requestedId) {
        this.Loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public get ActivePolicy(): CanaryDenominatorPolicy {
    return this._denominatorPolicy ?? this.Report?.DenominatorPolicy ?? 'Evaluated Only';
  }

  public get PrimaryGoal(): CanaryGoalComparisonDTO | null {
    const goals = this.Report?.Goals ?? [];
    if (goals.length === 0) return null;
    return goals.find((g) => g.GoalRole === 'Primary') ?? goals[0];
  }

  public get ChallengerStat(): CanaryVariantGoalStatsDTO | null {
    const goal = this.PrimaryGoal;
    if (!goal) return null;
    const stats = this.ActivePolicy === 'Evaluated Only' ? goal.EvaluatedStats : goal.FullCohortStats;
    const controlId = this.Report?.Variants.find((v) => v.IsControl)?.VariantID?.toLowerCase();
    return stats.find((s) => s.VariantID.toLowerCase() !== controlId) ?? stats[0] ?? null;
  }

  public get PendingLag(): number {
    if (!this.Report) return 0;
    return this.Report.WorkQueueLag.PendingCount + this.Report.WorkQueueLag.RunningCount;
  }

  public get FirstLosingRun() {
    return this.Report?.LosingRuns?.[0] ?? null;
  }

  public SetDenominatorPolicy(policy: CanaryDenominatorPolicy): void {
    this._denominatorPolicy = policy;
    this.prefsService.Update({ DenominatorPolicy: policy });
    this.DenominatorPolicyChange.emit(policy);
    if (this._splitTestId && !this._reportOverride) {
      void this.LoadReport();
    }
    this.cdr.markForCheck();
  }

  public RequestControl(action: CanaryControlRequestEvent['Action']): void {
    if (!this.Report) return;
    const event: CanaryControlRequestEvent = { SplitTestID: this.Report.SplitTestID, Action: action };
    this.KillSwitchRequested.emit(event);
    if (this.KillSwitchRequested.observed === false && this._splitTestId && !this._reportOverride) {
      void this.executeControlCanary(action);
    }
  }

  private async executeControlCanary(action: CanaryControlRequestEvent['Action']): Promise<void> {
    if (!this._splitTestId) return;
    const provider = this.ProviderToUse as Partial<IRemoteOperationProvider> | null | undefined;
    if (!provider || typeof provider.RouteOperation !== 'function') {
      return;
    }
    try {
      const result = await provider.RouteOperation<{ SplitTestID: string; Action: CanaryControlRequestEvent['Action'] }, unknown>(
        'Testing.ControlCanary',
        { SplitTestID: this._splitTestId, Action: action },
        { provider: this.ProviderToUse },
      );
      if (result.Success) {
        await this.LoadReport();
      } else {
        this.ErrorMessage = result.ErrorMessage ?? `Failed to ${action} canary.`;
        this.cdr.markForCheck();
      }
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
      this.cdr.markForCheck();
    }
  }

  public PromoteFirstLoss(): void {
    const lr = this.FirstLosingRun;
    if (!this.Report || !lr) return;
    const runEntity = lr.AgentRunID
      ? 'MJ: AI Agent Runs'
      : lr.PromptRunID
        ? 'MJ: AI Prompt Runs'
        : null;
    this.PromoteRun.emit({
      SplitTestID: this.Report.SplitTestID,
      ObservationID: lr.ObservationID,
      RunID: lr.AgentRunID ?? lr.PromptRunID ?? lr.ObservationID,
      RunEntity: runEntity,
      VariantKey: lr.VariantKey,
      Score: lr.Score,
      ErrorCode: lr.ErrorCode,
      Summary: lr.Summary,
      Origin: 'CanaryLoss',
    });
  }

  public FormatPercent(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return '—';
    return `${(value * 100).toFixed(1)}%`;
  }

  public FormatPValue(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return '—';
    return value < 0.001 ? '<0.001' : value.toFixed(3);
  }
}
