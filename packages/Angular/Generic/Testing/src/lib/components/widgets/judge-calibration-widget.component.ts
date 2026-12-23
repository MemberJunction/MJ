/**
 * @fileoverview Standalone L1/L2 `<mj-judge-calibration-widget>` displaying DecisionJudge vs
 * LLMJudge / human rubric agreement stats (balanced agreement, Cohen's kappa, Pearson r,
 * Spearman rho, MAE), 2×2 confusion matrix, disagreement queue, and calibration threshold control.
 *
 * Uses `ComputeJudgeCalibrationMetrics` from `@memberjunction/testing-engine-base`, strictly
 * semantic `--mj-*` tokens, zero `@angular/router` imports, and persists UI preferences via
 * `UserInfoEngine.Instance`.
 *
 * @module @memberjunction/ng-testing
 */

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
  ComputeJudgeCalibrationMetrics,
  DEFAULT_CALIBRATION_PASS_THRESHOLD,
  DEFAULT_ORACLE_CALIBRATION_FLAG_THRESHOLD,
  DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD,
  type JudgeCalibrationMetrics,
  type JudgeComparisonPair,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key for `<mj-judge-calibration-widget>` preferences. */
export const JUDGE_CALIBRATION_PREFS_KEY = 'mj.testing.judgeCalibration.prefs.v1' as const;

/** Filter options for the disagreement queue list. */
export type CalibrationQueueFilter = 'all' | 'flagged' | 'open' | 'high-delta';

/** One row in the calibration & disagreement queue. */
export interface CalibrationQueueItem extends JudgeComparisonPair {
  /** Stable row identifier. */
  Id: string;
  /** Optional criterion key or label. */
  CriterionKey?: string;
  /** Optional linked test run ID. */
  RunId?: string;
  /** Optional DecisionJudge rationale text. */
  DecisionRationale?: string;
  /** Optional reference judge / human rationale text. */
  ReferenceRationale?: string;
  /** Resolution status. */
  Status?: 'Open' | 'Resolved';
}

/** Computed display row joining raw sample with delta & flag status. */
export interface CalibrationQueueViewRow {
  Item: CalibrationQueueItem;
  Delta: number;
  VerdictMismatch: boolean;
  HasDisagreement: boolean;
  FlaggedForCalibration: boolean;
}

/** Persisted widget preferences stored via `UserInfoEngine.Instance` (only user-changed keys are written). */
export interface JudgeCalibrationPreferences {
  Filter?: CalibrationQueueFilter;
  DecisionThreshold?: number;
  ShowConfusionMatrix?: boolean;
}

const DEFAULT_HIGH_DELTA = 0.3; // High-delta filter cutoff on normalized [0, 1] scale
const KAPPA_HEALTHY_THRESHOLD = 0.7; // Substantial agreement benchmark (Landis & Koch)
const KAPPA_WARNING_THRESHOLD = 0.4; // Moderate agreement benchmark below which re-fit is recommended

@Component({
  standalone: true,
  selector: 'mj-judge-calibration-widget',
  imports: [CommonModule, FormsModule, MJButtonDirective, MJEmptyStateComponent],
  templateUrl: './judge-calibration-widget.component.html',
  styleUrls: ['./judge-calibration-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JudgeCalibrationWidgetComponent extends BaseAngularComponent implements OnInit, OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  /** Paired judge evaluations comparing DecisionJudge vs reference scores. */
  @Input() Samples: readonly CalibrationQueueItem[] = [];
  /** Display label for the primary/automated evaluator (`DecisionJudge`, `Automated Score`, etc.). */
  @Input() DecisionLabel = 'DecisionJudge';
  /** Display label for the reference evaluator (`LLMJudge`, `Human Feedback`, etc.). */
  @Input() ReferenceLabel = 'LLMJudge';
  /** Pass threshold applied to DecisionJudge scores (0..1). */
  @Input() DecisionThreshold: number = DEFAULT_CALIBRATION_PASS_THRESHOLD;
  /** Pass threshold applied to reference scores (0..1). */
  @Input() ReferenceThreshold: number = DEFAULT_CALIBRATION_PASS_THRESHOLD;
  /** Absolute delta threshold that marks disagreement (0..1). */
  @Input() DisagreementThreshold: number = DEFAULT_ORACLE_DISAGREEMENT_THRESHOLD;
  /** Absolute delta threshold that flags rows for calibration review (0..1). */
  @Input() CalibrationFlagThreshold: number = DEFAULT_ORACLE_CALIBRATION_FLAG_THRESHOLD;
  /** Currently selected conflict item ID. */
  @Input() SelectedConflictId: string | null = null;
  /** Header title. */
  @Input() Title = 'Judge Calibration & Disagreements';
  /** Show confusion matrix grid by default. */
  @Input() ShowConfusionMatrix = true;

  /** Emitted when a disagreement queue row is selected. */
  @Output() ConflictSelected = new EventEmitter<CalibrationQueueItem>();
  /** Emitted when the user adjusts the calibration decision threshold slider. */
  @Output() ThresholdChange = new EventEmitter<number>();
  /** Emitted when the user clicks Re-Calibrate. */
  @Output() ReCalibrateRequested = new EventEmitter<JudgeCalibrationMetrics>();

  public Metrics: JudgeCalibrationMetrics | null = null;
  public QueueRows: CalibrationQueueViewRow[] = [];
  public FilteredRows: CalibrationQueueViewRow[] = [];
  public Filter: CalibrationQueueFilter = 'all';
  public Prefs: JudgeCalibrationPreferences = {};
  private thresholdOverriddenByUser = false;

  public ngOnInit(): void {
    this.loadPreferences();
    this.recompute();
  }

  public ngOnChanges(): void {
    this.recompute();
  }

  /** Selects a queue item and emits {@link ConflictSelected}. */
  public SelectConflict(row: CalibrationQueueViewRow): void {
    this.SelectedConflictId = row.Item.Id;
    this.ConflictSelected.emit(row.Item);
    this.cdr.markForCheck();
  }

  /** Updates the queue filter and persists via `UserInfoEngine.Instance`. */
  public SetFilter(filter: CalibrationQueueFilter): void {
    this.Filter = filter;
    this.updatePreferences({ Filter: filter });
    this.applyFilter();
    this.cdr.markForCheck();
  }

  /** Updates the DecisionJudge pass threshold live, recomputes metrics, and persists preference. */
  public OnThresholdInput(rawValue: string | number): void {
    const parsed = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return;
    }
    this.DecisionThreshold = Math.max(0.05, Math.min(0.95, Math.round(parsed * 100) / 100));
    this.thresholdOverriddenByUser = true;
    this.updatePreferences({ DecisionThreshold: this.DecisionThreshold });
    this.ThresholdChange.emit(this.DecisionThreshold);
    this.recompute();
  }

  /** Toggles confusion matrix visibility and persists via `UserInfoEngine.Instance`. */
  public ToggleConfusionMatrix(): void {
    this.ShowConfusionMatrix = !this.ShowConfusionMatrix;
    this.updatePreferences({ ShowConfusionMatrix: this.ShowConfusionMatrix });
    this.cdr.markForCheck();
  }

  /** Emits {@link ReCalibrateRequested} with current computed calibration metrics. */
  public EmitReCalibrate(): void {
    if (this.Metrics) {
      this.ReCalibrateRequested.emit(this.Metrics);
    }
  }

  /** Short label used inside compact confusion-matrix headers and queue rows. */
  public get DecisionShortLabel(): string {
    return this.DecisionLabel === 'DecisionJudge' ? 'DJ' : this.DecisionLabel;
  }

  /** Health status badge text derived from Cohen's kappa. */
  public get HealthLabel(): string {
    const k = this.Metrics?.CohensKappa;
    if (k == null) return 'Insufficient Data';
    if (k >= KAPPA_HEALTHY_THRESHOLD) return 'Well Calibrated';
    if (k >= KAPPA_WARNING_THRESHOLD) return 'Drift Warning';
    return 'Needs Re-Fit';
  }

  /** CSS tone class for the health badge. */
  public get HealthToneClass(): string {
    const k = this.Metrics?.CohensKappa;
    if (k == null) return 'jcw-tone-neutral';
    if (k >= KAPPA_HEALTHY_THRESHOLD) return 'jcw-tone-success';
    if (k >= KAPPA_WARNING_THRESHOLD) return 'jcw-tone-warning';
    return 'jcw-tone-error';
  }

  /** Formats a [0, 1] rate as percentage, or em-dash when null. */
  public FormatPct(val: number | null | undefined): string {
    return val == null || !Number.isFinite(val) ? '—' : `${(val * 100).toFixed(1)}%`;
  }

  /** Formats a correlation/kappa scalar to 2 decimals, or em-dash when null. */
  public FormatScalar(val: number | null | undefined): string {
    return val == null || !Number.isFinite(val) ? '—' : val.toFixed(2);
  }

  private recompute(): void {
    // Once the user sets a threshold, derive DecisionJudge verdicts from DecisionScore.
    const effectivePairs: readonly JudgeComparisonPair[] = this.thresholdOverriddenByUser
      ? this.Samples.map(({ DecisionPassed: _ignored, ...rest }) => rest)
      : this.Samples;

    this.Metrics = ComputeJudgeCalibrationMetrics(effectivePairs, {
      DecisionThreshold: this.DecisionThreshold,
      ReferenceThreshold: this.ReferenceThreshold,
      DisagreementThreshold: this.DisagreementThreshold,
      CalibrationFlagThreshold: this.CalibrationFlagThreshold,
    });

    this.QueueRows = this.Samples.map((item) => {
      const delta = Math.abs(item.DecisionScore - item.ReferenceScore);
      const dPass = !this.thresholdOverriddenByUser && item.DecisionPassed !== undefined
        ? item.DecisionPassed
        : item.DecisionScore >= this.DecisionThreshold;
      const rPass = item.ReferencePassed ?? item.ReferenceScore >= this.ReferenceThreshold;
      const verdictMismatch = dPass !== rPass;
      return {
        Item: item,
        Delta: delta,
        VerdictMismatch: verdictMismatch,
        HasDisagreement: verdictMismatch || delta >= this.DisagreementThreshold,
        FlaggedForCalibration: verdictMismatch || delta >= this.CalibrationFlagThreshold,
      };
    }).sort((a, b) => b.Delta - a.Delta || a.Item.Id.localeCompare(b.Item.Id));

    this.applyFilter();
    this.cdr.markForCheck();
  }

  private applyFilter(): void {
    this.FilteredRows = this.QueueRows.filter((row) => {
      switch (this.Filter) {
        case 'flagged':
          return row.FlaggedForCalibration;
        case 'open':
          return row.Item.Status !== 'Resolved';
        case 'high-delta':
          return row.Delta >= DEFAULT_HIGH_DELTA;
        case 'all':
        default:
          return true;
      }
    });
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(JUDGE_CALIBRATION_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<JudgeCalibrationPreferences>;
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      const validFilters: readonly CalibrationQueueFilter[] = ['all', 'flagged', 'open', 'high-delta'];
      const loaded: JudgeCalibrationPreferences = {};
      if (parsed.Filter && validFilters.includes(parsed.Filter)) {
        loaded.Filter = parsed.Filter;
        this.Filter = parsed.Filter;
      }
      if (
        typeof parsed.DecisionThreshold === 'number' &&
        Number.isFinite(parsed.DecisionThreshold) &&
        parsed.DecisionThreshold >= 0.05 &&
        parsed.DecisionThreshold <= 0.95
      ) {
        loaded.DecisionThreshold = parsed.DecisionThreshold;
        this.DecisionThreshold = parsed.DecisionThreshold;
        this.thresholdOverriddenByUser = true;
      }
      if (typeof parsed.ShowConfusionMatrix === 'boolean') {
        loaded.ShowConfusionMatrix = parsed.ShowConfusionMatrix;
        this.ShowConfusionMatrix = parsed.ShowConfusionMatrix;
      }
      this.Prefs = loaded;
    } catch {
      this.Prefs = {};
    }
  }

  private updatePreferences(patch: JudgeCalibrationPreferences): void {
    this.Prefs = { ...this.Prefs, ...patch };
    try {
      UserInfoEngine.Instance.SetSettingDebounced(JUDGE_CALIBRATION_PREFS_KEY, JSON.stringify(this.Prefs));
    } catch {
      // Ignore persistence errors in headless environments lacking UserInfoEngine backing store
    }
  }
}
