import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { MJButtonDirective, MJDialogComponent } from '@memberjunction/ng-ui-components';
import {
  BulkFieldEditResult,
  BuildEntityFieldEditEligibilityCache,
  CanInlineEditField,
  ExecuteBulkFieldEdit,
  GridMutationProvider,
  MAX_BULK_EDIT_RECORDS,
} from '@memberjunction/viewing-core';

/** Editable field descriptor presented inside {@link GridBulkEditDialogComponent}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface BulkEditableFieldOption {
  name: string;
  displayName: string;
  type: string;
  allowsNull: boolean;
  valueListOptions: string[];
}

/**
 * FLS-gated Bulk Edit dialog enabling users to update a single editable field across up to
 * {@link MAX_BULK_EDIT_RECORDS} (100) records per `TransactionGroup` commit.
 *
 * Follows MJ button ordering rules with the primary action on the LEFT and Cancel on the RIGHT.
 */
@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, MJDialogComponent, MJButtonDirective],
  selector: 'mj-grid-bulk-edit-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-dialog
      [Visible]="IsOpen"
      Title="Bulk Edit Records"
      Width="480px"
      (Close)="OnCancel()">
      <div class="bulk-edit-dialog-body">
        <p class="bulk-edit-summary">
          Update a permitted field across <strong>{{ TargetRecordCount }}</strong>
          {{ TargetRecordCount === 1 ? 'record' : 'records' }}.
        </p>

        @if (ExceedsBatchLimit) {
          <div class="bulk-edit-notice" role="status">
            <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
            <span>
              Selections over {{ MaxBatchRecords }} rows are automatically committed in sequential
              TransactionGroup batches of at most {{ MaxBatchRecords }} records.
            </span>
          </div>
        }

        @if (EditableFields.length === 0) {
          <div class="bulk-edit-empty" role="alert">
            No editable fields are available on this entity for your current permissions.
          </div>
        } @else {
          <div class="bulk-edit-field-row">
            <label class="bulk-edit-label" for="mj-bulk-edit-field-select">Field to update</label>
            <select
              id="mj-bulk-edit-field-select"
              class="bulk-edit-control"
              [ngModel]="SelectedFieldName"
              (ngModelChange)="OnFieldChanged($event)"
              [disabled]="IsSubmitting">
              @for (field of EditableFields; track field.name) {
                <option [value]="field.name">{{ field.displayName }}</option>
              }
            </select>
          </div>

          <div class="bulk-edit-field-row">
            <label class="bulk-edit-label" for="mj-bulk-edit-value-input">New value</label>
            @if (SelectedFieldOption && SelectedFieldOption.valueListOptions.length > 0) {
              <select
                id="mj-bulk-edit-value-input"
                class="bulk-edit-control"
                [ngModel]="PendingValue"
                (ngModelChange)="PendingValue = $event"
                [disabled]="IsSubmitting">
                @if (SelectedFieldOption.allowsNull) {
                  <option [ngValue]="null">(Empty)</option>
                }
                @for (val of SelectedFieldOption.valueListOptions; track val) {
                  <option [ngValue]="val">{{ val }}</option>
                }
              </select>
            } @else if (IsBooleanField) {
              <select
                id="mj-bulk-edit-value-input"
                class="bulk-edit-control"
                [ngModel]="PendingValue"
                (ngModelChange)="PendingValue = $event"
                [disabled]="IsSubmitting">
                <option [ngValue]="true">True</option>
                <option [ngValue]="false">False</option>
                @if (SelectedFieldOption?.allowsNull) {
                  <option [ngValue]="null">(Empty)</option>
                }
              </select>
            } @else {
              <input
                id="mj-bulk-edit-value-input"
                class="bulk-edit-control"
                [type]="IsNumericField ? 'number' : 'text'"
                [ngModel]="PendingValue"
                (ngModelChange)="PendingValue = $event"
                [disabled]="IsSubmitting"
                placeholder="Enter replacement value" />
            }
          </div>
        }

        @if (ErrorMessage) {
          <div class="bulk-edit-error" role="alert">{{ ErrorMessage }}</div>
        }

        <div class="bulk-edit-footer">
          <button
            mjButton
            type="button"
            variant="primary"
            [disabled]="!CanSubmit"
            data-bulk-dialog="apply"
            (click)="OnApply()">
            @if (IsSubmitting) {
              <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              <span>Applying...</span>
            } @else {
              <i class="fa-solid fa-check" aria-hidden="true"></i>
              <span>Apply Bulk Edit</span>
            }
          </button>

          <button
            mjButton
            type="button"
            variant="outline"
            [disabled]="IsSubmitting"
            data-bulk-dialog="cancel"
            (click)="OnCancel()">
            Cancel
          </button>
        </div>
      </div>
    </mj-dialog>
  `,
  styles: [`
    .bulk-edit-dialog-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 4px 2px;
      color: var(--mj-text-primary);
    }

    .bulk-edit-summary {
      margin: 0;
      font-size: 13px;
      color: var(--mj-text-secondary);
    }

    .bulk-edit-notice {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background-color: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-secondary);
      font-size: 12px;
    }

    .bulk-edit-field-row {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .bulk-edit-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }

    .bulk-edit-control {
      width: 100%;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background-color: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
      box-sizing: border-box;
    }

    .bulk-edit-control:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
      border-color: var(--mj-border-focus);
    }

    .bulk-edit-error,
    .bulk-edit-empty {
      padding: 8px 10px;
      border-radius: 6px;
      background-color: var(--mj-status-error-bg);
      color: var(--mj-status-error);
      font-size: 12px;
    }

    .bulk-edit-footer {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
    }
  `],
})
export class GridBulkEditDialogComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  /** Controls dialog visibility. */
  @Input() IsOpen = false;

  /** Entity metadata driving FLS-filtered editable field choices. */
  @Input() Entity: EntityInfo | null = null;

  /** Current user used for FLS/permission filtering and entity saves. */
  @Input() CurrentUser: UserInfo | null = null;

  /** Explicit provider used for `CreateTransactionGroup()` and `GetEntityObject()`. */
  @Input() Provider: GridMutationProvider | null = null;

  /** Selected row snapshots to update in bulk. */
  @Input() SelectedRows: ReadonlyArray<Record<string, unknown>> = [];

  /** Emitted when the TransactionGroup bulk update finishes. */
  @Output() Completed = new EventEmitter<BulkFieldEditResult>();

  /** Emitted when the user dismisses the dialog without applying changes. */
  @Output() Cancelled = new EventEmitter<void>();

  public readonly MaxBatchRecords = MAX_BULK_EDIT_RECORDS;
  public EditableFields: BulkEditableFieldOption[] = [];
  public SelectedFieldName = '';
  public PendingValue: string | number | boolean | null = '';
  public IsSubmitting = false;
  public ErrorMessage = '';

  get TargetRecordCount(): number {
    return this.SelectedRows.length;
  }

  get ExceedsBatchLimit(): boolean {
    return this.SelectedRows.length > MAX_BULK_EDIT_RECORDS;
  }

  get SelectedFieldOption(): BulkEditableFieldOption | undefined {
    return this.EditableFields.find((f) => f.name === this.SelectedFieldName);
  }

  get IsBooleanField(): boolean {
    const t = this.SelectedFieldOption?.type.toLowerCase() ?? '';
    return t === 'bit' || t === 'boolean' || t === 'bool';
  }

  get IsNumericField(): boolean {
    const t = this.SelectedFieldOption?.type.toLowerCase() ?? '';
    return ['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money'].includes(t);
  }

  get CanSubmit(): boolean {
    return (
      !this.IsSubmitting &&
      this.SelectedRows.length > 0 &&
      this.EditableFields.length > 0 &&
      this.SelectedFieldName.length > 0
    );
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['IsOpen'] || changes['Entity'] || changes['CurrentUser']) {
      this.rebuildEditableFields();
      this.ErrorMessage = '';
    }
  }

  public OnFieldChanged(fieldName: string): void {
    this.SelectedFieldName = fieldName;
    this.resetPendingValueForSelectedField();
  }

  public async OnApply(): Promise<void> {
    if (!this.CanSubmit || !this.Entity || !this.CurrentUser) {
      return;
    }

    this.IsSubmitting = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const coercedValue = this.coercePendingValue();
      const result = await ExecuteBulkFieldEdit({
        entityInfo: this.Entity,
        user: this.CurrentUser,
        provider: this.Provider,
        rows: this.SelectedRows,
        fieldName: this.SelectedFieldName,
        newValue: coercedValue,
        maxBatchSize: MAX_BULK_EDIT_RECORDS,
      });

      if (!result.success) {
        this.ErrorMessage = result.errorMessage || 'Bulk edit failed.';
        return;
      }

      this.Completed.emit(result);
    } finally {
      this.IsSubmitting = false;
      this.cdr.markForCheck();
    }
  }

  public OnCancel(): void {
    if (this.IsSubmitting) {
      return;
    }
    this.Cancelled.emit();
  }

  private rebuildEditableFields(): void {
    if (!this.Entity || !this.CurrentUser) {
      this.EditableFields = [];
      this.SelectedFieldName = '';
      return;
    }

    const cache = BuildEntityFieldEditEligibilityCache(this.Entity, this.CurrentUser);
    this.EditableFields = this.Entity.Fields.filter((f) => CanInlineEditField(cache, f.Name).editable).map(
      (f) => this.toFieldOption(f)
    );

    if (!this.EditableFields.some((f) => f.name === this.SelectedFieldName)) {
      this.SelectedFieldName = this.EditableFields[0]?.name ?? '';
      this.resetPendingValueForSelectedField();
    }
  }

  private toFieldOption(field: EntityFieldInfo): BulkEditableFieldOption {
    const valueListOptions = Array.isArray(field.EntityFieldValues)
      ? field.EntityFieldValues.map((v) => String(v.Value ?? ''))
      : [];

    return {
      name: field.Name,
      displayName: field.DisplayNameOrName || field.Name,
      type: field.Type || 'nvarchar',
      allowsNull: Boolean(field.AllowsNull),
      valueListOptions,
    };
  }

  private resetPendingValueForSelectedField(): void {
    if (this.IsBooleanField) {
      this.PendingValue = false;
    } else if (this.SelectedFieldOption && this.SelectedFieldOption.valueListOptions.length > 0) {
      this.PendingValue = this.SelectedFieldOption.valueListOptions[0];
    } else {
      this.PendingValue = '';
    }
  }

  private coercePendingValue(): unknown {
    if (this.PendingValue === null) {
      return null;
    }
    if (this.IsNumericField && this.PendingValue !== '') {
      const n = Number(this.PendingValue);
      return Number.isNaN(n) ? this.PendingValue : n;
    }
    return this.PendingValue;
  }
}
