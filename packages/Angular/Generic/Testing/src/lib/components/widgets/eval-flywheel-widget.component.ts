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
export type EvalFlywheelHealth = 'ok' | 'warn' | 'err';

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
  DiagnosticBundles?: number;
  PendingProposals?: number;
  TestCount?: number;
  PassRatePct?: number | null;
  TrialsCount?: number | null;
  EnabledModelCount?: number | null;
  OpenConflicts?: number;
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

  /** Emitted when the user selects any flywheel stage pill or topology node. */
  @Output() StageSelected = new EventEmitter<EvalFlywheelStageKey>();

  /** Emitted whenever the Executive Topology drawer is expanded or collapsed. */
  @Output() TopologyExpandedChange = new EventEmitter<boolean>();

  public ngOnInit(): void {
    this.restorePreferences();
  }

  /** Effective stages rendered in both pill bar and topology grid. */
  public get ResolvedStages(): readonly EvalFlywheelStage[] {
    if (this._stages.length > 0) {
      return this._stages;
    }
    return this.buildDefaultStages(this._metrics);
  }

  /** Loop Integrity score (0..100) derived from stage health when not explicitly provided. */
  public get ComputedIntegrity(): number {
    if (this._loopIntegrityScore !== null && Number.isFinite(this._loopIntegrityScore)) {
      return Math.max(MIN_INTEGRITY_SCORE, Math.min(DEFAULT_INTEGRITY_OK, Math.round(this._loopIntegrityScore)));
    }
    const stages = this.ResolvedStages;
    let score = DEFAULT_INTEGRITY_OK;
    for (const stage of stages) {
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
    } else if (m.CanaryStatus === 'Paused') {
      parts.push(`Live canary ${m.CanaryName ?? ''} is paused on baseline fallback`.trim());
    } else {
      parts.push('Live canary routing is healthy');
    }
    const pending = m.PendingProposals ?? 0;
    const conflicts = m.OpenConflicts ?? 0;
    parts.push(`${pending} Eval Architect proposal${pending === 1 ? '' : 's'} and ${conflicts} judge conflict${conflicts === 1 ? '' : 's'} in human arbitration.`);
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
    const pendingProposals = m?.PendingProposals ?? 0;
    const testCount = m?.TestCount ?? 0;
    const passRateText = m?.PassRatePct != null ? `${m.PassRatePct.toFixed(1)}%` : '—';
    const openConflicts = m?.OpenConflicts ?? 0;
    const kappaText = m?.JudgeKappa != null ? `κ=${m.JudgeKappa.toFixed(2)}` : 'κ=—';
    const canaryPaused = m?.CanaryStatus === 'Paused' || m?.CanaryStatus === 'Killed';
    const srmTriggered = m?.CanarySrmTriggered === true;
    const losingCount = m?.LosingRunCount ?? 0;

    let canaryHealth: EvalFlywheelHealth = 'ok';
    let canaryStat = 'Idle';
    let canaryBadge = 'Ready';
    if (canaryPaused) {
      canaryHealth = 'err';
      canaryStat = 'PAUSED 100% A';
      canaryBadge = m?.CanaryStatus ?? 'Paused';
    } else if (srmTriggered) {
      canaryHealth = 'warn';
      canaryStat = m?.CanarySrmPValue != null ? `SRM p=${m.CanarySrmPValue.toFixed(3)}` : 'SRM Alert';
      canaryBadge = 'SRM Alert';
    } else if (m?.CanaryProbBeatsPct != null) {
      canaryStat = `${m.CanaryProbBeatsPct.toFixed(1)}% P(B>A)`;
      canaryBadge = 'Healthy';
    } else if (m?.CanaryStatus === 'Running') {
      canaryStat = 'Running';
      canaryBadge = 'Healthy';
    }

    return [
      {
        Key: 'observe',
        StepLabel: '1 · Observe',
        Title: 'Prod Runs',
        Icon: 'fa-solid fa-satellite-dish',
        StatLabel: `${totalRuns.toLocaleString()} · ${failedRuns} fails`,
        KpiValue: totalRuns.toLocaleString(),
        BadgeText: 'PII Clean',
        FootText: `${failedRuns} failure${failedRuns === 1 ? '' : 's'}${m?.DiagnosticBundles ? ` · ${m.DiagnosticBundles} .mjdiag` : ''}`,
        Health: 'ok',
        Tooltip: 'Jump to Runs & Run Tape Diff',
      },
      {
        Key: 'synthesize',
        StepLabel: '2 · Synthesize',
        Title: 'Eval Architect',
        Icon: 'fa-solid fa-wand-magic-sparkles',
        StatLabel: `${pendingProposals} pending`,
        KpiValue: String(pendingProposals),
        BadgeText: pendingProposals > 0 ? `${pendingProposals} Pending` : 'Clear',
        FootText: 'Atomic BoundApprovalRequest',
        Health: pendingProposals > 0 ? 'warn' : 'ok',
        Tooltip: 'Open Eval Architect proposals drawer',
      },
      {
        Key: 'benchmark',
        StepLabel: '3 · Benchmark',
        Title: 'Offline Matrix',
        Icon: 'fa-solid fa-table-cells',
        StatLabel: `${testCount} tests · ${passRateText}`,
        KpiValue: passRateText,
        BadgeText: 'Eligible',
        FootText: `trials: ${m?.TrialsCount ?? 1}${m?.EnabledModelCount != null ? ` · ${m.EnabledModelCount} models` : ''}`,
        Health: 'ok',
        Tooltip: 'Jump to Model Matrix & Suites',
      },
      {
        Key: 'calibrate',
        StepLabel: '4 · Calibrate',
        Title: 'Judges & Calibration',
        Icon: 'fa-solid fa-scale-balanced',
        StatLabel: `${openConflicts} open · ${kappaText}`,
        KpiValue: kappaText,
        BadgeText: openConflicts > 0 ? `${openConflicts} Open` : 'Aligned',
        FootText: 'DecisionJudge ↔ LLMJudge',
        Health: openConflicts > 0 ? 'warn' : 'ok',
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
        FootText: `${losingCount} losing run${losingCount === 1 ? '' : 's'} → MJ: Tests`,
        Health: canaryHealth,
        Tooltip: 'Jump to Live AI Canaries',
      },
    ];
  }

  private restorePreferences(): void {
    if (this._mode === 'topology') {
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
