/**
 * @fileoverview Standalone L1/L2 `<mj-run-tape-viewer>` widget for inspecting PII-redacted
 * Run Tapes, fidelity guarantees, proof verification badges, and base-vs-replay step diffs.
 *
 * Persists layout/display preferences strictly through `UserInfoEngine.Instance`
 * (`MJ: User Settings`) — never `localStorage` or `sessionStorage`.
 * Zero `@angular/router` or Explorer dependencies.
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
  MJSplitPaneComponent,
} from '@memberjunction/ng-ui-components';
import {
  TestingInspectEvidenceOperation,
  type InspectableRunEntity,
  type RunTape,
  type RunTapeFidelityMode,
  type RunTapeSourceEntity,
  type RunTapeStep,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key used to persist `<mj-run-tape-viewer>` preferences. */
export const RUN_TAPE_VIEWER_PREFS_KEY = 'mj.testing.runTapeViewer.prefs.v1' as const;

/** View mode for the right-hand step inspection panel. */
export type RunTapeViewerMode = 'diff' | 'raw';

/** Typed UI preferences persisted via `UserInfoEngine.Instance`. */
export interface RunTapeViewerPreferences {
  ProofMode: boolean;
  SelectedFidelity: RunTapeFidelityMode;
  SplitPct: number;
  ViewMode: RunTapeViewerMode;
}

/** Event emitted when the user triggers a restricted decision fork from a tape step. */
export interface RunTapeForkRequest {
  SourceEntity: RunTapeSourceEntity;
  SourceRunId: string;
  StepNumber: number;
  Fidelity: RunTapeFidelityMode;
}

/** Event emitted when the user requests promoting a redacted tape into a test. */
export interface RunTapePromoteRequest {
  Tape: RunTape;
  StepNumber: number;
}

/** One classified line inside the side-by-side step JSON diff view. */
export interface RunTapeDiffLine {
  Text: string;
  Kind: 'same' | 'removed' | 'added';
}

/** One merged timeline row representing a step in the base tape, comparison tape, or both. */
export interface RunTapeTimelineEntry {
  StepNumber: number;
  StepName: string;
  StepType: RunTapeStep['StepType'];
  DurationMS: number;
  BaseStep: RunTapeStep | null;
  ComparisonStep: RunTapeStep | null;
  DiffStatus: 'base-only' | 'same' | 'modified' | 'added' | 'removed';
  Diverged: boolean;
}

const DEFAULT_SPLIT_PCT = 32; // Default left timeline pane width percentage
const MIN_SPLIT_PCT = 20; // Minimum draggable timeline width percentage
const MAX_SPLIT_PCT = 60; // Maximum draggable timeline width percentage

const DEFAULT_PREFS: RunTapeViewerPreferences = {
  ProofMode: true,
  SelectedFidelity: 'RecordedReplay',
  SplitPct: DEFAULT_SPLIT_PCT,
  ViewMode: 'diff',
};

const FIDELITY_MODES: readonly RunTapeFidelityMode[] = [
  'InspectOnly',
  'RecordedReplay',
  'DecisionFork',
  'SubstrateSandbox',
];

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ACCESS_OR_MISSING_PATTERN = /not found|access|denied|permission|unauthorized|forbidden|rls|row-level|cannot read\b(?!\s+properties\b)|does not exist/i;

function classifyEvidenceError(raw: string): {
  Variant: 'info' | 'error';
  Title: string;
  Message: string;
  Detail: string | null;
} {
  if (ACCESS_OR_MISSING_PATTERN.test(raw)) {
    return {
      Variant: 'info',
      Title: 'Run tape unavailable',
      Message: 'This execution record is not accessible with your current permissions or could not be found.',
      Detail: raw,
    };
  }
  const hasUuid = UUID_PATTERN.test(raw);
  UUID_PATTERN.lastIndex = 0;
  const cleaned = hasUuid
    ? raw.replace(UUID_PATTERN, '').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim()
    : raw;
  return {
    Variant: 'error',
    Title: 'Unable to load Run Tape',
    Message: cleaned || 'Unable to load Run Tape evidence.',
    Detail: hasUuid ? raw : null,
  };
}

function isInspectableEntity(entity: RunTapeSourceEntity | null): entity is InspectableRunEntity {
  return entity === 'MJ: AI Agent Runs' || entity === 'MJ: AI Prompt Runs';
}

function clampSplitPct(pct: number): number {
  if (!Number.isFinite(pct)) {
    return DEFAULT_SPLIT_PCT;
  }
  return Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, Math.round(pct)));
}

function buildStepDiffPayload(step: RunTapeStep): Record<string, unknown> {
  return {
    stepNumber: step.StepNumber,
    stepName: step.StepName,
    stepType: step.StepType,
    status: step.Status,
    success: step.Success,
    input: step.Input,
    output: step.Output,
    payloadAtStart: step.PayloadAtStart,
    payloadAtEnd: step.PayloadAtEnd,
    errorMessage: step.ErrorMessage,
  };
}

function formatJsonBlock(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 2);
  } catch {
    return String(value ?? '');
  }
}

function buildDiffLines(baseText: string, comparisonText: string): {
  BaseLines: RunTapeDiffLine[];
  ComparisonLines: RunTapeDiffLine[];
} {
  const baseRows = baseText.split('\n');
  const compRows = comparisonText.split('\n');
  const maxLen = Math.max(baseRows.length, compRows.length);
  const baseLines: RunTapeDiffLine[] = [];
  const comparisonLines: RunTapeDiffLine[] = [];

  for (let i = 0; i < maxLen; i++) {
    const b = i < baseRows.length ? baseRows[i] : '';
    const c = i < compRows.length ? compRows[i] : '';
    if (b === c) {
      baseLines.push({ Text: b, Kind: 'same' });
      comparisonLines.push({ Text: c, Kind: 'same' });
    } else {
      baseLines.push({ Text: b, Kind: i < baseRows.length ? 'removed' : 'same' });
      comparisonLines.push({ Text: c, Kind: i < compRows.length ? 'added' : 'same' });
    }
  }
  return { BaseLines: baseLines, ComparisonLines: comparisonLines };
}

/**
 * Standalone reusable L1/L2 widget for viewing deterministic, PII-redacted Run Tapes
 * and step-by-step diffs.
 */
@Component({
  standalone: true,
  selector: 'mj-run-tape-viewer',
  imports: [CommonModule, FormsModule, MJButtonDirective, MJEmptyStateComponent, MJAlertComponent, MJSplitPaneComponent],
  templateUrl: './run-tape-viewer.component.html',
  styleUrls: ['./run-tape-viewer.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunTapeViewerComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _tape: RunTape | null = null;
  private _comparisonTape: RunTape | null = null;
  private _sourceEntity: RunTapeSourceEntity | null = null;
  private _sourceRunId: string | null = null;
  private _redactionProfileId: string | null = null;
  private _forkAtStep: number | null = null;
  private _proofModeOverride: boolean | null = null;
  private isInitialized = false;
  private activeLoadToken = 0;

  /** Pre-loaded Run Tape. When provided, no remote `Testing.InspectEvidence` request is issued. */
  @Input()
  set Tape(value: RunTape | null) {
    if (value !== this._tape) {
      this._tape = value;
      this.activeLoadToken++;
      this.IsLoading = false;
      this.resetState();
      if (value) {
        this.applyLoadedTape(value);
      } else if (this.isInitialized && this._sourceEntity && this._sourceRunId) {
        void this.LoadEvidence();
      }
      this.cdr.markForCheck();
    }
  }
  get Tape(): RunTape | null {
    return this._tape;
  }

  /** Optional comparison / forked Run Tape rendered side-by-side against `Tape`. */
  @Input()
  set ComparisonTape(value: RunTape | null) {
    if (value !== this._comparisonTape) {
      this._comparisonTape = value;
      this.recomputeTimeline();
      this.reconcileSelectedEntry();
      this.recomputeDiffLines();
      this.cdr.markForCheck();
    }
  }
  get ComparisonTape(): RunTape | null {
    return this._comparisonTape;
  }

  /** Source entity to inspect via `Testing.InspectEvidence` when `Tape` is omitted. */
  @Input()
  set SourceEntity(value: RunTapeSourceEntity | null) {
    if (value !== this._sourceEntity) {
      this._sourceEntity = value;
      if (this.isInitialized && !this._tape) {
        this.activeLoadToken++;
        this.IsLoading = false;
        this.resetState();
        if (this._sourceEntity && this._sourceRunId) {
          void this.LoadEvidence();
        }
        this.cdr.markForCheck();
      }
    }
  }
  get SourceEntity(): RunTapeSourceEntity | null {
    return this._sourceEntity;
  }

  /** Source run UUID to inspect via `Testing.InspectEvidence` when `Tape` is omitted. */
  @Input()
  set SourceRunId(value: string | null) {
    if (value !== this._sourceRunId) {
      this._sourceRunId = value;
      if (this.isInitialized && !this._tape) {
        this.activeLoadToken++;
        this.IsLoading = false;
        this.resetState();
        if (this._sourceEntity && this._sourceRunId) {
          void this.LoadEvidence();
        }
        this.cdr.markForCheck();
      }
    }
  }
  get SourceRunId(): string | null {
    return this._sourceRunId;
  }

  /** Optional redaction profile identifier forwarded to `Testing.InspectEvidence`. */
  @Input()
  set RedactionProfileId(value: string | null) {
    this._redactionProfileId = value;
  }
  get RedactionProfileId(): string | null {
    return this._redactionProfileId;
  }

  /** Highlighted fork step number (1-based). */
  @Input()
  set ForkAtStep(value: number | null) {
    this._forkAtStep = value;
    if (value !== null && this.TimelineEntries.length > 0) {
      const match = this.TimelineEntries.find((e) => e.StepNumber === value);
      if (match) {
        this.applySelectedEntry(match);
      }
    }
    this.cdr.markForCheck();
  }
  get ForkAtStep(): number | null {
    return this._forkAtStep;
  }

  /** Optional external override for Proof Mode banner visibility. */
  @Input()
  set ProofMode(value: boolean | null) {
    this._proofModeOverride = value;
    if (value !== null) {
      this.Prefs = { ...this.Prefs, ProofMode: value };
    }
    this.cdr.markForCheck();
  }
  get ProofMode(): boolean | null {
    return this._proofModeOverride;
  }

  /** Whether to show Fork / Promote action buttons in the header. */
  @Input() ShowActions = true;

  /** Fired when the user selects a step from the timeline. */
  @Output() StepSelected = new EventEmitter<RunTapeStep>();

  /** Fired when the user requests a restricted decision fork at a step. */
  @Output() ForkRequested = new EventEmitter<RunTapeForkRequest>();

  /** Fired when the user requests promoting the redacted tape into a test. */
  @Output() PromoteRequested = new EventEmitter<RunTapePromoteRequest>();

  /** Fired after `Testing.InspectEvidence` successfully returns a tape. */
  @Output() TapeLoaded = new EventEmitter<RunTape>();

  /** Fired when `Testing.InspectEvidence` fails. */
  @Output() LoadError = new EventEmitter<string>();

  public readonly FidelityModes = FIDELITY_MODES;
  public readonly DefaultSplitPct = DEFAULT_SPLIT_PCT;
  public readonly MinSplitPct = MIN_SPLIT_PCT;
  public readonly MaxSplitPct = MAX_SPLIT_PCT;
  public ActiveTape: RunTape | null = null;
  public TimelineEntries: RunTapeTimelineEntry[] = [];
  public SelectedEntry: RunTapeTimelineEntry | null = null;
  public SelectedStep: RunTapeStep | null = null;
  public BaseLines: RunTapeDiffLine[] = [];
  public ComparisonLines: RunTapeDiffLine[] = [];
  public RawStepJson = '';
  public IsLoading = false;
  public ErrorMessage: string | null = null;
  public ErrorVariant: 'info' | 'error' = 'error';
  public ErrorTitle = 'Unable to load Run Tape';
  public ErrorDetail: string | null = null;
  public FlsRedactedFields: string[] = [];
  public EntityFlsApplied = false;
  public Truncated = false;
  public Prefs: RunTapeViewerPreferences = { ...DEFAULT_PREFS };
  public PrefsStatusLabel = 'Defaults';

  public ngOnInit(): void {
    this.loadPreferences();
    this.isInitialized = true;
    if (this._tape) {
      this.applyLoadedTape(this._tape);
    } else if (this._sourceEntity && this._sourceRunId) {
      void this.LoadEvidence();
    }
    this.cdr.markForCheck();
  }

  /** Returns `true` when an explicit comparison/fork tape was provided via `[ComparisonTape]`. */
  public get HasComparisonTape(): boolean {
    return this._comparisonTape !== null;
  }

  /** Returns count of steps present in `ComparisonTape` but missing from `ActiveTape`. */
  public get AddedStepCount(): number {
    return this.TimelineEntries.filter((e) => e.DiffStatus === 'added').length;
  }

  /** Returns the current selected entry's base step, if present in `ActiveTape`. */
  public get ActiveBaseStep(): RunTapeStep | null {
    return this.SelectedEntry?.BaseStep ?? null;
  }

  /** Returns the current selected entry's comparison counterpart, if `ComparisonTape` is supplied. */
  public get ActiveComparisonStep(): RunTapeStep | null {
    if (!this._comparisonTape) {
      return null;
    }
    return this.SelectedEntry?.ComparisonStep ?? null;
  }

  /**
   * Returns the human-readable execution guarantee banner copy derived strictly from the
   * **loaded tape's own recorded fidelity** (`ActiveTape.Fidelity`) — never from saved UI preferences.
   */
  public get FidelityBannerText(): string {
    if (!this.ActiveTape) {
      return '';
    }
    const forkStep = this._forkAtStep ?? this.SelectedStep?.StepNumber ?? 1;
    switch (this.ActiveTape.Fidelity) {
      case 'InspectOnly':
        return 'InspectOnly · Zero execution, zero external side effects (read-only trace view).';
      case 'RecordedReplay':
        return 'RecordedReplay · Deterministic tape playback; recorded tool outputs replayed verbatim (0 side effects).';
      case 'DecisionFork':
        return `Restricted DecisionFork · Swapped model/prompt evaluated at Step ${forkStep}; external writes strictly disabled.`;
      case 'SubstrateSandbox':
        return "SubstrateSandbox · Isolated container execution with NetworkPolicy: 'none' and zero host mounts.";
      default:
        return `Tape fidelity: ${String(this.ActiveTape.Fidelity)}`;
    }
  }

  /** Returns the `<mj-alert>` variant matching the loaded tape's recorded fidelity mode. */
  public get FidelityAlertVariant(): 'info' | 'success' | 'warning' {
    switch (this.ActiveTape?.Fidelity) {
      case 'RecordedReplay':
        return 'success';
      case 'DecisionFork':
        return 'warning';
      case 'InspectOnly':
      case 'SubstrateSandbox':
      default:
        return 'info';
    }
  }

  /** Loads the source run through `Testing.InspectEvidence` via the component's bound provider. */
  public async LoadEvidence(): Promise<void> {
    if (!this._sourceEntity || !this._sourceRunId) {
      return;
    }
    const token = ++this.activeLoadToken;
    this.resetState();

    if (!isInspectableEntity(this._sourceEntity)) {
      this.IsLoading = false;
      this.ErrorMessage = `Cannot inspect '${this._sourceEntity}' remotely. Supply a pre-loaded Tape input.`;
      this.LoadError.emit(this.ErrorMessage);
      this.cdr.markForCheck();
      return;
    }

    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const op = new TestingInspectEvidenceOperation();
      const result = await op.Execute(
        {
          SourceEntity: this._sourceEntity,
          SourceRunId: this._sourceRunId,
          RedactionProfileId: this._redactionProfileId ?? undefined,
          IncludeSteps: true,
        },
        {
          provider: this.ProviderToUse,
          user: this.ProviderToUse.CurrentUser,
        },
      );
      if (token !== this.activeLoadToken) {
        return;
      }
      if (!result.Success || !result.Output) {
        this.resetState();
        this.applyEvidenceError(result.ErrorMessage ?? 'Unable to load Run Tape evidence.');
        return;
      }
      this.FlsRedactedFields = [...result.Output.RedactedFieldNames];
      this.EntityFlsApplied = result.Output.EntityFlsApplied;
      this.Truncated = result.Output.Truncated;
      this.applyLoadedTape(result.Output.Tape, true);
      this.TapeLoaded.emit(result.Output.Tape);
    } catch (error) {
      if (token !== this.activeLoadToken) {
        return;
      }
      this.resetState();
      this.applyEvidenceError(error instanceof Error ? error.message : String(error));
    } finally {
      if (token === this.activeLoadToken) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  /** Selects a merged timeline entry (base, modified, removed, or comparison-added step). */
  public SelectTimelineEntry(entry: RunTapeTimelineEntry): void {
    this.applySelectedEntry(entry);
    const emitted = entry.BaseStep ?? entry.ComparisonStep;
    if (emitted) {
      this.StepSelected.emit(emitted);
    }
    this.cdr.markForCheck();
  }

  /** Selects a step from the left timeline pane and refreshes diff/raw views. */
  public SelectStep(step: RunTapeStep): void {
    const entry = this.TimelineEntries.find((e) => e.StepNumber === step.StepNumber);
    if (entry) {
      this.applySelectedEntry(entry);
    } else {
      this.SelectedStep = step;
      this.SelectedEntry = {
        StepNumber: step.StepNumber,
        StepName: step.StepName,
        StepType: step.StepType,
        DurationMS: step.DurationMS,
        BaseStep: step,
        ComparisonStep: null,
        DiffStatus: 'base-only',
        Diverged: step.Diverged,
      };
      this.recomputeDiffLines();
    }
    this.StepSelected.emit(step);
    this.cdr.markForCheck();
  }

  /** Switches the active fidelity indicator and persists via `UserInfoEngine.Instance`. */
  public SetFidelity(mode: RunTapeFidelityMode): void {
    this.updatePreferences({ SelectedFidelity: mode });
  }

  /** Toggles Proof Mode verification banner visibility and persists via `UserInfoEngine.Instance`. */
  public ToggleProofMode(): void {
    this.updatePreferences({ ProofMode: !this.Prefs.ProofMode });
  }

  /** Switches between side-by-side Diff view and single-pane Raw JSON view. */
  public SetViewMode(mode: RunTapeViewerMode): void {
    this.updatePreferences({ ViewMode: mode });
  }

  /** Restores default layout/display preferences and persists via `UserInfoEngine.Instance`. */
  public ResetLayout(): void {
    this.Prefs = { ...DEFAULT_PREFS };
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Emits {@link ForkRequested} for the currently selected step. */
  public EmitForkRequest(): void {
    if (!this.ActiveTape || !this.SelectedStep) {
      return;
    }
    this.ForkRequested.emit({
      SourceEntity: this.ActiveTape.SourceEntity,
      SourceRunId: this.ActiveTape.SourceRunId,
      StepNumber: this.SelectedStep.StepNumber,
      Fidelity: this.Prefs.SelectedFidelity,
    });
  }

  /** Emits {@link PromoteRequested} for the active redacted tape and selected step. */
  public EmitPromoteRequest(): void {
    if (!this.ActiveTape) {
      return;
    }
    this.PromoteRequested.emit({
      Tape: this.ActiveTape,
      StepNumber: this.SelectedStep?.StepNumber ?? 1,
    });
  }

  /** Handles live split size changes emitted by `<mj-split-pane>`. */
  public OnSplitSizeChange(size: number): void {
    this.Prefs = { ...this.Prefs, SplitPct: clampSplitPct(size) };
    this.cdr.markForCheck();
  }

  /** Persists split size emitted by `<mj-split-pane>` on drag end, keyboard resize, or reset. */
  public OnSplitSizeSaved(size: number): void {
    this.updatePreferences({ SplitPct: clampSplitPct(size) });
  }

  private applyEvidenceError(rawMessage: string): void {
    const classified = classifyEvidenceError(rawMessage);
    this.ErrorVariant = classified.Variant;
    this.ErrorTitle = classified.Title;
    this.ErrorMessage = classified.Message;
    this.ErrorDetail = classified.Detail;
    this.LoadError.emit(classified.Message);
  }

  private resetState(): void {
    this.ActiveTape = null;
    this.TimelineEntries = [];
    this.SelectedEntry = null;
    this.SelectedStep = null;
    this.BaseLines = [];
    this.ComparisonLines = [];
    this.RawStepJson = '';
    this.ErrorMessage = null;
    this.ErrorVariant = 'error';
    this.ErrorTitle = 'Unable to load Run Tape';
    this.ErrorDetail = null;
    this.FlsRedactedFields = [];
    this.EntityFlsApplied = false;
    this.Truncated = false;
  }

  private applyLoadedTape(tape: RunTape, preserveFlsMetadata: boolean = false): void {
    this.ActiveTape = tape;
    this.ErrorMessage = null;
    if (!preserveFlsMetadata) {
      this.FlsRedactedFields = [...tape.Redaction.FlsRedactedFields];
      this.EntityFlsApplied = tape.Redaction.FlsRedactedFields.length > 0;
      this.Truncated = false;
    }
    this.recomputeTimeline();
    const preferredEntry = this._forkAtStep !== null
      ? this.TimelineEntries.find((e) => e.StepNumber === this._forkAtStep)
      : this.TimelineEntries[0];
    this.applySelectedEntry(preferredEntry ?? this.TimelineEntries[0] ?? null);
  }

  private applySelectedEntry(entry: RunTapeTimelineEntry | null): void {
    this.SelectedEntry = entry;
    this.SelectedStep = entry ? (entry.BaseStep ?? entry.ComparisonStep) : null;
    this.recomputeDiffLines();
  }

  private reconcileSelectedEntry(): void {
    if (this.TimelineEntries.length === 0) {
      this.SelectedEntry = null;
      this.SelectedStep = null;
      return;
    }
    if (this.SelectedEntry) {
      const match = this.TimelineEntries.find((e) => e.StepNumber === this.SelectedEntry?.StepNumber);
      if (match) {
        this.SelectedEntry = match;
        this.SelectedStep = match.BaseStep ?? match.ComparisonStep;
        return;
      }
    }
    this.SelectedEntry = this.TimelineEntries[0];
    this.SelectedStep = this.SelectedEntry.BaseStep ?? this.SelectedEntry.ComparisonStep;
  }

  private recomputeTimeline(): void {
    if (!this.ActiveTape) {
      this.TimelineEntries = [];
      return;
    }
    const baseByNum = new Map<number, RunTapeStep>();
    const stepNums = new Set<number>();
    for (const step of this.ActiveTape.Steps) {
      baseByNum.set(step.StepNumber, step);
      stepNums.add(step.StepNumber);
    }

    const compByNum = new Map<number, RunTapeStep>();
    if (this._comparisonTape) {
      for (const step of this._comparisonTape.Steps) {
        compByNum.set(step.StepNumber, step);
        stepNums.add(step.StepNumber);
      }
    }

    const sortedNums = Array.from(stepNums).sort((a, b) => a - b);
    this.TimelineEntries = sortedNums.map((num): RunTapeTimelineEntry => {
      const base = baseByNum.get(num) ?? null;
      const comp = compByNum.get(num) ?? null;
      if (!this._comparisonTape && base) {
        return {
          StepNumber: num,
          StepName: base.StepName,
          StepType: base.StepType,
          DurationMS: base.DurationMS,
          BaseStep: base,
          ComparisonStep: null,
          DiffStatus: 'base-only',
          Diverged: base.Diverged,
        };
      }
      if (base && comp) {
        const baseText = formatJsonBlock(buildStepDiffPayload(base));
        const compText = formatJsonBlock(buildStepDiffPayload(comp));
        const modified = baseText !== compText;
        return {
          StepNumber: num,
          StepName: comp.StepName || base.StepName,
          StepType: comp.StepType,
          DurationMS: comp.DurationMS,
          BaseStep: base,
          ComparisonStep: comp,
          DiffStatus: modified ? 'modified' : 'same',
          Diverged: modified || base.Diverged || comp.Diverged,
        };
      }
      if (base && !comp) {
        return {
          StepNumber: num,
          StepName: base.StepName,
          StepType: base.StepType,
          DurationMS: base.DurationMS,
          BaseStep: base,
          ComparisonStep: null,
          DiffStatus: 'removed',
          Diverged: true,
        };
      }
      const added = comp as RunTapeStep;
      return {
        StepNumber: num,
        StepName: added.StepName,
        StepType: added.StepType,
        DurationMS: added.DurationMS,
        BaseStep: null,
        ComparisonStep: added,
        DiffStatus: 'added',
        Diverged: true,
      };
    });
  }

  private recomputeDiffLines(): void {
    const entry = this.SelectedEntry;
    if (!entry) {
      this.BaseLines = [];
      this.ComparisonLines = [];
      this.RawStepJson = '';
      return;
    }

    const baseStep = entry.BaseStep;
    const compStep = this._comparisonTape ? entry.ComparisonStep : null;
    const primaryStep = baseStep ?? compStep;
    this.RawStepJson = primaryStep ? formatJsonBlock(buildStepDiffPayload(primaryStep)) : '';

    if (!this._comparisonTape) {
      this.BaseLines = this.RawStepJson.split('\n').map((Text) => ({ Text, Kind: 'same' as const }));
      this.ComparisonLines = [];
      return;
    }

    if (baseStep && !compStep) {
      const baseText = formatJsonBlock(buildStepDiffPayload(baseStep));
      this.BaseLines = baseText.split('\n').map((Text) => ({ Text, Kind: 'removed' as const }));
      this.ComparisonLines = [];
      return;
    }

    if (!baseStep && compStep) {
      const compText = formatJsonBlock(buildStepDiffPayload(compStep));
      this.BaseLines = [];
      this.ComparisonLines = compText.split('\n').map((Text) => ({ Text, Kind: 'added' as const }));
      return;
    }

    if (!baseStep || !compStep) {
      this.BaseLines = [];
      this.ComparisonLines = [];
      return;
    }

    const baseText = formatJsonBlock(buildStepDiffPayload(baseStep));
    const compText = formatJsonBlock(buildStepDiffPayload(compStep));
    const diff = buildDiffLines(baseText, compText);
    this.BaseLines = diff.BaseLines;
    this.ComparisonLines = diff.ComparisonLines;
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(RUN_TAPE_VIEWER_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<RunTapeViewerPreferences>;
      const fidelity = parsed.SelectedFidelity && FIDELITY_MODES.includes(parsed.SelectedFidelity)
        ? parsed.SelectedFidelity
        : DEFAULT_PREFS.SelectedFidelity;
      const viewMode: RunTapeViewerMode = parsed.ViewMode === 'raw' ? 'raw' : 'diff';
      this.Prefs = {
        ProofMode: typeof parsed.ProofMode === 'boolean' ? parsed.ProofMode : DEFAULT_PREFS.ProofMode,
        SelectedFidelity: fidelity,
        SplitPct: clampSplitPct(parsed.SplitPct ?? DEFAULT_PREFS.SplitPct),
        ViewMode: viewMode,
      };
      if (this._proofModeOverride !== null) {
        this.Prefs = { ...this.Prefs, ProofMode: this._proofModeOverride };
      }
      this.PrefsStatusLabel = 'Loaded from UserInfoEngine';
    } catch {
      this.Prefs = { ...DEFAULT_PREFS };
    }
  }

  private updatePreferences(patch: Partial<RunTapeViewerPreferences>): void {
    this.Prefs = { ...this.Prefs, ...patch };
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  private persistPreferences(): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(
        RUN_TAPE_VIEWER_PREFS_KEY,
        JSON.stringify(this.Prefs),
      );
      this.PrefsStatusLabel = 'Saved via UserInfoEngine';
    } catch {
      this.PrefsStatusLabel = 'Local session only';
    }
  }
}
