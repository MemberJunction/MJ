import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { KanbanGroupingEngine, ResolveSmartViewDefaults } from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/**
 * Configuration persisted for a Kanban view type (`KanbanViewType`).
 * Maps to `@memberjunction/viewing-core`'s {@link KanbanConfig} plus card display fields.
 */
export interface KanbanViewConfig {
  /** Entity field name used to bucket records into columns (e.g. `'Status'`, `'Stage'`). */
  groupByField?: string;
  /** Entity field displayed as the Kanban card title (defaults to `entity.NameField`). */
  titleField?: string;
  /** Optional entity field displayed as card subtitle. */
  subtitleField?: string;
  /** Optional entity field displayed as a badge pill on the card footer. */
  badgeField?: string;
  /** Optional field used to sort cards inside each column. */
  sortByField?: string;
  /** Sort direction within each column (`'asc'` | `'desc'`). */
  sortDirection?: 'asc' | 'desc';
  /** Whether to render an Unassigned column for null/blank grouping values (default `true`). */
  includeUnassignedColumn?: boolean;
  /** Optional per-column WIP limit map keyed by column key. */
  wipLimits?: Record<string, number>;
}

/** Option item bound to `<mj-dropdown>` inside the Kanban property sheet. */
export interface KanbanDropdownOption {
  Value: string;
  Label: string;
}

/**
 * Configuration property sheet for {@link KanbanViewType} implementing {@link IViewPropSheet}.
 * Uses searchable `<mj-dropdown [Filterable]="true">` pickers backed by {@link ResolveSmartViewDefaults}.
 */
@Component({
  standalone: false,
  selector: 'mj-kanban-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="kanban-prop-sheet">
      <div class="kanban-prop-row">
        <span class="kanban-prop-label">Group columns by</span>
        <mj-dropdown
          AriaLabel="Group columns by"
          data-testid="kanban-group-field-select"
          [Data]="GroupableFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="EffectiveGroupByField"
          (ValueChange)="Patch({ groupByField: AsString($event) })">
        </mj-dropdown>
      </div>

      <div class="kanban-prop-row">
        <span class="kanban-prop-label">Card title field</span>
        <mj-dropdown
          AriaLabel="Card title field"
          data-testid="kanban-title-field-select"
          [Data]="TitleFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="EffectiveTitleField"
          (ValueChange)="Patch({ titleField: AsString($event) })">
        </mj-dropdown>
      </div>

      <div class="kanban-prop-row">
        <span class="kanban-prop-label">Card subtitle field</span>
        <mj-dropdown
          AriaLabel="Card subtitle field"
          data-testid="kanban-subtitle-field-select"
          [Data]="OptionalDisplayFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="config.subtitleField ?? ''"
          (ValueChange)="Patch({ subtitleField: AsOptionalString($event) })">
        </mj-dropdown>
      </div>

      <div class="kanban-prop-row">
        <span class="kanban-prop-label">Card badge field</span>
        <mj-dropdown
          AriaLabel="Card badge field"
          data-testid="kanban-badge-field-select"
          [Data]="OptionalDisplayFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="config.badgeField ?? ''"
          (ValueChange)="Patch({ badgeField: AsOptionalString($event) })">
        </mj-dropdown>
      </div>

      <div class="kanban-prop-row">
        <span class="kanban-prop-label">Sort cards by</span>
        <mj-dropdown
          AriaLabel="Sort cards by"
          data-testid="kanban-sort-field-select"
          [Data]="SortFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="config.sortByField ?? ''"
          (ValueChange)="Patch({ sortByField: AsOptionalString($event) })">
        </mj-dropdown>
      </div>

      <label class="kanban-prop-toggle">
        <input
          type="checkbox"
          data-testid="kanban-unassigned-checkbox"
          [checked]="config.includeUnassignedColumn !== false"
          (change)="Patch({ includeUnassignedColumn: ReadCheckboxValue($event) })" />
        <span>Show unassigned column</span>
      </label>
    </div>
  `,
  styles: [`
    .kanban-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .kanban-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 180px;
    }
    .kanban-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
    .kanban-prop-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      color: var(--mj-text-primary);
      padding-bottom: 6px;
      cursor: pointer;
    }
  `],
})
export class KanbanViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<KanbanViewConfig> {
  private _entity: EntityInfo | null = null;
  private _smartGroupByField: string | null = null;

  /** Host entity metadata whose fields populate the property sheet dropdowns. */
  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.refreshFields();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  /** Active Kanban configuration object. */
  @Input() config: KanbanViewConfig = {};

  /** Emits the updated configuration whenever a user edits a Kanban property. */
  @Output() configChange = new EventEmitter<KanbanViewConfig>();

  /** Groupable fields resolved via `@memberjunction/viewing-core`. */
  public GroupableFields: EntityFieldInfo[] = [];

  /** Readable fields available for card title/subtitle/badge/sort selectors. */
  public DisplayFields: EntityFieldInfo[] = [];

  public GroupableFieldOptions: KanbanDropdownOption[] = [];
  public TitleFieldOptions: KanbanDropdownOption[] = [];
  public OptionalDisplayFieldOptions: KanbanDropdownOption[] = [];
  public SortFieldOptions: KanbanDropdownOption[] = [];

  /** Effective group-by field name (configured or smart default or first resolved groupable field). */
  get EffectiveGroupByField(): string {
    return this.config?.groupByField ?? this._smartGroupByField ?? this.GroupableFields[0]?.Name ?? '';
  }

  /** Effective card title field name (configured, `entity.NameField`, or first visible field). */
  get EffectiveTitleField(): string {
    return (
      this.config?.titleField ??
      this._entity?.NameField?.Name ??
      this.DisplayFields[0]?.Name ??
      ''
    );
  }

  /** Applies a partial config change and emits the updated configuration object. */
  public Patch(change: Partial<KanbanViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
  }

  public AsString(val: unknown): string {
    return typeof val === 'string' ? val : '';
  }

  public AsOptionalString(val: unknown): string | undefined {
    const str = typeof val === 'string' ? val : '';
    return str || undefined;
  }

  /** Reads a checkbox state safely from a DOM change event. */
  public ReadCheckboxValue(event: Event): boolean {
    const target = event.target as HTMLInputElement | null;
    return Boolean(target?.checked);
  }

  private refreshFields(): void {
    if (!this._entity) {
      this.GroupableFields = [];
      this.DisplayFields = [];
      this.GroupableFieldOptions = [];
      this.TitleFieldOptions = [];
      this.OptionalDisplayFieldOptions = [{ Value: '', Label: '(none)' }];
      this.SortFieldOptions = [{ Value: '', Label: '(default order)' }];
      this._smartGroupByField = null;
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const defaults = ResolveSmartViewDefaults(this._entity, user);
    this._smartGroupByField = defaults.KanbanGroupByField;

    const kanbanCandidates = KanbanGroupingEngine.ResolveGroupableFields(this._entity, user);
    const rankedNames = new Map(defaults.RankedCategoricalFields.map((c, idx) => [c.Field.Name.toLowerCase(), { idx, rec: c.IsRecommended }]));
    this.GroupableFields = [...kanbanCandidates].sort((a, b) => {
      const ra = rankedNames.get(a.Name.toLowerCase())?.idx ?? Number.MAX_SAFE_INTEGER;
      const rb = rankedNames.get(b.Name.toLowerCase())?.idx ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });

    const denied = user && this._entity.FieldLevelSecurityApplies
      ? new Set(Array.from(this._entity.GetDeniedReadFields(user)).map((n) => n.toLowerCase()))
      : new Set<string>();
    this.DisplayFields = this._entity.Fields.filter(
      (f) => !f.Name.startsWith('__mj_') && !f.IsPrimaryKey && !denied.has(f.Name.toLowerCase())
    );

    this.GroupableFieldOptions = this.GroupableFields.map((f) => ({
      Value: f.Name,
      Label: rankedNames.get(f.Name.toLowerCase())?.rec ? `★ ${f.DisplayNameOrName}` : f.DisplayNameOrName,
    }));
    this.TitleFieldOptions = this.DisplayFields.map((f) => ({
      Value: f.Name,
      Label: f.DisplayNameOrName,
    }));
    this.OptionalDisplayFieldOptions = [{ Value: '', Label: '(none)' }, ...this.TitleFieldOptions];
    this.SortFieldOptions = [{ Value: '', Label: '(default order)' }, ...this.TitleFieldOptions];
  }
}
