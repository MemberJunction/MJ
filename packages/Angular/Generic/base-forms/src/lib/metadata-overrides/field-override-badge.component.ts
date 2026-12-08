import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostListener,
  Input,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { BaseEntity } from '@memberjunction/core';
import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { Subscription } from 'rxjs';
import {
  FieldMetadataOverrideSummary,
  FormatOverrideLayerLabel,
  FormRecordMetadataOverridesCoordinatorService,
} from './form-record-metadata-overrides-coordinator.service';

/**
 * Inline field-level Metadata Override badge and interactive inspector popover.
 *
 * Strictly permission-gated via {@link FormRecordMetadataOverridesCoordinatorService}:
 * renders nothing when the user lacks `CanRead` on `MJ: Metadata Overrides` or when the field
 * has no participating override.
 */
@Component({
  standalone: false,
  selector: 'mj-field-override-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './field-override-badge.component.html',
  styleUrls: ['./field-override-badge.component.css'],
})
export class MjFieldOverrideBadgeComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly coordinator = inject(FormRecordMetadataOverridesCoordinatorService, { optional: true });
  private subscription: Subscription | null = null;

  private _fieldName = '';
  @Input()
  public get FieldName(): string {
    return this._fieldName;
  }
  public set FieldName(value: string) {
    this._fieldName = value ?? '';
    this.cdr.markForCheck();
  }

  private _record: BaseEntity | null = null;
  @Input()
  public get Record(): BaseEntity | null {
    return this._record;
  }
  public set Record(value: BaseEntity | null) {
    this._record = value;
    this.cdr.markForCheck();
  }

  public IsPopoverOpen = false;
  public IsEditing = false;
  public IsBusy = false;
  public EditValueInput = '';
  public EditReasonInput = '';
  public ActionError: string | null = null;

  public ngOnInit(): void {
    if (this.coordinator) {
      this.subscription = this.coordinator.Changed$.subscribe(() => {
        if (!this.Summary) {
          this.IsPopoverOpen = false;
          this.IsEditing = false;
        }
        this.cdr.markForCheck();
      });
    }
  }

  public ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
  }

  public get Summary(): FieldMetadataOverrideSummary | null {
    if (!this.coordinator || !this.coordinator.CanRead) {
      return null;
    }
    return this.coordinator.GetFieldSummary(this._fieldName);
  }

  public get CanManage(): boolean {
    return this.coordinator?.CanManage === true;
  }

  public get BadgeLabel(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'Core Changed';
      case 'Conflict':
        return 'Conflict';
      case 'Invalid':
        return 'Invalid Override';
      case 'Orphaned':
        return 'Orphaned';
      case 'Active':
      default:
        return 'Override';
    }
  }

  public get BadgeIcon(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'fa-solid fa-code-compare';
      case 'Conflict':
        return 'fa-solid fa-code-branch';
      case 'Invalid':
        return 'fa-solid fa-circle-exclamation';
      case 'Orphaned':
        return 'fa-solid fa-link-slash';
      case 'Active':
      default:
        return 'fa-solid fa-layer-group';
    }
  }

  public get BadgeModifierClass(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'mj-override-badge--warning';
      case 'Conflict':
        return 'mj-override-badge--conflict';
      case 'Invalid':
        return 'mj-override-badge--error';
      case 'Orphaned':
        return 'mj-override-badge--muted';
      case 'Active':
      default:
        return 'mj-override-badge--active';
    }
  }

  public TogglePopover(event: Event): void {
    event.stopPropagation();
    this.IsPopoverOpen = !this.IsPopoverOpen;
    this.ActionError = null;
    if (!this.IsPopoverOpen) {
      this.IsEditing = false;
    }
    this.cdr.markForCheck();
  }

  public ClosePopover(event?: Event): void {
    event?.stopPropagation();
    this.IsPopoverOpen = false;
    this.IsEditing = false;
    this.ActionError = null;
    this.cdr.markForCheck();
  }

  @HostListener('document:keydown.escape')
  public OnEscapeKey(): void {
    if (this.IsPopoverOpen) {
      this.ClosePopover();
    }
  }

  public FormatLayerLabel(override: MJMetadataOverrideEntity): string {
    return FormatOverrideLayerLabel(override);
  }

  public FormatValueDisplay(value: string | null | undefined): string {
    if (value === null || value === undefined) {
      return '(NULL)';
    }
    return value.length > 0 ? value : '(empty string)';
  }

  public IsWinner(override: MJMetadataOverrideEntity): boolean {
    return this.Summary ? UUIDsEqual(this.Summary.WinningOverride.ID, override.ID) : false;
  }

  public BeginEdit(event: Event): void {
    event.stopPropagation();
    const summary = this.Summary;
    if (!summary) {
      return;
    }
    this.EditValueInput = summary.LiveOverrideValue ?? '';
    this.EditReasonInput = summary.Reason ?? '';
    this.ActionError = null;
    this.IsEditing = true;
    this.cdr.markForCheck();
  }

  public CancelEdit(event: Event): void {
    event.stopPropagation();
    this.IsEditing = false;
    this.ActionError = null;
    this.cdr.markForCheck();
  }

  public async SaveEdit(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.UpdateOverrideValue(
        summary,
        this.EditValueInput,
        this.EditReasonInput.trim().length > 0 ? this.EditReasonInput.trim() : null,
        this._record,
      );
      if (!result.Success) {
        this.ActionError = result.Message;
      } else {
        this.IsEditing = false;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnAcceptNewCore(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.AcceptNewCore(summary, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnRevertToCore(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.RevertToCore(summary, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      } else {
        this.IsPopoverOpen = false;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnSetPrecedence(
    event: Event,
    preferredWinner: MJMetadataOverrideEntity,
  ): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary || summary.CompetingLeaves.length < 2) {
      return;
    }
    const parentCandidate = summary.CompetingLeaves.find((o) => !UUIDsEqual(o.ID, preferredWinner.ID));
    if (!parentCandidate) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.SetPrecedence(preferredWinner, parentCandidate, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }
}
