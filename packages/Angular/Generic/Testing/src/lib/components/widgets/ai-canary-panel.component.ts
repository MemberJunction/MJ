/**
 * @fileoverview Standalone L2 `<mj-ai-canary-panel>` component displaying live AI canary
 * health, `EvaluatedDenominator` vs `Full Cohort` statistical comparisons, pre-sampling
 * SRM diagnostics, WorkQueue lag, variant telemetry cards, and the losing-run → `MJ: Tests`
 * promotion hook.
 *
 * Strictly zero `@angular/router` imports, semantic `--mj-*` tokens only, `mjButton`
 * controls, multi-provider safe via `BaseAngularComponent.Provider`, and persists all UI
 * preferences via `UserInfoEngine.Instance` (`CanaryPreferencesService`).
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
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  type CanaryControlRequestEvent,
  type CanaryDenominatorPolicy,
  type CanaryGoalComparisonDTO,
  type CanaryLosingRunDTO,
  type CanaryPromoteRunEvent,
  type CanaryReportDTO,
  type CanaryVariantGoalStatsDTO,
  type CanaryVariantSummaryDTO,
} from '../../models/canary-stats';
import { CanaryPreferencesService } from '../../services/canary-preferences.service';

@Component({
  standalone: true,
  selector: 'mj-ai-canary-panel',
  imports: [MJButtonDirective, SharedGenericModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="canary-panel">
      @if (Loading) {
        <div class="cp-empty">
          <mj-loading Text="Loading live canary report..." Size="small"></mj-loading>
        </div>
      } @else if (ErrorMessage) {
        <div class="cp-empty cp-empty--error" role="alert">{{ ErrorMessage }}</div>
      } @else if (!Report) {
        <div class="cp-empty">Select a live AI canary experiment to inspect telemetry.</div>
      } @else {
        <header class="cp-header">
          <div class="cp-title-block">
            <h2 class="cp-title">
              <i class="fa-solid fa-heart-pulse cp-title-icon"></i>
              {{ Report.Name }}
            </h2>
            <p class="cp-subtitle">
              Eligibility Run:
              <span
                class="cp-elig-ref"
                [attr.title]="'Eligibility Suite Run ID: ' + Report.EligibilitySuiteRunID">
                {{ EligibilitySuiteRunLabel || 'Linked Suite Run' }}
              </span>
              <button
                type="button"
                class="cp-copy-id-btn"
                [attr.title]="CopiedEligibilityId ? 'Copied Suite Run ID' : 'Copy Suite Run ID'"
                [attr.aria-label]="'Copy Eligibility Suite Run ID'"
                (click)="CopyEligibilityRunId()">
                <i class="fa-solid" [class.fa-check]="CopiedEligibilityId" [class.fa-copy]="!CopiedEligibilityId" aria-hidden="true"></i>
              </button>
              · Stickiness: <code>{{ Report.StickinessScope }}</code> ·
              {{ Report.ExcludedSharedConversationCount }} shared conversations excluded
            </p>
          </div>
          <div class="cp-header-actions">
            <span
              class="cp-status-badge"
              [class.cp-status-badge--ok]="Report.Status === 'Running'"
              [class.cp-status-badge--warn]="Report.Status === 'Paused'"
              [class.cp-status-badge--err]="Report.Status === 'Killed'">
              <i class="fa-solid" [class.fa-shield]="Report.Status === 'Running'" [class.fa-ban]="Report.Status !== 'Running'"></i>
              {{ Report.Status === 'Running' ? 'Kill-Switch Armed (BypassCache: true)' : Report.Status }}
            </span>
            @if (Report.Status === 'Draft' || Report.Status === 'Scheduled') {
              <button mjButton size="sm" variant="primary" data-testid="canary-panel-activate-btn" (click)="EmitControl('Activate')">
                <i class="fa-solid fa-play"></i>
                Activate Canary
              </button>
            } @else if (Report.Status === 'Running') {
              <button mjButton size="sm" variant="danger" data-testid="canary-panel-pause-btn" (click)="EmitControl('Pause')">
                <i class="fa-solid fa-power-off"></i>
                Pause &amp; Fallback
              </button>
            } @else if (Report.Status === 'Paused') {
              <button mjButton size="sm" variant="success" data-testid="canary-panel-resume-btn" (click)="EmitControl('Resume')">
                <i class="fa-solid fa-play"></i>
                Resume Canary
              </button>
            }
          </div>
        </header>

        @if (Report.SRM.AlertTriggered) {
          <div class="cp-srm-alert" role="status">
            <div class="cp-srm-text">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <span>
                <strong>Pre-Sampling SRM Alert:</strong>
                χ² = {{ Report.SRM.ChiSquare.toFixed(2) }}, p = {{ FormatPValue(Report.SRM.PValue) }}
                (df = {{ Report.SRM.DegreesOfFreedom }}, total = {{ Report.SRM.TotalObserved }}).
              </span>
            </div>
            <button mjButton size="sm" variant="secondary" (click)="InspectSRM.emit(Report.SplitTestID)">
              <i class="fa-solid fa-microscope"></i>
              Inspect SRM
            </button>
          </div>
        }

        <div class="cp-toolbar">
          <div class="cp-policy-toggle">
            <span class="cp-toolbar-label">Denominator Policy:</span>
            <button
              mjButton
              size="sm"
              [variant]="ActivePolicy === 'Evaluated Only' ? 'primary' : 'outline'"
              (click)="SetDenominatorPolicy('Evaluated Only')">
              Evaluated (WorkQueue Scored)
            </button>
            <button
              mjButton
              size="sm"
              [variant]="ActivePolicy === 'Full Cohort' ? 'primary' : 'outline'"
              (click)="SetDenominatorPolicy('Full Cohort')">
              Full Cohort (All Exposed)
            </button>
          </div>

          @if (Report.Goals.length > 1) {
            <div class="cp-goal-picker">
              <span class="cp-toolbar-label">Goal:</span>
              @for (goal of Report.Goals; track goal.GoalID) {
                <button
                  mjButton
                  size="sm"
                  [variant]="ActiveGoal?.GoalID === goal.GoalID ? 'primary' : 'flat'"
                  (click)="SelectGoal(goal.GoalID)">
                  {{ goal.GoalName }}
                </button>
              }
            </div>
          }
        </div>

        <section class="cp-kpi-grid">
          <div class="cp-kpi">
            <span class="cp-kpi-label">Posterior P(B &gt; A)</span>
            <strong class="cp-kpi-value cp-kpi-value--ok">{{ FormatPercent(ChallengerStat?.BayesianProbBeatBest ?? null) }}</strong>
            <span class="cp-kpi-sub">
              Expected loss: {{ FormatNumber(ChallengerStat?.ExpectedLoss ?? null, 4) }} ·
              p = {{ FormatPValue(ChallengerStat?.FrequentistPValue ?? null) }}
            </span>
          </div>
          <div class="cp-kpi">
            <span class="cp-kpi-label">{{ ActivePolicy === 'Evaluated Only' ? 'Evaluated Lift' : 'Full Cohort Lift' }}</span>
            <strong class="cp-kpi-value">{{ FormatLift() }}</strong>
            <span class="cp-kpi-sub"><code>{{ ActivePolicy }}</code></span>
          </div>
          <div class="cp-kpi">
            <span class="cp-kpi-label">WorkQueue Lag</span>
            <strong class="cp-kpi-value">{{ PendingWorkQueueCount }}</strong>
            <span class="cp-kpi-sub">
              {{ Report.WorkQueueLag.ScoredCount }} scored · {{ Report.WorkQueueLag.FailedCount }} failed
            </span>
          </div>
          <div class="cp-kpi">
            <span class="cp-kpi-label">Cost / 1k Runs (B)</span>
            <strong class="cp-kpi-value">{{ FormatCurrency(ChallengerVariant?.CostPer1kUSD ?? null) }}</strong>
            <span class="cp-kpi-sub">vs {{ FormatCurrency(ControlVariant?.CostPer1kUSD ?? null) }} baseline</span>
          </div>
        </section>

        <section class="cp-variant-grid">
          @for (variant of Report.Variants; track variant.VariantID) {
            <article class="cp-variant-card" [class.cp-variant-card--challenger]="!variant.IsControl">
              <header class="cp-variant-header">
                <h3 class="cp-variant-title">{{ variant.Name }}</h3>
                <span class="cp-weight-pill">{{ variant.TrafficWeight }}% Traffic</span>
              </header>
              <div class="cp-score-row">
                <span class="cp-score-label">{{ ActivePolicy === 'Evaluated Only' ? 'Evaluated Score' : 'Full Cohort Score' }}</span>
                <strong class="cp-score-value">{{ FormatPercent(StatForVariant(variant.VariantID)?.ConversionRate ?? null) }}</strong>
              </div>
              <div class="cp-bar-track">
                <div
                  class="cp-bar-fill"
                  [class.cp-bar-fill--challenger]="!variant.IsControl"
                  [style.width.%]="(StatForVariant(variant.VariantID)?.ConversionRate ?? 0) * 100">
                </div>
              </div>
              <div class="cp-variant-stats">
                <div>
                  <span class="cp-stat-label">Assigned / Eval</span>
                  <strong>{{ variant.AssignedCount }} / {{ EvaluatedCountForVariant(variant) }}</strong>
                  ({{ FormatCoverage(variant) }})
                </div>
                <div>
                  <span class="cp-stat-label">p50 / p95</span>
                  <strong>{{ FormatLatency(variant.P50LatencyMS) }} / {{ FormatLatency(variant.P95LatencyMS) }}</strong>
                </div>
                <div>
                  <span class="cp-stat-label">Error Rate</span>
                  <strong>{{ variant.ErrorRatePct.toFixed(1) }}%</strong>
                </div>
              </div>
            </article>
          }
        </section>

        <section class="cp-losing-card">
          <header class="cp-losing-header">
            <h3 class="cp-losing-title">
              <i class="fa-solid fa-arrow-turn-down"></i>
              Losing Live Runs → Promote to <code>MJ: Tests</code>
            </h3>
            <span class="cp-status-badge cp-status-badge--err">{{ Report.LosingRuns.length }} Actionable</span>
          </header>

          @if (Report.LosingRuns.length === 0) {
            <div class="cp-empty">No losing runs recorded yet on this canary.</div>
          } @else {
            <div class="cp-table-wrap">
              <table class="cp-table">
                <thead>
                  <tr>
                    <th>Live Run</th>
                    <th>Variant</th>
                    <th class="cp-num">Score</th>
                    <th>Loop Back</th>
                  </tr>
                </thead>
                <tbody>
                  @for (run of Report.LosingRuns; track run.ObservationID) {
                    <tr>
                      <td>
                        <code>{{ run.AgentRunID || run.PromptRunID || run.ObservationID }}</code>
                        <div class="cp-run-summary">{{ run.Summary }}</div>
                      </td>
                      <td><span class="cp-weight-pill">{{ run.VariantKey }}</span></td>
                      <td class="cp-num cp-loss-score">{{ run.Score !== null ? run.Score.toFixed(2) : '—' }}</td>
                      <td>
                        <button
                          mjButton
                          size="sm"
                          variant="primary"
                          (click)="EmitPromote(run)">
                          <i class="fa-solid fa-plus"></i>
                          Promote → Test
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>
      }
    </div>
  `,
  styles: [`
    .canary-panel {
      display: flex;
      flex-direction: column;
      gap: 14px;
      color: var(--mj-text-primary);
    }
    .cp-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .cp-title-block {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .cp-title {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .cp-title-icon {
      color: var(--mj-brand-primary);
    }
    .cp-subtitle {
      margin: 0;
      font-size: 12px;
      color: var(--mj-text-muted);
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
    }
    .cp-elig-ref {
      font-weight: 600;
      color: var(--mj-text-secondary);
      border-bottom: 1px dotted var(--mj-border-strong);
      cursor: help;
    }
    .cp-copy-id-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 2px 4px;
      border: 1px solid transparent;
      border-radius: 4px;
      background: transparent;
      color: var(--mj-text-muted);
      font-size: 11px;
      cursor: pointer;
    }
    .cp-copy-id-btn:hover {
      color: var(--mj-text-primary);
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-subtle);
    }
    .cp-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cp-status-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
    .cp-status-badge--ok {
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      border-color: var(--mj-status-success-border);
    }
    .cp-status-badge--warn {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border-color: var(--mj-status-warning-border);
    }
    .cp-status-badge--err {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
      border-color: var(--mj-status-error-border);
    }
    .cp-srm-alert {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-radius: 8px;
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border: 1px solid var(--mj-status-warning-border);
    }
    .cp-srm-text {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
    }
    .cp-toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .cp-policy-toggle,
    .cp-goal-picker {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cp-toolbar-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      color: var(--mj-text-muted);
    }
    .cp-kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }
    .cp-kpi {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .cp-kpi-label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      color: var(--mj-text-muted);
    }
    .cp-kpi-value {
      font-size: 22px;
      font-variant-numeric: tabular-nums;
      color: var(--mj-text-primary);
    }
    .cp-kpi-value--ok {
      color: var(--mj-status-success-text);
    }
    .cp-kpi-sub {
      font-size: 11px;
      color: var(--mj-text-secondary);
    }
    .cp-variant-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .cp-variant-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 14px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .cp-variant-card--challenger {
      border-color: var(--mj-brand-primary);
    }
    .cp-variant-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .cp-variant-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
    }
    .cp-weight-pill {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-subtle);
    }
    .cp-score-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
    }
    .cp-score-label {
      font-size: 12px;
      color: var(--mj-text-muted);
    }
    .cp-score-value {
      font-size: 22px;
      font-variant-numeric: tabular-nums;
    }
    .cp-bar-track {
      height: 10px;
      border-radius: 999px;
      overflow: hidden;
      background: var(--mj-bg-surface-sunken);
    }
    .cp-bar-fill {
      height: 100%;
      background: var(--mj-brand-primary);
    }
    .cp-bar-fill--challenger {
      background: var(--mj-status-success);
    }
    .cp-variant-stats {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
      font-size: 11.5px;
    }
    .cp-stat-label {
      display: block;
      font-size: 10px;
      color: var(--mj-text-muted);
    }
    .cp-losing-card {
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      overflow: hidden;
    }
    .cp-losing-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 14px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .cp-losing-title {
      margin: 0;
      font-size: 13.5px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .cp-table-wrap {
      overflow-x: auto;
    }
    .cp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .cp-table th,
    .cp-table td {
      padding: 10px 14px;
      text-align: left;
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .cp-table th {
      font-size: 10.5px;
      text-transform: uppercase;
      color: var(--mj-text-muted);
      background: var(--mj-bg-surface);
    }
    .cp-num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .cp-loss-score {
      font-weight: 700;
      color: var(--mj-status-error-text);
    }
    .cp-run-summary {
      font-size: 11px;
      color: var(--mj-text-muted);
    }
    .cp-empty {
      padding: 20px;
      text-align: center;
      font-size: 12.5px;
      color: var(--mj-text-muted);
    }
    .cp-empty--error {
      color: var(--mj-status-error-text);
    }
  `],
})
export class AICanaryPanelComponent extends BaseAngularComponent implements OnInit {
  private readonly prefsService = inject(CanaryPreferencesService);
  private readonly cdr = inject(ChangeDetectorRef);

  private _report: CanaryReportDTO | null = null;
  private _denominatorPolicy: CanaryDenominatorPolicy | null = null;
  private _selectedGoalId: string | null = null;

  @Input()
  public set Report(value: CanaryReportDTO | null) {
    this._report = value;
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

  @Input() public Loading = false;
  @Input() public ErrorMessage: string | null = null;
  @Input() public EligibilitySuiteRunLabel: string | null = null;

  public CopiedEligibilityId = false;

  public CopyEligibilityRunId(): void {
    const id = this._report?.EligibilitySuiteRunID;
    if (!id) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(id);
    }
    this.CopiedEligibilityId = true;
    this.cdr.markForCheck();
    setTimeout(() => {
      this.CopiedEligibilityId = false;
      this.cdr.markForCheck();
    }, 1500);
  }

  @Output() public readonly DenominatorPolicyChange = new EventEmitter<CanaryDenominatorPolicy>();
  @Output() public readonly ControlRequested = new EventEmitter<CanaryControlRequestEvent>();
  @Output() public readonly InspectSRM = new EventEmitter<string>();
  @Output() public readonly PromoteRunToTest = new EventEmitter<CanaryPromoteRunEvent>();

  public ngOnInit(): void {
    const prefs = this.prefsService.Load();
    if (!this._denominatorPolicy) {
      this._denominatorPolicy = prefs.DenominatorPolicy;
    }
    if (!this._selectedGoalId) {
      this._selectedGoalId = prefs.SelectedGoalID;
    }
  }

  public get ActivePolicy(): CanaryDenominatorPolicy {
    return this._denominatorPolicy ?? this.Report?.DenominatorPolicy ?? 'Evaluated Only';
  }

  public get ActiveGoal(): CanaryGoalComparisonDTO | null {
    const goals = this.Report?.Goals ?? [];
    if (goals.length === 0) return null;
    if (this._selectedGoalId) {
      const match = goals.find((g) => g.GoalID.toLowerCase() === this._selectedGoalId!.toLowerCase());
      if (match) return match;
    }
    return goals.find((g) => g.GoalRole === 'Primary') ?? goals[0];
  }

  public get ControlVariant(): CanaryVariantSummaryDTO | null {
    return this.Report?.Variants.find((v) => v.IsControl) ?? this.Report?.Variants[0] ?? null;
  }

  public get ChallengerVariant(): CanaryVariantSummaryDTO | null {
    const controlId = this.ControlVariant?.VariantID?.toLowerCase();
    return this.Report?.Variants.find((v) => v.VariantID.toLowerCase() !== controlId) ?? null;
  }

  public get ControlStat(): CanaryVariantGoalStatsDTO | null {
    return this.ControlVariant ? this.StatForVariant(this.ControlVariant.VariantID) : null;
  }

  public get ChallengerStat(): CanaryVariantGoalStatsDTO | null {
    return this.ChallengerVariant ? this.StatForVariant(this.ChallengerVariant.VariantID) : null;
  }

  public get PendingWorkQueueCount(): number {
    if (!this.Report) return 0;
    return this.Report.WorkQueueLag.PendingCount + this.Report.WorkQueueLag.RunningCount;
  }

  public StatForVariant(variantId: string): CanaryVariantGoalStatsDTO | null {
    const goal = this.ActiveGoal;
    if (!goal) return null;
    const list = this.ActivePolicy === 'Evaluated Only' ? goal.EvaluatedStats : goal.FullCohortStats;
    return list.find((s) => s.VariantID.toLowerCase() === variantId.toLowerCase()) ?? null;
  }

  public SetDenominatorPolicy(policy: CanaryDenominatorPolicy): void {
    this._denominatorPolicy = policy;
    this.prefsService.Update({ DenominatorPolicy: policy });
    this.DenominatorPolicyChange.emit(policy);
    this.cdr.markForCheck();
  }

  public SelectGoal(goalId: string): void {
    this._selectedGoalId = goalId;
    this.prefsService.Update({ SelectedGoalID: goalId });
    this.cdr.markForCheck();
  }

  public EmitControl(action: CanaryControlRequestEvent['Action']): void {
    if (!this.Report) return;
    this.ControlRequested.emit({ SplitTestID: this.Report.SplitTestID, Action: action });
  }

  public EmitPromote(run: CanaryLosingRunDTO): void {
    if (!this.Report) return;
    const runEntity = run.AgentRunID
      ? 'MJ: AI Agent Runs'
      : run.PromptRunID
        ? 'MJ: AI Prompt Runs'
        : null;
    this.PromoteRunToTest.emit({
      SplitTestID: this.Report.SplitTestID,
      ObservationID: run.ObservationID,
      RunID: run.AgentRunID ?? run.PromptRunID ?? run.ObservationID,
      RunEntity: runEntity,
      VariantKey: run.VariantKey,
      Score: run.Score,
      ErrorCode: run.ErrorCode,
      Summary: run.Summary,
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

  public FormatNumber(value: number | null, digits: number): string {
    if (value === null || !Number.isFinite(value)) return '—';
    return value.toFixed(digits);
  }

  public FormatCurrency(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return '—';
    return `$${value.toFixed(2)}`;
  }

  public FormatLatency(ms: number | null): string {
    if (ms === null || !Number.isFinite(ms)) return '—';
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  }

  public EvaluatedCountForVariant(variant: CanaryVariantSummaryDTO): number {
    const evalStat = this.ActiveGoal?.EvaluatedStats.find(
      (s) => s.VariantID.toLowerCase() === variant.VariantID.toLowerCase(),
    );
    if (
      evalStat?.EvaluatedDenominator !== null &&
      evalStat?.EvaluatedDenominator !== undefined &&
      Number.isFinite(evalStat.EvaluatedDenominator)
    ) {
      return evalStat.EvaluatedDenominator;
    }
    return variant.EvaluatedDenominator;
  }

  public FormatCoverage(variant: CanaryVariantSummaryDTO): string {
    if (variant.AssignedCount <= 0) return '100%';
    return `${Math.round((this.EvaluatedCountForVariant(variant) / variant.AssignedCount) * 100)}%`;
  }

  public FormatLift(): string {
    const c = this.ControlStat?.ConversionRate;
    const b = this.ChallengerStat?.ConversionRate;
    if (c === undefined || b === undefined) return '—';
    const delta = (b - c) * 100;
    const sign = delta > 0 ? '+' : '';
    return `${sign}${delta.toFixed(1)}pp`;
  }
}
