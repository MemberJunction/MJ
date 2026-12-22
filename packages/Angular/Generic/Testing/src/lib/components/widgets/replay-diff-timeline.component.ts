/**
 * @fileoverview Standalone L1/L2 `<mj-replay-diff-timeline>` widget presenting step-by-step
 * original vs forked Run Tape diff timelines with an interactive decision-fork trigger hook.
 *
 * - Binds cleanly to `Testing.ForkDecision` via `this.ProviderToUse`.
 * - Persists user preferences strictly via `UserInfoEngine.Instance` (`MJ: User Settings`).
 * - Zero `@angular/router` imports, zero `localStorage`/`sessionStorage`, semantic `--mj-*` tokens only.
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
import { FormsModule } from '@angular/forms';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJEmptyStateComponent,
} from '@memberjunction/ng-ui-components';
import {
  TestingForkDecisionOperation,
  type DecisionForkDiffEvent,
  type DecisionForkEventKind,
  type DecisionForkResult,
  type DecisionForkSwappedOverrides,
  type InspectableRunEntity,
  type RunTape,
  type RunTapeValue,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key used to persist `<mj-replay-diff-timeline>` preferences. */
export const REPLAY_DIFF_TIMELINE_PREFS_KEY = 'mj.testing.replayDiffTimeline.prefs.v1' as const;

/** Typed UI preferences persisted via `UserInfoEngine.Instance`. */
export interface ReplayDiffTimelinePreferences {
  ShowUnchanged: boolean;
  EventFilter: 'all' | DecisionForkEventKind;
}

const DEFAULT_PREFS: ReplayDiffTimelinePreferences = {
  ShowUnchanged: true,
  EventFilter: 'all',
};

const EVENT_FILTERS: ReadonlyArray<ReplayDiffTimelinePreferences['EventFilter']> = [
  'all',
  'overridden',
  'not_evaluated',
  'blocked_side_effect',
  'diverged',
  'downstream_impacted',
  'unchanged',
];

function formatPreviewJson(value: RunTapeValue): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Step-by-step original vs forked Run Tape diff timeline widget with interactive fork controls.
 */
@Component({
  selector: 'mj-replay-diff-timeline',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MJAlertComponent,
    MJButtonDirective,
    MJEmptyStateComponent,
  ],
  templateUrl: './replay-diff-timeline.component.html',
  styleUrls: ['./replay-diff-timeline.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReplayDiffTimelineComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() set SourceEntity(value: InspectableRunEntity | null) {
    if (this._sourceEntity === value) {
      return;
    }
    this._sourceEntity = value;
    this.onSourceChanged();
  }
  get SourceEntity(): InspectableRunEntity | null {
    return this._sourceEntity;
  }

  @Input() set SourceRunId(value: string | null) {
    if (this._sourceRunId === value) {
      return;
    }
    this._sourceRunId = value;
    this.onSourceChanged();
  }
  get SourceRunId(): string | null {
    return this._sourceRunId;
  }

  @Input() set BaseTape(value: RunTape | null) {
    if (this._baseTape === value) {
      return;
    }
    this._baseTape = value;
    this.onSourceChanged();
  }
  get BaseTape(): RunTape | null {
    return this._baseTape;
  }

  @Input() set ForkResult(value: DecisionForkResult | null) {
    this._forkResult = value;
    if (value && value.DiffEvents.length > 0 && this.SelectedStepNumber === null) {
      const firstChanged = value.DiffEvents.find((e) => e.EventKind !== 'unchanged');
      this.SelectedStepNumber = firstChanged?.StepNumber ?? value.DiffEvents[0].StepNumber;
    }
    this.cdr.markForCheck();
  }
  get ForkResult(): DecisionForkResult | null {
    return this._forkResult;
  }

  @Output() ForkCompleted = new EventEmitter<DecisionForkResult>();
  @Output() StepSelected = new EventEmitter<DecisionForkDiffEvent>();
  @Output() PromoteRequested = new EventEmitter<RunTape>();

  public readonly EventFilters = EVENT_FILTERS;

  public ForkedFromStep = 1;
  public ModelOverride = '';
  public PromptOverride = '';
  public PolicyOverride = '';
  public SkillIdsText = '';

  public IsForking = false;
  public ErrorMessage: string | null = null;
  public SelectedStepNumber: number | null = null;
  public ShowUnchanged = DEFAULT_PREFS.ShowUnchanged;
  public EventFilter: ReplayDiffTimelinePreferences['EventFilter'] = DEFAULT_PREFS.EventFilter;
  public PrefsStatusLabel = '';

  private _sourceEntity: InspectableRunEntity | null = null;
  private _sourceRunId: string | null = null;
  private _baseTape: RunTape | null = null;
  private _forkResult: DecisionForkResult | null = null;
  private initialized = false;
  private forkRequestSeq = 0;

  public ngOnInit(): void {
    this.initialized = true;
    this.loadPreferences();
    if (this._baseTape && this._baseTape.Steps.length > 0) {
      this.ForkedFromStep = this.AvailableStepNumbers[0] ?? 1;
    }
  }

  /** Step numbers selectable as the decision-fork divergence point. */
  public get AvailableStepNumbers(): number[] {
    const tape = this.BaseTape ?? this._forkResult?.BaseTape ?? null;
    if (!tape) {
      return [];
    }
    return [...tape.Steps].sort((a, b) => a.StepNumber - b.StepNumber).map((s) => s.StepNumber);
  }

  /** `true` when at least one swap override has been provided. */
  public get HasOverride(): boolean {
    return Boolean(
      this.ModelOverride.trim()
      || this.PromptOverride.trim()
      || this.PolicyOverride.trim()
      || this.SkillIdsText.trim(),
    );
  }

  /** `true` when the Run Fork button can be invoked. */
  public get CanRunFork(): boolean {
    return Boolean(
      !this.IsForking
      && this.HasOverride
      && this.ForkedFromStep >= 1
      && (this.BaseTape || (this.SourceEntity && this.SourceRunId)),
    );
  }

  /** Filtered diff events matching the active event filter and ShowUnchanged toggle. */
  public get VisibleDiffEvents(): DecisionForkDiffEvent[] {
    const events = this._forkResult?.DiffEvents ?? [];
    return events.filter((event) => {
      if (this.EventFilter !== 'all' && event.EventKind !== this.EventFilter) {
        return false;
      }
      if (!this.ShowUnchanged && this.EventFilter === 'all' && event.EventKind === 'unchanged') {
        return false;
      }
      return true;
    });
  }

  /** Currently expanded diff event detail, if any. */
  public get SelectedEvent(): DecisionForkDiffEvent | null {
    const events = this._forkResult?.DiffEvents ?? [];
    if (this.SelectedStepNumber === null) {
      return null;
    }
    return events.find((e) => e.StepNumber === this.SelectedStepNumber) ?? null;
  }

  /** Executes a restricted, non-mutating fork via `Testing.ForkDecision`. */
  public async RunFork(): Promise<void> {
    if (!this.CanRunFork) {
      return;
    }
    const requestSeq = ++this.forkRequestSeq;
    this.ErrorMessage = null;
    this.IsForking = true;
    this.cdr.markForCheck();

    const overrides = this.buildOverrides();
    try {
      const op = new TestingForkDecisionOperation();
      const result = await op.Execute(
        {
          ...(this.BaseTape ? { Tape: this.BaseTape } : {}),
          ...(this.SourceEntity ? { SourceEntity: this.SourceEntity } : {}),
          ...(this.SourceRunId ? { SourceRunId: this.SourceRunId } : {}),
          ForkedFromStep: this.ForkedFromStep,
          SwappedOverrides: overrides,
          ExpectedBaseDigestSha256: this.BaseTape?.SourceDigestSha256,
        },
        { provider: this.ProviderToUse },
      );
      if (requestSeq !== this.forkRequestSeq) {
        return;
      }
      if (!result.Success || !result.Output) {
        this.ErrorMessage = result.ErrorMessage ?? 'Decision fork failed.';
        return;
      }
      this.ForkResult = result.Output;
      this.ForkCompleted.emit(result.Output);
    } catch (error) {
      if (requestSeq !== this.forkRequestSeq) {
        return;
      }
      this.ErrorMessage = error instanceof Error ? error.message : 'Unexpected error executing decision fork.';
    } finally {
      if (requestSeq === this.forkRequestSeq) {
        this.IsForking = false;
        this.cdr.markForCheck();
      }
    }
  }

  /** Selects a diff event row and emits `StepSelected`. */
  public SelectEvent(event: DecisionForkDiffEvent): void {
    this.SelectedStepNumber = event.StepNumber;
    this.StepSelected.emit(event);
    this.cdr.markForCheck();
  }

  /** Updates and persists `ShowUnchanged` via `UserInfoEngine.Instance`. */
  public OnShowUnchangedChange(value: boolean): void {
    this.ShowUnchanged = value;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Updates and persists `EventFilter` via `UserInfoEngine.Instance`. */
  public OnEventFilterChange(filter: ReplayDiffTimelinePreferences['EventFilter']): void {
    this.EventFilter = filter;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Emits the forked tape for downstream manual promotion. */
  public RequestPromoteFork(): void {
    if (this._forkResult?.ForkedTape) {
      this.PromoteRequested.emit(this._forkResult.ForkedTape);
    }
  }

  /** Formats a JSON payload for side-by-side output comparison. */
  public FormatOutput(value: RunTapeValue): string {
    return formatPreviewJson(value);
  }

  /** `true` when the fork ran without an evaluator so override steps are not evaluated. */
  public get IsSimulatedOnly(): boolean {
    return this._forkResult?.ForkedTape?.Metadata?.simulatedOnly === true;
  }

  /** Human-readable label for a diff event classification badge. */
  public EventKindLabel(kind: DecisionForkEventKind): string {
    switch (kind) {
      case 'overridden':
        return 'Overridden';
      case 'not_evaluated':
        return 'Not evaluated';
      case 'blocked_side_effect':
        return 'Blocked Side Effect';
      case 'diverged':
        return 'Diverged';
      case 'downstream_impacted':
        return 'Downstream';
      case 'unchanged':
      default:
        return 'Unchanged';
    }
  }

  private onSourceChanged(): void {
    if (!this.initialized) {
      return;
    }
    this.forkRequestSeq++;
    this._forkResult = null;
    this.SelectedStepNumber = null;
    this.ErrorMessage = null;
    this.IsForking = false;
    this.ForkedFromStep = this.AvailableStepNumbers[0] ?? 1;
    this.cdr.markForCheck();
  }

  private buildOverrides(): DecisionForkSwappedOverrides {
    const skillIds = this.SkillIdsText
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    return {
      ...(this.ModelOverride.trim() ? { modelId: this.ModelOverride.trim() } : {}),
      ...(this.PromptOverride.trim() ? { promptId: this.PromptOverride.trim() } : {}),
      ...(this.PolicyOverride.trim() ? { policyId: this.PolicyOverride.trim() } : {}),
      ...(skillIds.length > 0 ? { skillIds } : {}),
    };
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(REPLAY_DIFF_TIMELINE_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<ReplayDiffTimelinePreferences>;
      if (typeof parsed.ShowUnchanged === 'boolean') {
        this.ShowUnchanged = parsed.ShowUnchanged;
      }
      if (parsed.EventFilter && EVENT_FILTERS.includes(parsed.EventFilter)) {
        this.EventFilter = parsed.EventFilter;
      }
      this.PrefsStatusLabel = 'Prefs loaded via UserInfoEngine';
    } catch {
      // Ignore malformed stored preferences and retain defaults.
    }
  }

  private persistPreferences(): void {
    const payload: ReplayDiffTimelinePreferences = {
      ShowUnchanged: this.ShowUnchanged,
      EventFilter: this.EventFilter,
    };
    try {
      UserInfoEngine.Instance.SetSettingDebounced(
        REPLAY_DIFF_TIMELINE_PREFS_KEY,
        JSON.stringify(payload),
      );
      this.PrefsStatusLabel = 'Saved via UserInfoEngine';
    } catch {
      // Keep UI responsive when settings storage is unavailable in isolated contexts.
    }
  }
}
