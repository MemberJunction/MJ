/**
 * @fileoverview Standalone L1/L2 `<mj-eval-flywheel-widget>` rendering the Option B clickable
 * closed-loop evaluation flywheel pill bar and optional expandable 5-stage Executive Topology
 * with Loop Integrity score.
 *
 * Strictly zero `@angular/router` imports, semantic `--mj-*` tokens only (zero hex colors),
 * `mjButton` controls, multi-provider safe via `BaseAngularComponent.Provider`, and persists
 * topology expansion state solely through `UserInfoEngine.Instance`.
 *
 * @module @memberjunction/ng-testing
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
import { CommonModule } from '@angular/common';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { CanaryReportDTO } from '../../models/canary-stats';

/** `MJ: User Settings` key for `<mj-eval-flywheel-widget>` preferences. */
export const EVAL_FLYWHEEL_PREFS_KEY = 'mj.testing.evalFlywheel.prefs.v1' as const;

/** Canonical stage keys matching the Unified Testing Workbench closed loop. */
export type EvalFlywheelStageKey =
  | 'observe'
  | 'synthesize'
  | 'benchmark'
  | 'calibrate'
  | 'deploy';

/** Display mode: compact Option B pill bar or expanded 5-stage topology grid. */
export type EvalFlywheelMode = 'pillbar' | 'topology';

/** Semantic health tone for a flywheel stage pill or topology node. */
export type EvalFlywheelHealth = 'ok' | 'warn' | 'err' | 'unknown';

/** Typed stage item rendered by `<mj-eval-flywheel-widget>`. */
export interface EvalFlywheelStage {
  Key: EvalFlywheelStageKey;
  StepLabel: string;
  Title: string;
  Icon: string;
  StatLabel: string;
  KpiValue: string;
  BadgeText: string;
  FootText: string;
  Health: EvalFlywheelHealth;
  Tooltip: string;
}

/** Optional live metric inputs used to derive default closed-loop stages. */
export interface EvalFlywheelMetrics {
  TotalRuns?: number;
  FailedRuns?: number;
  PiiVerifiedClean?: boolean | null;
  DiagnosticBundles?: number;
  PendingProposals?: number | null;
  TestCount?: number;
  PassRatePct?: number | null;
  TrialsCount?: number | null;
  EnabledModelCount?: number | null;
  BenchmarkEligible?: boolean | null;
  OpenConflicts?: number | null;
  CalibrationSampleCount?: number | null;
  CalibrateComparisonLabel?: string;
  JudgeKappa?: number | null;
  CanaryName?: string | null;
  CanaryStatus?: CanaryReportDTO['Status'] | null;
  CanaryProbBeatsPct?: number | null;
  CanarySrmTriggered?: boolean;
  CanarySrmPValue?: number | null;
  LosingRunCount?: number;
}

/** Persisted widget preferences stored via `UserInfoEngine.Instance`. */
export interface EvalFlywheelPreferences {
  TopologyExpanded?: boolean;
}

const DEFAULT_INTEGRITY_OK = 100; // Base score before warning/error deductions
const INTEGRITY_WARN_PENALTY = 12; // Deduction per stage in warn state
const INTEGRITY_ERR_PENALTY = 25; // Deduction per stage in error state
const MIN_INTEGRITY_SCORE = 0; // Floor for displayed loop integrity percentage

@Component({
  standalone: true,
  selector: 'mj-eval-flywheel-widget',
  imports: [CommonModule, MJButtonDirective],
  templateUrl: './eval-flywheel-widget.component.html',
  styleUrls: ['./eval-flywheel-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EvalFlywheelWidgetComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _suiteId: string | null = null;
  private _mode: EvalFlywheelMode = 'pillbar';
  private _stages: readonly EvalFlywheelStage[] = [];
  private _metrics: EvalFlywheelMetrics | null = null;
  private _topologyExpanded = false;
  private topologyExpandedSupplied = false;
  private _activeStage: EvalFlywheelStageKey | null = null;
  private _loopIntegrityScore: number | null = null;

  /** Optional suite scope identifier (forwarded to host analytics/header context). */
  @Input()
  public get SuiteId(): string | null {
    return this._suiteId;
  }
  public set SuiteId(value: string | null) {
    this._suiteId = value;
    this.cdr.markForCheck();
  }

  /** Display mode (`'pillbar'` compact header strip or `'topology'` expanded executive grid). */
  @Input()
  public get Mode(): EvalFlywheelMode {
    return this._mode;
  }
  public set Mode(value: EvalFlywheelMode) {
    this._mode = value === 'topology' ? 'topology' : 'pillbar';
    if (this._mode === 'topology') {
      this._topologyExpanded = true;
    }
    this.cdr.markForCheck();
  }

  /** Optional caller-supplied stage array overriding metric-derived defaults. */
  @Input()
  public get Stages(): readonly EvalFlywheelStage[] {
    return this._stages;
  }
  public set Stages(value: readonly EvalFlywheelStage[]) {
    this._stages = value ?? [];
    this.cdr.markForCheck();
  }

  /** Optional live metrics snapshot driving the 5 default closed-loop stages. */
  @Input()
  public get Metrics(): EvalFlywheelMetrics | null {
    return this._metrics;
  }
  public set Metrics(value: EvalFlywheelMetrics | null) {
    this._metrics = value;
    this.cdr.markForCheck();
  }

  /** Whether the expandable Executive Topology drawer is currently visible. */
  @Input()
  public get TopologyExpanded(): boolean {
    return this._topologyExpanded;
  }
  public set TopologyExpanded(value: boolean) {
    this._topologyExpanded = value;
    this.topologyExpandedSupplied = true;
    this.cdr.markForCheck();
  }

  /** Optional active stage highlight matching the current workbench route/tab. */
  @Input()
  public get ActiveStage(): EvalFlywheelStageKey | null {
    return this._activeStage;
  }
  public set ActiveStage(value: EvalFlywheelStageKey | null) {
    this._activeStage = value;
    this.cdr.markForCheck();
  }

  /** Optional explicit Loop Integrity percentage (0..100). Derived from stages when omitted. */
  @Input()
  public get LoopIntegrityScore(): number | null {
    return this._loopIntegrityScore;
  }
  public set LoopIntegrityScore(value: number | null) {
    this._loopIntegrityScore = value;
    this.cdr.markForCheck();
  }

  /** When true, clicking a stage pill emits `StageSelected`. */
  @Input() ShowToggleButton = true;
  /** When true, omits stages with 'unknown' health (e.g. unconfigured Eval Architect) so no dead pills appear. */
  @Input() HideUnconfiguredStages = false;

  /** Emitted when the user selects any flywheel stage pill or topology node. */
  @Output() StageSelected = new EventEmitter<EvalFlywheelStageKey>();

  /** Emitted whenever the Executive Topology drawer is expanded or collapsed. */
  @Output() TopologyExpandedChange = new EventEmitter<boolean>();

  public ngOnInit(): void {
    this.restorePreferences();
  }

  /** Effective stages rendered in both pill bar and topology grid. */
  public get ResolvedStages(): readonly EvalFlywheelStage[] {
    const stages = this._stages.length > 0
      ? this._stages
      : this.buildDefaultStages(this._metrics);
    if (!this.HideUnconfiguredStages) {
      return stages;
    }
    return stages.filter((st) => st.Health !== 'unknown');
  }

  /** Loop Integrity score (0..100) derived from known stage health, or null when no stage is verified. */
  public get ComputedIntegrity(): number | null {
    if (this._loopIntegrityScore !== null && Number.isFinite(this._loopIntegrityScore)) {
      return Math.max(MIN_INTEGRITY_SCORE, Math.min(DEFAULT_INTEGRITY_OK, Math.round(this._loopIntegrityScore)));
    }
    const knownStages = this.ResolvedStages.filter((stage) => stage.Health !== 'unknown');
    if (knownStages.length === 0) {
      return null;
    }
    let score = DEFAULT_INTEGRITY_OK;
    for (const stage of knownStages) {
      if (stage.Health === 'err') {
        score -= INTEGRITY_ERR_PENALTY;
      } else if (stage.Health === 'warn') {
        score -= INTEGRITY_WARN_PENALTY;
      }
    }
    return Math.max(MIN_INTEGRITY_SCORE, score);
  }

  /** Narrative summary line shown in the Executive Topology header. */
  public get ExecutiveNarrative(): string {
    const m = this._metrics;
    if (!m) {
      return 'Closed-loop evaluation pipeline connecting production traces, Eval Architect proposals, offline benchmarks, judge calibration, and live canaries.';
    }
    const parts: string[] = [];
    if (m.CanarySrmTriggered) {
      const pText = m.CanarySrmPValue != null ? ` (p=${m.CanarySrmPValue.toFixed(3)})` : '';
      parts.push(`Live canary ${m.CanaryName ?? ''} flagged pre-sampling SRM${pText}`.trim());
    } else if (m.CanaryStatus === 'Paused' || m.CanaryStatus === 'Killed') {
      parts.push(`Live canary ${m.CanaryName ?? ''} is ${m.CanaryStatus.toLowerCase()} on baseline fallback`.trim());
    } else if (m.CanaryStatus === 'Running') {
      parts.push(`Live canary ${m.CanaryName ? `${m.CanaryName} ` : ''}routing is healthy`.trim());
    } else {
      parts.push('No live canary configured');
    }
    const pendingText = m.PendingProposals == null
      ? 'Eval Architect proposals unavailable'
      : `${m.PendingProposals} Eval Architect proposal${m.PendingProposals === 1 ? '' : 's'}`;
    const conflictText = m.OpenConflicts == null
      ? 'judge calibration unavailable'
      : `${m.OpenConflicts} judge conflict${m.OpenConflicts === 1 ? '' : 's'}`;
    parts.push(`${pendingText} and ${conflictText}.`);
    return parts.join('; ');
  }

  /** Handle click on a stage pill or topology card. */
  public OnSelectStage(stageKey: EvalFlywheelStageKey): void {
    this._activeStage = stageKey;
    this.StageSelected.emit(stageKey);
    this.cdr.markForCheck();
  }

  /** Toggle the expandable Executive Topology drawer and persist preference via `UserInfoEngine`. */
  public OnToggleTopology(): void {
    this._topologyExpanded = !this._topologyExpanded;
    this.TopologyExpandedChange.emit(this._topologyExpanded);
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Track helper for stage loops. */
  public TrackStage(_index: number, stage: EvalFlywheelStage): string {
    return stage.Key;
  }

  private buildDefaultStages(m: EvalFlywheelMetrics | null): EvalFlywheelStage[] {
    const totalRuns = m?.TotalRuns ?? 0;
    const failedRuns = m?.FailedRuns ?? 0;
    const pendingProposals = m?.PendingProposals;
    const testCount = m?.TestCount ?? 0;
    const passRateText = m?.PassRatePct != null ? `${m.PassRatePct.toFixed(1)}%` : '—';
    const openConflicts = m?.OpenConflicts;
    const kappaText = m?.JudgeKappa != null ? `κ=${m.JudgeKappa.toFixed(2)}` : 'κ=—';
    const canaryPaused = m?.CanaryStatus === 'Paused' || m?.CanaryStatus === 'Killed';
    const srmTriggered = m?.CanarySrmTriggered === true;
    const losingCount = m?.LosingRunCount ?? 0;

    let observeBadge = 'Unverified';
    let observeHealth: EvalFlywheelHealth = 'unknown';
    if (m?.PiiVerifiedClean === true) {
      observeBadge = 'PII Clean';
      observeHealth = 'ok';
    } else if (m?.PiiVerifiedClean === false) {
      observeBadge = 'PII Flagged';
      observeHealth = 'warn';
    }

    let synthStat = 'Unavailable';
    let synthKpi = '—';
    let synthBadge = 'Unavailable';
    let synthHealth: EvalFlywheelHealth = 'unknown';
    let synthFoot = 'No proposal store configured';
    if (pendingProposals != null) {
      synthStat = `${pendingProposals} pending`;
      synthKpi = String(pendingProposals);
      synthBadge = pendingProposals > 0 ? `${pendingProposals} Pending` : 'Clear';
      synthHealth = pendingProposals > 0 ? 'warn' : 'ok';
      synthFoot = 'Atomic BoundApprovalRequest';
    }

    let benchmarkBadge = 'Unknown';
    let benchmarkHealth: EvalFlywheelHealth = 'unknown';
    if (m?.BenchmarkEligible === true) {
      benchmarkBadge = 'Eligible';
      benchmarkHealth = 'ok';
    } else if (m?.BenchmarkEligible === false) {
      benchmarkBadge = 'Blocked';
      benchmarkHealth = 'warn';
    }

    let calibrateStat = 'Unavailable';
    let calibrateBadge = 'Unknown';
    let calibrateHealth: EvalFlywheelHealth = 'unknown';
    if (m?.CalibrationSampleCount === 0) {
      calibrateStat = 'No samples';
      calibrateBadge = 'No Data';
      calibrateHealth = 'unknown';
    } else if (openConflicts != null) {
      calibrateStat = `${openConflicts} open · ${kappaText}`;
      calibrateBadge = openConflicts > 0 ? `${openConflicts} Open` : 'Aligned';
      calibrateHealth = openConflicts > 0 ? 'warn' : 'ok';
    } else if (m?.JudgeKappa != null) {
      calibrateStat = kappaText;
      calibrateBadge = 'Measured';
      calibrateHealth = 'ok';
    }

    let canaryHealth: EvalFlywheelHealth = 'unknown';
    let canaryStat = 'None';
    let canaryBadge = 'None';
    if (canaryPaused) {
      canaryHealth = 'err';
      canaryStat = m?.CanaryStatus === 'Killed' ? 'KILLED 100% A' : 'PAUSED 100% A';
      canaryBadge = m?.CanaryStatus ?? 'Paused';
    } else if (srmTriggered) {
      canaryHealth = 'warn';
      canaryStat = m?.CanarySrmPValue != null ? `SRM p=${m.CanarySrmPValue.toFixed(3)}` : 'SRM Alert';
      canaryBadge = 'SRM Alert';
    } else if (m?.CanaryProbBeatsPct != null) {
      canaryHealth = 'ok';
      canaryStat = `${m.CanaryProbBeatsPct.toFixed(1)}% P(B>A)`;
      canaryBadge = 'Healthy';
    } else if (m?.CanaryStatus === 'Running') {
      canaryHealth = 'ok';
      canaryStat = 'Running';
      canaryBadge = 'Running';
    } else if (m?.CanaryStatus) {
      canaryHealth = 'unknown';
      canaryStat = m.CanaryStatus;
      canaryBadge = m.CanaryStatus;
    }

    return [
      {
        Key: 'observe',
        StepLabel: '1 · Observe',
        Title: 'Prod Runs',
        Icon: 'fa-solid fa-satellite-dish',
        StatLabel: `${totalRuns.toLocaleString()} · ${failedRuns} fails`,
        KpiValue: totalRuns.toLocaleString(),
        BadgeText: observeBadge,
        FootText: `${failedRuns} failure${failedRuns === 1 ? '' : 's'}${m?.DiagnosticBundles ? ` · ${m.DiagnosticBundles} .mjdiag` : ''}`,
        Health: observeHealth,
        Tooltip: 'Jump to Runs & Run Tape Diff',
      },
      {
        Key: 'synthesize',
        StepLabel: '2 · Synthesize',
        Title: 'Eval Architect',
        Icon: 'fa-solid fa-wand-magic-sparkles',
        StatLabel: synthStat,
        KpiValue: synthKpi,
        BadgeText: synthBadge,
        FootText: synthFoot,
        Health: synthHealth,
        Tooltip: 'Open Eval Architect proposals drawer',
      },
      {
        Key: 'benchmark',
        StepLabel: '3 · Benchmark',
        Title: 'Offline Matrix',
        Icon: 'fa-solid fa-table-cells',
        StatLabel: `${testCount} tests · ${passRateText}`,
        KpiValue: passRateText,
        BadgeText: benchmarkBadge,
        FootText: [
          m?.TrialsCount != null ? `trials: ${m.TrialsCount}` : null,
          m?.EnabledModelCount != null ? `${m.EnabledModelCount} models` : null,
        ].filter(Boolean).join(' · ') || 'No trial data yet',
        Health: benchmarkHealth,
        Tooltip: 'Jump to Model Matrix & Suites',
      },
      {
        Key: 'calibrate',
        StepLabel: '4 · Calibrate',
        Title: 'Judges & Calibration',
        Icon: 'fa-solid fa-scale-balanced',
        StatLabel: calibrateStat,
        KpiValue: kappaText,
        BadgeText: calibrateBadge,
        FootText: m?.CalibrateComparisonLabel ?? 'DecisionJudge ↔ LLMJudge',
        Health: calibrateHealth,
        Tooltip: 'Jump to Judges & Calibration',
      },
      {
        Key: 'deploy',
        StepLabel: '5 · Deploy',
        Title: 'Live Canary',
        Icon: 'fa-solid fa-heart-pulse',
        StatLabel: losingCount > 0 ? `${canaryStat} · ${losingCount} loop` : canaryStat,
        KpiValue: canaryBadge,
        BadgeText: canaryBadge,
        FootText: m?.CanaryStatus ? `${losingCount} losing run${losingCount === 1 ? '' : 's'} → MJ: Tests` : 'No active canary experiment',
        Health: canaryHealth,
        Tooltip: 'Jump to Live AI Canaries',
      },
    ];
  }

  private restorePreferences(): void {
    if (this._mode === 'topology' || this.topologyExpandedSupplied) {
      return;
    }
    try {
      const raw = UserInfoEngine.Instance.GetSetting(EVAL_FLYWHEEL_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as EvalFlywheelPreferences;
      if (typeof parsed.TopologyExpanded === 'boolean') {
        this._topologyExpanded = parsed.TopologyExpanded;
        this.cdr.markForCheck();
      }
    } catch {
      // Ignore malformed persisted settings cleanly
    }
  }

  private persistPreferences(): void {
    const payload: EvalFlywheelPreferences = {
      TopologyExpanded: this._topologyExpanded,
    };
    try {
      UserInfoEngine.Instance.SetSettingDebounced(EVAL_FLYWHEEL_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // Non-fatal in headless tests without initialized UserInfoEngine
    }
  }
}
