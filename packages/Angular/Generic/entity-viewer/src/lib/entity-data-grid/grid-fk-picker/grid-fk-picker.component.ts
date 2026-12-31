import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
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
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJComboboxComponent } from '@memberjunction/ng-ui-components';

/** Maximum number of lookup rows fetched per Quick-Add FK autocomplete query. */
export const QUICK_ADD_FK_MAX_ROWS = 25; // UI dropdown ergonomics: caps autocomplete page size for responsive inline entry

/** Debounce interval (ms) before firing a provider-scoped RunView search while typing. */
export const QUICK_ADD_FK_DEBOUNCE_MS = 200; // Input responsiveness: coalesces rapid typing before querying server

/** Option rendered inside `<mj-grid-fk-picker>`. */
export interface GridFkPickerOption {
  value: string;
  label: string;
}

/**
 * Reusable, provider-scoped searchable foreign-key autocomplete picker for Grid Quick-Add and
 * inline grid forms. Uses `@memberjunction/ng-ui-components` (`<mj-combobox>`) directly without
 * depending on `@memberjunction/ng-base-forms` (avoiding circular dependencies).
 */
@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, MJComboboxComponent],
  selector: 'mj-grid-fk-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-grid-fk-picker"
      [class.mj-grid-fk-picker--loading]="IsLoading"
      (focusin)="OnHostFocusIn()">
      <mj-combobox
        class="mj-grid-fk-picker-combo"
        [Data]="Options"
        TextField="label"
        ValueField="value"
        [ValuePrimitive]="true"
        [Filterable]="false"
        [AllowCustom]="false"
        [Disabled]="Disabled"
        [Placeholder]="Placeholder"
        [AriaLabel]="AriaLabel"
        [ngModel]="Value"
        (ngModelChange)="OnValueSelected($event)"
        (FilterChange)="OnFilterChange($event)">
      </mj-combobox>
      @if (IsLoading) {
        <i class="fa-solid fa-spinner fa-spin mj-grid-fk-picker-spinner" aria-hidden="true"></i>
      }
      @if (ErrorMessage) {
        <span class="mj-grid-fk-picker-error" role="alert">{{ ErrorMessage }}</span>
      }
    </div>
  `,
  styles: [
    `
      .mj-grid-fk-picker {
        position: relative;
        display: flex;
        flex-direction: column;
        min-width: 150px;
        width: 100%;
      }
      .mj-grid-fk-picker-combo {
        width: 100%;
      }
      .mj-grid-fk-picker-spinner {
        position: absolute;
        right: 28px;
        top: 50%;
        transform: translateY(-50%);
        font-size: 11px;
        color: var(--mj-text-muted);
        pointer-events: none;
      }
      .mj-grid-fk-picker-error {
        margin-top: 2px;
        font-size: 11px;
        color: var(--mj-status-error-text);
      }
    `,
  ],
})
export class MjGridFkPickerComponent implements OnChanges, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  /** Target related entity name (preferred when available). */
  @Input() RelatedEntityName = '';

  /** Optional related entity ID fallback when `RelatedEntityName` is not populated. */
  @Input() RelatedEntityID: string | null = null;

  /** Explicit provider scoping metadata resolution, permissions, and `RunView`. */
  @Input() Provider: IMetadataProvider | null = null;

  /** Currently selected related record primary key value (or null). */
  @Input() Value: string | null = null;

  /** Placeholder displayed when no record is selected. */
  @Input() Placeholder = 'Search...';

  /** Accessible name forwarded to `<mj-combobox>`. */
  @Input() AriaLabel = 'Select related record';

  /** Optional metadata filter (`EntityFieldInfo.RelatedEntityFilter`) applied to lookups. */
  @Input() ExtraFilter: string | null = null;

  /** Optional metadata order-by (`EntityFieldInfo.RelatedEntityOrderBy`) applied to lookups. */
  @Input() OrderBy: string | null = null;

  /** Disables user interaction when true. */
  @Input() Disabled = false;

  /** Maximum number of options returned per query (defaults to `QUICK_ADD_FK_MAX_ROWS = 25`). */
  @Input() MaxRows: number = QUICK_ADD_FK_MAX_ROWS;

  /** Emits the selected primary key string, or `null` when cleared. */
  @Output() ValueChange = new EventEmitter<string | null>();

  public Options: GridFkPickerOption[] = [];
  public IsLoading = false;
  public ErrorMessage = '';

  private hasLoadedInitial = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private searchToken = 0;
  private selectedOption: GridFkPickerOption | null = null;

  public get ProviderToUse(): IMetadataProvider {
    return this.Provider ?? Metadata.Provider;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['RelatedEntityName'] || changes['RelatedEntityID'] || changes['Provider']) {
      this.hasLoadedInitial = false;
      this.Options = [];
      this.selectedOption = null;
      this.ErrorMessage = '';
    }
    if (changes['Value']) {
      if (this.Value == null || this.Value === '') {
        this.selectedOption = null;
      } else {
        const match = this.Options.find((o) => o.value === this.Value);
        if (match) {
          this.selectedOption = match;
        }
      }
    }
  }

  ngOnDestroy(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.searchToken++;
  }

  public OnHostFocusIn(): void {
    if (!this.hasLoadedInitial && !this.Disabled) {
      void this.LoadOptions('');
    }
  }

  public OnFilterChange(query: string): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.LoadOptions(query);
    }, QUICK_ADD_FK_DEBOUNCE_MS);
  }

  public OnValueSelected(nextValue: unknown): void {
    const normalized =
      nextValue == null || String(nextValue).trim() === '' ? null : String(nextValue);
    this.Value = normalized;
    this.selectedOption = normalized
      ? this.Options.find((o) => o.value === normalized) ?? this.selectedOption
      : null;
    this.ValueChange.emit(normalized);
    this.cdr.markForCheck();
  }

  public async LoadOptions(query: string): Promise<void> {
    const entityInfo = this.resolveRelatedEntity();
    if (!entityInfo) {
      this.Options = [];
      this.ErrorMessage = this.RelatedEntityName
        ? `Related entity "${this.RelatedEntityName}" was not found.`
        : '';
      this.cdr.markForCheck();
      return;
    }

    const provider = this.ProviderToUse;
    const user = provider.CurrentUser;
    if (user) {
      const perms = entityInfo.GetUserPermisions(user);
      if (perms && !perms.CanRead) {
        this.Options = [];
        this.ErrorMessage = `No read access to ${entityInfo.DisplayNameOrName}.`;
        this.hasLoadedInitial = true;
        this.cdr.markForCheck();
        return;
      }
    }

    const token = ++this.searchToken;
    this.hasLoadedInitial = true;
    this.IsLoading = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const displayField = this.resolveDisplayField(entityInfo);
      const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);
      const requestedFields = Array.from(new Set([...pkFields, ...(displayField ? [displayField] : [])]));
      const effectiveMaxRows = Math.min(
        QUICK_ADD_FK_MAX_ROWS,
        Math.max(1, Number.isFinite(this.MaxRows) ? Math.floor(this.MaxRows) : QUICK_ADD_FK_MAX_ROWS)
      );
      const trimmed = (query ?? '').trim();

      const rv = new RunView(provider as IMetadataProvider & IRunViewProvider);
      const params: RunViewParams = {
        EntityName: entityInfo.Name,
        Fields: requestedFields.length > 0 ? requestedFields : undefined,
        UserSearchString: trimmed || undefined,
        ExtraFilter: this.ExtraFilter?.trim() || undefined,
        OrderBy: this.OrderBy?.trim() || (displayField ? `${displayField} ASC` : undefined),
        MaxRows: effectiveMaxRows,
        ResultType: 'simple',
      };

      const result = await rv.RunView<Record<string, unknown>>(params, user);
      if (token !== this.searchToken) {
        return;
      }
      if (!result.Success) {
        this.Options = this.preserveSelectedOption([]);
        this.ErrorMessage = result.ErrorMessage || `Failed to load ${entityInfo.DisplayNameOrName}.`;
      } else {
        const mapped = (result.Results ?? []).map((row) =>
          this.mapRowToOption(entityInfo, displayField, row)
        );
        this.Options = this.preserveSelectedOption(mapped);
      }
    } catch (err: unknown) {
      if (token !== this.searchToken) {
        return;
      }
      this.Options = this.preserveSelectedOption([]);
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load lookup options.';
    } finally {
      if (token === this.searchToken) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private resolveRelatedEntity(): EntityInfo | null {
    const provider = this.ProviderToUse;
    if (this.RelatedEntityName?.trim()) {
      const byName = provider.EntityByName(this.RelatedEntityName.trim());
      if (byName) {
        return byName;
      }
    }
    if (this.RelatedEntityID?.trim()) {
      return provider.Entities.find((e) => UUIDsEqual(e.ID, this.RelatedEntityID)) ?? null;
    }
    return null;
  }

  private resolveDisplayField(entityInfo: EntityInfo): string {
    const user = this.ProviderToUse.CurrentUser;
    const nameField = entityInfo.ReadableNameField(user);
    if (nameField) {
      return nameField.Name;
    }
    const readable = entityInfo.Fields.filter((f) => entityInfo.IsFieldReadableByUser(f.Name, user));
    const nameCandidate = readable.find((f) => f.IsNameField);
    if (nameCandidate) {
      return nameCandidate.Name;
    }
    const firstNonPk = readable.find(
      (f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_')
    );
    const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    return firstNonPk?.Name ?? pkNames[0] ?? '';
  }

  private mapRowToOption(
    entityInfo: EntityInfo,
    displayField: string,
    row: Record<string, unknown>
  ): GridFkPickerOption {
    const ck = CompositeKey.FromEntityRecord(entityInfo, row);
    const rawKey =
      ck.KeyValuePairs.length === 1 &&
      ck.KeyValuePairs[0]?.Value !== undefined &&
      ck.KeyValuePairs[0]?.Value !== null
        ? String(ck.KeyValuePairs[0].Value)
        : ck.ToConcatenatedString();
    const rawLabel = displayField ? row[displayField] : undefined;
    const label =
      rawLabel !== undefined && rawLabel !== null && String(rawLabel).trim() !== ''
        ? String(rawLabel)
        : rawKey;
    return { value: rawKey, label };
  }

  private preserveSelectedOption(nextOptions: GridFkPickerOption[]): GridFkPickerOption[] {
    if (!this.Value || !this.selectedOption) {
      return nextOptions;
    }
    if (nextOptions.some((o) => o.value === this.Value)) {
      return nextOptions;
    }
    return [this.selectedOption, ...nextOptions];
  }
}
