/**
 * @fileoverview Standalone L1/L2 `<mj-test-promotion-dialog>` widget for manually promoting
 * a failing run / Run Tape (including canary losing runs) into a validated, PII-scrubbed
 * `MJ: Tests` record with optional `MJ: Test Suite Tests` membership & cohort selection.
 *
 * - Write-free preview binds to `Testing.PreviewPromotion` via `this.ProviderToUse`.
 * - Explicit Confirm binds to `Testing.ApplyProposal` via `this.ProviderToUse`.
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
  TestingApplyProposalOperation,
  TestingPreviewPromotionOperation,
  type InspectableRunEntity,
  type PromotionApplyResult,
  type PromotionCohort,
  type PromotionOrigin,
  type PromotionPreviewResult,
  type PromotionRequest,
  type PromotionTestStatus,
  type RunTape,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key used to persist `<mj-test-promotion-dialog>` preferences. */
export const TEST_PROMOTION_DIALOG_PREFS_KEY = 'mj.testing.promotionDialog.prefs.v1' as const;

/** Suite option rendered in the target suite selector. */
export interface PromotionSuiteOption {
  ID: string;
  Name: string;
}

/** Typed UI preferences persisted via `UserInfoEngine.Instance`. */
export interface TestPromotionDialogPreferences {
  DefaultCohort: PromotionCohort;
  DefaultStatus: PromotionTestStatus;
  DefaultIsGate: boolean;
  DefaultWeight: number;
}

const DEFAULT_WEIGHT = 1; // Default relative suite score aggregation weight
const DEFAULT_PREFS: TestPromotionDialogPreferences = {
  DefaultCohort: 'Active',
  DefaultStatus: 'Pending',
  DefaultIsGate: false,
  DefaultWeight: DEFAULT_WEIGHT,
};

const COHORT_OPTIONS: readonly PromotionCohort[] = ['Active', 'HeldOut', 'Calibration'];
const STATUS_OPTIONS: readonly PromotionTestStatus[] = ['Pending', 'Active', 'Disabled'];

/**
 * Interactive manual promotion preview/confirm dialog widget.
 */
@Component({
  selector: 'mj-test-promotion-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MJAlertComponent,
    MJButtonDirective,
    MJEmptyStateComponent,
  ],
  templateUrl: './test-promotion-dialog.component.html',
  styleUrls: ['./test-promotion-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestPromotionDialogComponent extends BaseAngularComponent implements OnInit {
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

  @Input() set Tape(value: RunTape | null) {
    if (this._tape === value) {
      return;
    }
    this._tape = value;
    this.onSourceChanged();
  }
  get Tape(): RunTape | null {
    return this._tape;
  }

  @Input() Origin: PromotionOrigin = 'Manual';
  @Input() Suites: PromotionSuiteOption[] = [];
  @Input() ForkAtStep: number | null = null;
  @Input() Open = true;

  @Input() set InitialPreview(value: PromotionPreviewResult | null) {
    if (value) {
      this.previewRequestSeq++;
      this.IsLoadingPreview = false;
      this.applyPreviewState(value);
    }
  }

  @Output() PreviewLoaded = new EventEmitter<PromotionPreviewResult>();
  @Output() Promoted = new EventEmitter<PromotionApplyResult>();
  @Output() Cancelled = new EventEmitter<void>();

  public readonly CohortOptions = COHORT_OPTIONS;
  public readonly StatusOptions = STATUS_OPTIONS;

  public IsLoadingPreview = false;
  public IsApplying = false;
  public ErrorMessage: string | null = null;
  public Preview: PromotionPreviewResult | null = null;
  public PrefsStatusLabel = '';

  public DraftName = '';
  public DraftDescription = '';
  public DraftTagsText = '';
  public SelectedStatus: PromotionTestStatus = DEFAULT_PREFS.DefaultStatus;
  public SelectedSuiteId = '';
  public SelectedCohort: PromotionCohort = DEFAULT_PREFS.DefaultCohort;
  public SelectedWeight = DEFAULT_PREFS.DefaultWeight;
  public SelectedIsGate = DEFAULT_PREFS.DefaultIsGate;
  public SelectedIsAdvisory = false;

  private _sourceEntity: InspectableRunEntity | null = null;
  private _sourceRunId: string | null = null;
  private _tape: RunTape | null = null;
  private initialized = false;
  private reloadScheduled = false;
  private previewRequestSeq = 0;

  public ngOnInit(): void {
    this.initialized = true;
    this.loadPreferences();
    if (!this.Preview && (this.Tape || (this.SourceEntity && this.SourceRunId))) {
      void this.LoadPreview();
    }
  }

  /** `true` when PII redaction verification passed on the loaded preview. */
  public get IsPiiVerifiedClean(): boolean {
    return this.Preview?.RedactionSummary?.VerifiedClean === true;
  }

  /** `true` when the user may click Confirm Promote. */
  public get CanConfirm(): boolean {
    return Boolean(
      this.Preview?.Valid
      && this.IsPiiVerifiedClean
      && !this.IsLoadingPreview
      && !this.IsApplying
      && this.DraftName.trim().length > 0,
    );
  }

  /** Total count of redacted PII/secret values reported in the preview badge. */
  public get TotalRedactedHits(): number {
    return this.Preview?.RedactionSummary?.Hits.Total ?? 0;
  }

  /** Runs write-free `Testing.PreviewPromotion` via `this.ProviderToUse`. */
  public async LoadPreview(): Promise<void> {
    const requestSeq = ++this.previewRequestSeq;
    this.ErrorMessage = null;
    this.IsLoadingPreview = true;
    this.cdr.markForCheck();

    try {
      const op = new TestingPreviewPromotionOperation();
      const result = await op.Execute(this.buildRequestPayload(), {
        provider: this.ProviderToUse,
      });
      if (requestSeq !== this.previewRequestSeq) {
        return;
      }
      if (!result.Success || !result.Output) {
        this.ErrorMessage = result.ErrorMessage ?? 'Failed to build promotion preview.';
        this.Preview = null;
        return;
      }
      this.applyPreviewState(result.Output);
      this.PreviewLoaded.emit(result.Output);
    } catch (error) {
      if (requestSeq !== this.previewRequestSeq) {
        return;
      }
      this.ErrorMessage = error instanceof Error ? error.message : 'Unexpected error loading promotion preview.';
    } finally {
      if (requestSeq === this.previewRequestSeq) {
        this.IsLoadingPreview = false;
        this.cdr.markForCheck();
      }
    }
  }

  /** Explicitly commits the promotion proposal via `Testing.ApplyProposal`. */
  public async ConfirmPromotion(): Promise<void> {
    if (!this.CanConfirm) {
      return;
    }
    this.persistPreferences();
    this.ErrorMessage = null;
    this.IsApplying = true;
    this.cdr.markForCheck();

    try {
      const op = new TestingApplyProposalOperation();
      const result = await op.Execute(this.buildRequestPayload(), {
        provider: this.ProviderToUse,
      });
      if (!result.Success || !result.Output) {
        this.ErrorMessage = result.ErrorMessage ?? 'Promotion proposal failed server-side validation.';
        return;
      }
      this.Promoted.emit(result.Output);
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : 'Unexpected error applying promotion proposal.';
    } finally {
      this.IsApplying = false;
      this.cdr.markForCheck();
    }
  }

  /** Cancels promotion without performing any write. */
  public Cancel(): void {
    this.Cancelled.emit();
  }

  /** Updates persisted default cohort selection. */
  public OnCohortChange(cohort: PromotionCohort): void {
    this.SelectedCohort = cohort;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Updates persisted default status selection. */
  public OnStatusChange(status: PromotionTestStatus): void {
    this.SelectedStatus = status;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Updates persisted default gate toggle. */
  public OnIsGateChange(value: boolean): void {
    this.SelectedIsGate = value;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  private buildRequestPayload(): PromotionRequest {
    const tags = this.DraftTagsText
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    return {
      ...(this.Tape ? { Tape: this.Tape } : {}),
      ...(this.SourceEntity ? { SourceEntity: this.SourceEntity } : {}),
      ...(this.SourceRunId ? { SourceRunId: this.SourceRunId } : {}),
      Origin: this.Origin,
      Name: this.DraftName.trim() || undefined,
      Description: this.DraftDescription.trim() || undefined,
      Tags: tags.length > 0 ? tags : undefined,
      Status: this.SelectedStatus,
      TargetSuiteId: this.SelectedSuiteId || undefined,
      Cohort: this.SelectedSuiteId ? this.SelectedCohort : undefined,
      Weight: this.SelectedSuiteId ? this.SelectedWeight : undefined,
      IsGate: this.SelectedSuiteId ? this.SelectedIsGate : undefined,
      IsAdvisory: this.SelectedSuiteId ? this.SelectedIsAdvisory : undefined,
      ForkAtStep: this.ForkAtStep ?? undefined,
    };
  }

  private onSourceChanged(): void {
    if (!this.initialized) {
      return;
    }
    this.previewRequestSeq++;
    this.IsLoadingPreview = false;
    this.Preview = null;
    this.ErrorMessage = null;
    this.DraftName = '';
    this.DraftDescription = '';
    this.DraftTagsText = '';
    this.cdr.markForCheck();

    if (this.reloadScheduled || !(this.Tape || (this.SourceEntity && this.SourceRunId))) {
      return;
    }
    this.reloadScheduled = true;
    queueMicrotask(() => {
      this.reloadScheduled = false;
      if (this.Tape || (this.SourceEntity && this.SourceRunId)) {
        void this.LoadPreview();
      }
    });
  }

  private applyPreviewState(preview: PromotionPreviewResult): void {
    this.Preview = preview;
    if (preview.Draft) {
      this.DraftName = preview.Draft.Name;
      this.DraftDescription = preview.Draft.Description;
      this.DraftTagsText = preview.Draft.Tags.join(', ');
      this.SelectedStatus = preview.Draft.Status;
      if (preview.Draft.TargetSuiteId) {
        this.SelectedSuiteId = preview.Draft.TargetSuiteId;
        if (preview.Draft.Cohort) {
          this.SelectedCohort = preview.Draft.Cohort;
        }
        if (preview.Draft.Weight !== null) {
          this.SelectedWeight = preview.Draft.Weight;
        }
        this.SelectedIsGate = preview.Draft.IsGate;
        this.SelectedIsAdvisory = preview.Draft.IsAdvisory;
      }
    }
    this.cdr.markForCheck();
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(TEST_PROMOTION_DIALOG_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<TestPromotionDialogPreferences>;
      if (parsed.DefaultCohort && COHORT_OPTIONS.includes(parsed.DefaultCohort)) {
        this.SelectedCohort = parsed.DefaultCohort;
      }
      if (parsed.DefaultStatus && STATUS_OPTIONS.includes(parsed.DefaultStatus)) {
        this.SelectedStatus = parsed.DefaultStatus;
      }
      if (typeof parsed.DefaultIsGate === 'boolean') {
        this.SelectedIsGate = parsed.DefaultIsGate;
      }
      if (typeof parsed.DefaultWeight === 'number' && Number.isFinite(parsed.DefaultWeight) && parsed.DefaultWeight > 0) {
        this.SelectedWeight = parsed.DefaultWeight;
      }
      this.PrefsStatusLabel = 'Prefs loaded via UserInfoEngine';
    } catch {
      // Ignore malformed stored preferences and retain defaults.
    }
  }

  private persistPreferences(): void {
    const payload: TestPromotionDialogPreferences = {
      DefaultCohort: this.SelectedCohort,
      DefaultStatus: this.SelectedStatus,
      DefaultIsGate: this.SelectedIsGate,
      DefaultWeight: this.SelectedWeight,
    };
    try {
      UserInfoEngine.Instance.SetSettingDebounced(
        TEST_PROMOTION_DIALOG_PREFS_KEY,
        JSON.stringify(payload),
      );
      this.PrefsStatusLabel = 'Saved via UserInfoEngine';
    } catch {
      // Keep UI responsive when settings storage is unavailable in isolated contexts.
    }
  }
}
