/**
 * @fileoverview Standalone L1/L2 `<mj-pareto-frontier-widget>` rendering an interactive,
 * keyboard-accessible SVG Pareto frontier chart (`$` Cost vs Accuracy / `pass@k`).
 *
 * Uses `ComputeParetoFrontier` from `@memberjunction/testing-engine-base`, strictly semantic
 * `--mj-*` tokens (zero hex colors even inside SVG), zero `@angular/router` imports, and
 * persists UI preferences via `UserInfoEngine.Instance`.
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
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
  ComputeParetoFrontier,
  type EvaluatedParetoPoint,
  type ParetoCandidate,
  type ParetoFrontierResult,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key for `<mj-pareto-frontier-widget>` preferences. */
export const PARETO_WIDGET_PREFS_KEY = 'mj.testing.paretoWidget.prefs.v1' as const;

/** Candidate shape accepted by `<mj-pareto-frontier-widget>`. */
export interface ParetoWidgetCandidate extends ParetoCandidate {
  /** Optional `pass@k` accuracy values keyed by `k` (0..1 or 0..100). */
  PassAtKByK?: Record<number, number>;
  /** Optional semantic badge label (e.g. `"Frontier"`, `"Baseline"`). */
  RoleLabel?: string;
}

/** Persisted UI preferences stored via `UserInfoEngine.Instance` (only user-changed keys are written). */
export interface ParetoWidgetPreferences {
  SelectedPassK?: number;
  ShowDominated?: boolean;
  ShowLabels?: boolean;
  MinimizeLatency?: boolean;
}

/** Plot coordinate view-model for one rendered SVG point. */
export interface ParetoPlotPoint {
  Evaluated: EvaluatedParetoPoint<ParetoWidgetCandidate>;
  X: number;
  Y: number;
  LabelAnchor: 'start' | 'end';
  LabelDx: number;
  LabelDy: number;
  DisplayAccuracy: string;
  DisplayCost: string;
  AriaLabel: string;
  PointClass: string;
}

const CHART_WIDTH = 420; // Logical SVG viewBox width
const CHART_HEIGHT = 276; // Logical SVG viewBox height
const PAD_LEFT = 54; // Left axis label gutter
const PAD_RIGHT = 24; // Right breathing room
const PAD_TOP = 24; // Top breathing room
const PAD_BOTTOM = 52; // Bottom axis + caption gutter
const DEFAULT_PASS_K = 1; // Default pass@k metric selection
const DEFAULT_TICKS = 4; // Number of grid intervals on each axis

@Component({
  standalone: true,
  selector: 'mj-pareto-frontier-widget',
  imports: [CommonModule, MJButtonDirective, MJEmptyStateComponent],
  templateUrl: './pareto-frontier-widget.component.html',
  styleUrls: ['./pareto-frontier-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ParetoFrontierWidgetComponent extends BaseAngularComponent implements OnInit, OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  /** Candidate variants/models plotted on the Cost vs Accuracy chart. */
  @Input() Candidates: readonly ParetoWidgetCandidate[] = [];
  /** Active `k` when candidates provide `PassAtKByK`. */
  @Input() SelectedPassK: number = DEFAULT_PASS_K;
  /** Optional number of trials executed per candidate (displayed in axis caption). */
  @Input() TrialsCount: number | null = null;
  /** Currently selected candidate ID for emphasis ring. */
  @Input() SelectedId: string | null = null;
  /** Include `LatencyMs` as a third minimization objective when computing dominance. */
  @Input() MinimizeLatency = false;
  /** Exclude candidates with `GateFailures > 0` from the optimal frontier. */
  @Input() ExcludeGateFailures = true;
  /** Toggle visibility of strictly dominated points. */
  @Input() ShowDominated = true;
  /** Toggle inline candidate labels. */
  @Input() ShowLabels = true;
  /** Header title displayed above the chart. */
  @Input() Title = 'Cost vs. Accuracy Pareto Frontier';
  /** Empty-state message shown when no candidates exist. */
  @Input() EmptyMessage = 'Run at least one suite evaluation to plot the cost vs. accuracy Pareto frontier.';

  /** Emitted when a user clicks or presses Enter/Space on a point. */
  @Output() PointSelected = new EventEmitter<EvaluatedParetoPoint<ParetoWidgetCandidate>>();
  /** Emitted when a user hovers or focuses a point (null on leave/blur). */
  @Output() PointHovered = new EventEmitter<EvaluatedParetoPoint<ParetoWidgetCandidate> | null>();
  /** Emitted when the user switches the active `pass@k` metric. */
  @Output() PassKChange = new EventEmitter<number>();

  public readonly ChartWidth = CHART_WIDTH;
  public readonly ChartHeight = CHART_HEIGHT;
  public readonly PadLeft = PAD_LEFT;
  public readonly PadRight = PAD_RIGHT;
  public readonly PadTop = PAD_TOP;
  public readonly PadBottom = PAD_BOTTOM;

  public FrontierResult: ParetoFrontierResult<ParetoWidgetCandidate> | null = null;
  public PlotPoints: ParetoPlotPoint[] = [];
  public FrontierPolyline = '';
  public YTicks: Array<{ Y: number; Label: string }> = [];
  public XTicks: Array<{ X: number; Label: string }> = [];
  public AvailablePassKValues: number[] = [];
  public EffectivePassK: number = DEFAULT_PASS_K;
  public MissingPassKCount = 0;
  public HoveredPoint: ParetoPlotPoint | null = null;
  public Prefs: ParetoWidgetPreferences = {};
  public ScaleIsFraction = false;

  public ngOnInit(): void {
    this.loadPreferences();
    this.recompute();
  }

  public ngOnChanges(): void {
    this.recompute();
  }

  /** Selects a plotted point and emits {@link PointSelected}. */
  public SelectPoint(point: ParetoPlotPoint): void {
    this.SelectedId = point.Evaluated.Candidate.Id;
    this.recomputeClasses();
    this.PointSelected.emit(point.Evaluated);
    this.cdr.markForCheck();
  }

  /** Handles keyboard selection (Enter/Space) on accessible SVG point nodes. */
  public OnPointKeydown(event: KeyboardEvent, point: ParetoPlotPoint): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.SelectPoint(point);
    }
  }

  /** Sets hovered point for tooltip display and emits {@link PointHovered}. */
  public SetHoveredPoint(point: ParetoPlotPoint | null): void {
    this.HoveredPoint = point;
    this.PointHovered.emit(point ? point.Evaluated : null);
    this.cdr.markForCheck();
  }

  /** Switches the active `pass@k` metric and persists via `UserInfoEngine.Instance`. */
  public SetPassK(k: number): void {
    this.SelectedPassK = k;
    this.updatePreferences({ SelectedPassK: k });
    this.PassKChange.emit(k);
    this.recompute();
  }

  /** Toggles dominated-point visibility and persists via `UserInfoEngine.Instance`. */
  public ToggleShowDominated(): void {
    this.ShowDominated = !this.ShowDominated;
    this.updatePreferences({ ShowDominated: this.ShowDominated });
    this.recompute();
  }

  /** Toggles inline SVG point labels and persists via `UserInfoEngine.Instance`. */
  public ToggleShowLabels(): void {
    this.ShowLabels = !this.ShowLabels;
    this.updatePreferences({ ShowLabels: this.ShowLabels });
    this.cdr.markForCheck();
  }

  /** Toggles 3D latency dominance objective and persists via `UserInfoEngine.Instance`. */
  public ToggleMinimizeLatency(): void {
    this.MinimizeLatency = !this.MinimizeLatency;
    this.updatePreferences({ MinimizeLatency: this.MinimizeLatency });
    this.recompute();
  }

  public get PlotBottomY(): number {
    return CHART_HEIGHT - PAD_BOTTOM;
  }

  public get PlotRightX(): number {
    return CHART_WIDTH - PAD_RIGHT;
  }

  public get AxisCaption(): string {
    const mode = this.MinimizeLatency ? 'Cost × Accuracy × Latency' : 'Cost per Run (USD)';
    const metric = this.AvailablePassKValues.length > 0 ? ` · pass@${this.EffectivePassK}` : '';
    const trials = this.TrialsCount != null ? ` · trials: ${this.TrialsCount}` : '';
    return `${mode}${metric}${trials}`;
  }

  public get VisiblePlotPoints(): ParetoPlotPoint[] {
    if (this.ShowDominated) {
      return this.PlotPoints;
    }
    return this.PlotPoints.filter((p) => p.Evaluated.IsParetoOptimal || p.Evaluated.Candidate.Id === this.SelectedId);
  }

  private recompute(): void {
    const ks = new Set<number>();
    for (const c of this.Candidates) {
      if (c.PassAtKByK) {
        for (const kStr of Object.keys(c.PassAtKByK)) {
          const kNum = Number(kStr);
          if (Number.isFinite(kNum) && kNum >= 1) {
            ks.add(kNum);
          }
        }
      }
    }
    this.AvailablePassKValues = [...ks].sort((a, b) => a - b);
    // Fall back to an available k for display without overwriting the saved preference.
    const effectivePassK =
      this.AvailablePassKValues.length > 0 && !this.AvailablePassKValues.includes(this.SelectedPassK)
        ? this.AvailablePassKValues[0]
        : this.SelectedPassK;
    this.EffectivePassK = effectivePassK;

    let missingPassK = 0;
    const projected: ParetoWidgetCandidate[] = [];
    for (const c of this.Candidates) {
      if (c.PassAtKByK) {
        const kAcc = c.PassAtKByK[effectivePassK];
        if (typeof kAcc !== 'number' || !Number.isFinite(kAcc)) {
          missingPassK++;
          continue;
        }
        projected.push({ ...c, Accuracy: kAcc });
      } else {
        projected.push({ ...c });
      }
    }
    this.MissingPassKCount = missingPassK;

    if (projected.length === 0) {
      this.FrontierResult = null;
      this.PlotPoints = [];
      this.FrontierPolyline = '';
      this.XTicks = [];
      this.YTicks = [];
      this.cdr.markForCheck();
      return;
    }

    this.ScaleIsFraction = projected.every((c) => c.Accuracy >= 0 && c.Accuracy <= 1.0001);
    const result = ComputeParetoFrontier(projected, {
      MinimizeLatency: this.MinimizeLatency,
      ExcludeGateFailures: this.ExcludeGateFailures,
    });
    this.FrontierResult = result;

    const costs = result.Points.map((p) => p.Candidate.CostUSD);
    const accs = result.Points.map((p) => this.normalizePercent(p.Candidate.Accuracy));
    const minCost = 0;
    const maxCost = Math.max(0.01, Math.max(...costs) * 1.12);
    const rawMinAcc = Math.min(...accs);
    const rawMaxAcc = Math.max(...accs);
    const minAcc = Math.max(0, Math.floor((rawMinAcc - 5) / 5) * 5);
    const maxAcc = Math.min(100, Math.max(minAcc + 10, Math.ceil((rawMaxAcc + 3) / 5) * 5));

    const plotW = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
    const plotH = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

    const xTickStep = (maxCost - minCost) / DEFAULT_TICKS;
    const xTickDecimals = xTickStep < 0.001 ? 4 : xTickStep < 0.1 ? 3 : 2;
    this.XTicks = Array.from({ length: DEFAULT_TICKS + 1 }, (_, i) => {
      const ratio = i / DEFAULT_TICKS;
      const val = minCost + (maxCost - minCost) * ratio;
      return { X: Math.round(PAD_LEFT + ratio * plotW), Label: `$${val.toFixed(xTickDecimals)}` };
    });

    this.YTicks = Array.from({ length: DEFAULT_TICKS + 1 }, (_, i) => {
      const ratio = i / DEFAULT_TICKS;
      const val = minAcc + (maxAcc - minAcc) * ratio;
      return { Y: Math.round(PAD_TOP + (1 - ratio) * plotH), Label: `${Math.round(val)}%` };
    });

    this.PlotPoints = result.Points.map((evaluated) => {
      const accPct = this.normalizePercent(evaluated.Candidate.Accuracy);
      const xRatio = maxCost > minCost ? (evaluated.Candidate.CostUSD - minCost) / (maxCost - minCost) : 0.5;
      const yRatio = maxAcc > minAcc ? (accPct - minAcc) / (maxAcc - minAcc) : 0.5;
      const x = Math.round(PAD_LEFT + Math.max(0, Math.min(1, xRatio)) * plotW);
      const y = Math.round(PAD_TOP + (1 - Math.max(0, Math.min(1, yRatio))) * plotH);
      const nearRight = x > CHART_WIDTH - PAD_RIGHT - 70;
      const nearTop = y < PAD_TOP + 22;
      const label = evaluated.Candidate.Label || evaluated.Candidate.Id;
      const status = evaluated.IsExcludedByGate
        ? 'gate excluded'
        : evaluated.IsParetoOptimal
          ? 'Pareto optimal'
          : 'dominated';
      const displayAcc = `${accPct.toFixed(1)}%`;
      const displayCost = `$${evaluated.Candidate.CostUSD.toFixed(evaluated.Candidate.CostUSD < 0.1 ? 3 : 2)}`;
      const latPart = evaluated.Candidate.LatencyMs != null ? `, latency ${Math.round(evaluated.Candidate.LatencyMs)}ms` : '';

      return {
        Evaluated: evaluated,
        X: x,
        Y: y,
        LabelAnchor: nearRight ? 'end' : 'start',
        LabelDx: nearRight ? -11 : 11,
        LabelDy: nearTop ? 15 : -8,
        DisplayAccuracy: displayAcc,
        DisplayCost: displayCost,
        AriaLabel: `${label}: accuracy ${displayAcc}, cost ${displayCost}${latPart}, ${status}`,
        PointClass: this.pointClassFor(evaluated),
      };
    });

    const frontierPoints = this.PlotPoints.filter((p) => p.Evaluated.IsParetoOptimal);
    this.FrontierPolyline = frontierPoints.map((p) => `${p.X},${p.Y}`).join(' ');
    this.cdr.markForCheck();
  }

  private recomputeClasses(): void {
    this.PlotPoints = this.PlotPoints.map((p) => ({
      ...p,
      PointClass: this.pointClassFor(p.Evaluated),
    }));
  }

  private pointClassFor(evaluated: EvaluatedParetoPoint<ParetoWidgetCandidate>): string {
    const classes: string[] = ['pfw-point'];
    if (evaluated.IsExcludedByGate) classes.push('pfw-excluded');
    else if (evaluated.IsParetoOptimal) classes.push('pfw-optimal');
    else classes.push('pfw-dominated');
    if (this.SelectedId && evaluated.Candidate.Id === this.SelectedId) {
      classes.push('pfw-selected');
    }
    return classes.join(' ');
  }

  private normalizePercent(accuracy: number): number {
    return this.ScaleIsFraction ? accuracy * 100 : accuracy;
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(PARETO_WIDGET_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<ParetoWidgetPreferences>;
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      const loaded: ParetoWidgetPreferences = {};
      if (typeof parsed.SelectedPassK === 'number' && Number.isFinite(parsed.SelectedPassK) && parsed.SelectedPassK >= 1) {
        loaded.SelectedPassK = parsed.SelectedPassK;
        this.SelectedPassK = parsed.SelectedPassK;
      }
      if (typeof parsed.ShowDominated === 'boolean') {
        loaded.ShowDominated = parsed.ShowDominated;
        this.ShowDominated = parsed.ShowDominated;
      }
      if (typeof parsed.ShowLabels === 'boolean') {
        loaded.ShowLabels = parsed.ShowLabels;
        this.ShowLabels = parsed.ShowLabels;
      }
      if (typeof parsed.MinimizeLatency === 'boolean') {
        loaded.MinimizeLatency = parsed.MinimizeLatency;
        this.MinimizeLatency = parsed.MinimizeLatency;
      }
      this.Prefs = loaded;
    } catch {
      this.Prefs = {};
    }
  }

  private updatePreferences(patch: ParetoWidgetPreferences): void {
    this.Prefs = { ...this.Prefs, ...patch };
    try {
      UserInfoEngine.Instance.SetSettingDebounced(PARETO_WIDGET_PREFS_KEY, JSON.stringify(this.Prefs));
    } catch {
      // Ignore persistence errors in headless environments lacking UserInfoEngine backing store
    }
  }
}
