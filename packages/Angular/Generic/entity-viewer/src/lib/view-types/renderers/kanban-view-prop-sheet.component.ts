import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { KanbanGroupingEngine } from '@memberjunction/viewing-core';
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

/**
 * Configuration property sheet for {@link KanbanViewType} implementing {@link IViewPropSheet}.
 * Uses {@link KanbanGroupingEngine.ResolveGroupableFields} so available grouping fields stay aligned
 * with the host entity's metadata and field-level security.
 */
@Component({
  standalone: false,
  selector: 'mj-kanban-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="kanban-prop-sheet">
      <label class="kanban-prop-row">
        <span>Group columns by</span>
        <select
          class="mj-input"
          data-testid="kanban-group-field-select"
          [value]="EffectiveGroupByField"
          (change)="Patch({ groupByField: ReadSelectValue($event) })">
          @for (field of GroupableFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === EffectiveGroupByField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="kanban-prop-row">
        <span>Card title field</span>
        <select
          class="mj-input"
          data-testid="kanban-title-field-select"
          [value]="EffectiveTitleField"
          (change)="Patch({ titleField: ReadSelectValue($event) })">
          @for (field of DisplayFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === EffectiveTitleField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="kanban-prop-row">
        <span>Card subtitle field</span>
        <select
          class="mj-input"
          data-testid="kanban-subtitle-field-select"
          [value]="config.subtitleField ?? ''"
          (change)="Patch({ subtitleField: ReadOptionalSelectValue($event) })">
          <option value="">(none)</option>
          @for (field of DisplayFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === config.subtitleField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="kanban-prop-row">
        <span>Card badge field</span>
        <select
          class="mj-input"
          data-testid="kanban-badge-field-select"
          [value]="config.badgeField ?? ''"
          (change)="Patch({ badgeField: ReadOptionalSelectValue($event) })">
          <option value="">(none)</option>
          @for (field of DisplayFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === config.badgeField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="kanban-prop-row">
        <span>Sort cards by</span>
        <select
          class="mj-input"
          data-testid="kanban-sort-field-select"
          [value]="config.sortByField ?? ''"
          (change)="Patch({ sortByField: ReadOptionalSelectValue($event) })">
          <option value="">(default order)</option>
          @for (field of DisplayFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === config.sortByField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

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
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      min-width: 160px;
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

  /** Effective group-by field name (configured or first resolved groupable field). */
  get EffectiveGroupByField(): string {
    return this.config?.groupByField ?? this.GroupableFields[0]?.Name ?? '';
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

  /** Reads the selected value from an HTML `<select>` change event safely without `any`. */
  public ReadSelectValue(event: Event): string {
    const target = event.target as HTMLSelectElement | null;
    return target?.value ?? '';
  }

  /** Reads an optional `<select>` value, returning `undefined` when blank. */
  public ReadOptionalSelectValue(event: Event): string | undefined {
    const val = this.ReadSelectValue(event);
    return val ? val : undefined;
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
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    this.GroupableFields = KanbanGroupingEngine.ResolveGroupableFields(this._entity, user);
    this.DisplayFields = this._entity.Fields.filter(
      (f) => !f.Name.startsWith('__mj_') && !f.IsPrimaryKey
    );
  }
}
