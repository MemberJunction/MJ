import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  CompositeKey,
  EntityInfo,
  IMetadataProvider,
  IRunViewProvider,
  Metadata,
  RunView,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { ICellEditorAngularComp } from 'ag-grid-angular';
import { ICellEditorParams } from 'ag-grid-community';

/** Maximum number of lookup candidate rows fetched per search query for inline FK editing. */
export const MAX_FK_LOOKUP_ROWS = 20;

/** Debounce interval (ms) before firing a provider-scoped RunView search while typing in FK lookup. */
export const FK_LOOKUP_DEBOUNCE_MS = 200;

/** Lookup option rendered in the inline foreign-key picker dropdown. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface GridFkLookupOption {
  value: string;
  label: string;
  secondary?: string;
}

/** Parameters accepted by {@link MjGridFkCellEditorComponent.agInit} when mounted by AG Grid. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface GridFkCellEditorAgParams extends ICellEditorParams {
  relatedEntityName?: string;
  provider?: IMetadataProvider | null;
  allowClear?: boolean;
  onSelect?: (newValue: string | null) => void;
}

/**
 * Provider-scoped foreign key lookup cell editor (`MaxRows: 20`) for `<mj-entity-data-grid>`.
 * Implements AG Grid's `ICellEditorAngularComp` while also working directly as a standalone
 * controlled component in overlays or DOM tests.
 */
@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  selector: 'mj-grid-fk-cell-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-grid-fk-editor"
      role="combobox"
      aria-expanded="true"
      aria-haspopup="listbox"
      [attr.aria-label]="'Select ' + RelatedEntityName"
      (keydown)="onKeyDown($event)">
      <div class="fk-editor-search">
        <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <input
          type="text"
          class="fk-editor-input"
          [placeholder]="'Search ' + (RelatedEntityName || 'records') + '...'"
          [ngModel]="SearchText"
          (ngModelChange)="OnSearchChanged($event)"
          aria-label="Filter foreign key records" />
        @if (IsLoading) {
          <i class="fa-solid fa-spinner fa-spin fk-editor-spinner" aria-hidden="true"></i>
        }
      </div>

      @if (ErrorMessage) {
        <div class="fk-editor-error" role="alert">{{ ErrorMessage }}</div>
      }

      <ul class="fk-editor-options" role="listbox">
        @if (AllowClear) {
          <li
            class="fk-editor-option fk-editor-option--clear"
            role="option"
            [attr.aria-selected]="SelectedValue === null"
            [class.selected]="HighlightedIndex === -1"
            (click)="SelectValue(null)">
            <i class="fa-solid fa-ban" aria-hidden="true"></i>
            <span>(Clear selection)</span>
          </li>
        }
        @for (opt of Options; track opt.value; let idx = $index) {
          <li
            class="fk-editor-option"
            role="option"
            [attr.aria-selected]="opt.value === SelectedValue"
            [class.selected]="idx === HighlightedIndex"
            [attr.data-value]="opt.value"
            (click)="SelectValue(opt.value)">
            <span class="fk-option-label">{{ opt.label }}</span>
            @if (opt.secondary) {
              <span class="fk-option-secondary">{{ opt.secondary }}</span>
            }
          </li>
        }
        @if (!IsLoading && Options.length === 0) {
          <li class="fk-editor-empty">No matching records</li>
        }
      </ul>
    </div>
  `,
  styles: [`
    .mj-grid-fk-editor {
      min-width: 240px;
      max-width: 340px;
      background-color: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      box-shadow: var(--mj-shadow-lg);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .fk-editor-search {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-muted);
    }

    .fk-editor-input {
      flex: 1;
      min-width: 0;
      border: none;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 13px;
    }

    .fk-editor-input:focus {
      outline: none;
    }

    .fk-editor-error {
      padding: 6px 10px;
      font-size: 12px;
      color: var(--mj-status-error);
      background-color: var(--mj-status-error-bg);
    }

    .fk-editor-options {
      list-style: none;
      margin: 0;
      padding: 4px;
      max-height: 220px;
      overflow-y: auto;
    }

    .fk-editor-option {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 5px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }

    .fk-editor-option:hover,
    .fk-editor-option.selected {
      background-color: var(--mj-bg-surface-hover);
    }

    .fk-editor-option--clear {
      color: var(--mj-text-secondary);
      border-bottom: 1px solid var(--mj-border-subtle);
      margin-bottom: 2px;
    }

    .fk-option-secondary {
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .fk-editor-empty {
      padding: 10px 8px;
      font-size: 12px;
      color: var(--mj-text-muted);
      text-align: center;
    }
  `],
})
export class MjGridFkCellEditorComponent
  implements ICellEditorAngularComp, OnInit, OnChanges, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  /** Target related entity name searched for FK lookup choices. */
  @Input() RelatedEntityName = '';

  /** Explicit provider to scope metadata resolution and `RunView` execution. */
  @Input() Provider: IMetadataProvider | null = null;

  /** Optional execution user passed to `RunView`. */
  @Input() ContextUser: UserInfo | undefined;

  /** Currently bound FK value (string primary key or null). */
  @Input() SelectedValue: string | null = null;

  /** Whether users can clear an existing foreign key value to null. */
  @Input() AllowClear = true;

  /** Maximum number of lookup rows requested per query (defaults to `MAX_FK_LOOKUP_ROWS = 20`). */
  @Input() MaxRows: number = MAX_FK_LOOKUP_ROWS;

  /** Emits when a lookup option (or null clear) is selected. */
  @Output() ValueSelected = new EventEmitter<string | null>();

  /** Emits when editing is cancelled via Escape. */
  @Output() Cancelled = new EventEmitter<void>();

  public SearchText = '';
  public Options: GridFkLookupOption[] = [];
  public IsLoading = false;
  public ErrorMessage = '';
  public HighlightedIndex = 0;

  private agParams: GridFkCellEditorAgParams | null = null;
  private cancelEditing = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  get ProviderToUse(): IMetadataProvider {
    return this.Provider ?? Metadata.Provider;
  }

  agInit(params: GridFkCellEditorAgParams): void { // case-violation-ok-legacy-back-compat: AG Grid ICellEditorAngularComp interface contract
    this.agParams = params;
    this.SelectedValue = params.value != null ? String(params.value) : null;
    if (params.relatedEntityName) {
      this.RelatedEntityName = params.relatedEntityName;
    }
    if (params.provider) {
      this.Provider = params.provider;
    }
    if (params.allowClear !== undefined) {
      this.AllowClear = params.allowClear;
    }
    this.cancelEditing = false;
    void this.LoadOptions('');
  }

  getValue(): string | null { // case-violation-ok-legacy-back-compat: AG Grid ICellEditorAngularComp interface contract
    return this.SelectedValue;
  }

  isCancelBeforeStart(): boolean { // case-violation-ok-legacy-back-compat: AG Grid ICellEditorAngularComp interface contract
    return false;
  }

  isCancelAfterEnd(): boolean { // case-violation-ok-legacy-back-compat: AG Grid ICellEditorAngularComp interface contract
    return this.cancelEditing;
  }

  ngOnInit(): void {
    if (this.RelatedEntityName && this.Options.length === 0 && !this.agParams) {
      void this.LoadOptions(this.SearchText);
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['RelatedEntityName'] && !changes['RelatedEntityName'].firstChange && this.RelatedEntityName) {
      void this.LoadOptions(this.SearchText);
    }
  }

  ngOnDestroy(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  public OnSearchChanged(query: string): void {
    this.SearchText = query;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.LoadOptions(query);
    }, FK_LOOKUP_DEBOUNCE_MS);
  }

  public async LoadOptions(query: string): Promise<void> {
    if (!this.RelatedEntityName) {
      this.Options = [];
      this.cdr.markForCheck();
      return;
    }

    const provider = this.ProviderToUse;
    const entityInfo = provider.EntityByName(this.RelatedEntityName);
    if (!entityInfo) {
      this.Options = [];
      this.ErrorMessage = `Related entity "${this.RelatedEntityName}" was not found.`;
      this.cdr.markForCheck();
      return;
    }

    this.IsLoading = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const displayField = this.resolveDisplayField(entityInfo);
      const effectiveMaxRows = Math.min(
        MAX_FK_LOOKUP_ROWS,
        Math.max(1, Number.isFinite(this.MaxRows) ? Math.floor(this.MaxRows) : MAX_FK_LOOKUP_ROWS)
      );

      const trimmed = query.trim();
      const escaped = trimmed.replace(/'/g, "''");
      const extraFilter = escaped ? `${displayField} LIKE '%${escaped}%'` : '';

      const rv = new RunView(provider as IMetadataProvider & IRunViewProvider);
      const params: RunViewParams = {
        EntityName: entityInfo.Name,
        ExtraFilter: extraFilter,
        OrderBy: `${displayField} ASC`,
        MaxRows: effectiveMaxRows,
        ResultType: 'simple',
      };

      const result = await rv.RunView<Record<string, unknown>>(params, this.ContextUser);
      if (!result.Success) {
        this.Options = [];
        this.ErrorMessage = result.ErrorMessage || 'Failed to load lookup records.';
      } else {
        this.Options = (result.Results ?? []).map((row) => this.mapRowToOption(entityInfo, displayField, row));
        this.HighlightedIndex = this.Options.length > 0 ? 0 : -1;
      }
    } catch (err: unknown) {
      this.Options = [];
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load lookup records.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public SelectValue(value: string | null): void {
    this.SelectedValue = value;
    this.cancelEditing = false;
    this.ValueSelected.emit(value);
    this.agParams?.onSelect?.(value);
    this.agParams?.stopEditing(false);
    this.cdr.markForCheck();
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancelEditing = true;
      this.Cancelled.emit();
      this.agParams?.stopEditing(true);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (this.Options.length > 0) {
        this.HighlightedIndex = Math.min(this.Options.length - 1, this.HighlightedIndex + 1);
        this.cdr.markForCheck();
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const minIdx = this.AllowClear ? -1 : 0;
      this.HighlightedIndex = Math.max(minIdx, this.HighlightedIndex - 1);
      this.cdr.markForCheck();
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      if (this.HighlightedIndex === -1 && this.AllowClear) {
        this.SelectValue(null);
      } else if (this.HighlightedIndex >= 0 && this.HighlightedIndex < this.Options.length) {
        this.SelectValue(this.Options[this.HighlightedIndex].value);
      }
    }
  }

  private resolveDisplayField(entityInfo: EntityInfo): string {
    const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    return entityInfo.NameField?.Name || pkNames[0] || 'Name';
  }

  private mapRowToOption(
    entityInfo: EntityInfo,
    displayField: string,
    row: Record<string, unknown>
  ): GridFkLookupOption {
    const ck = CompositeKey.FromEntityRecord(entityInfo, row);
    const rawKey =
      ck.KeyValuePairs.length === 1 && ck.KeyValuePairs[0]?.Value !== undefined && ck.KeyValuePairs[0]?.Value !== null
        ? String(ck.KeyValuePairs[0].Value)
        : ck.ToConcatenatedString();
    const labelRaw = row[displayField];
    const label = labelRaw !== undefined && labelRaw !== null && String(labelRaw).trim() !== ''
      ? String(labelRaw)
      : rawKey;

    return {
      value: rawKey,
      label,
      secondary: label !== rawKey ? rawKey : undefined,
    };
  }
}
