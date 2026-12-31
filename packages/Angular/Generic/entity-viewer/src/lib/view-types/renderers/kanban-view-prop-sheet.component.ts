import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    ViewEncapsulation,
    inject,
} from '@angular/core';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    KanbanGroupingEngine,
    KanbanSummaryOp,
    PivotNumberFormat,
    ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/**
 * Configuration persisted for a Kanban view type (`KanbanViewType`).
 * Maps 1:1 to `@memberjunction/viewing-core`'s `KanbanViewConfigSpec` and {@link KanbanConfig}.
 */
export interface KanbanViewConfig {
    /** Entity field name used to bucket records into columns (e.g. `'Status'`, `'Stage'`). */
    groupByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional horizontal swimlane grouping field. */
    swimlaneField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional numeric field aggregated into column & swimlane summary chips. */
    summaryField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Aggregation operator for `summaryField` (`'sum' | 'avg' | 'min' | 'max' | 'count'`). */
    summaryOp?: KanbanSummaryOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Display number format for column summary chips. */
    summaryFormat?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Entity field displayed as the Kanban card title (defaults to `entity.NameField`). */
    titleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional entity field displayed as card subtitle. */
    subtitleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional entity field displayed as a badge pill on the card. */
    badgeField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional owner/assignee field displayed as avatar initials. */
    avatarField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional due date field with overdue highlighting. */
    dueDateField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional priority pill field. */
    priorityField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional numeric 0-100 completion field rendered as a card progress bar. */
    progressField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional field used to sort cards inside each column. */
    sortByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Sort direction within each column (`'asc'` | `'desc'`). */
    sortDirection?: 'asc' | 'desc'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Whether to render an Unassigned column for null/blank grouping values (default `true`). */
    includeUnassignedColumn?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional custom label for the Unassigned column. */
    unassignedLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional per-column WIP limit map keyed by column key. */
    wipLimits?: Record<string, number>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional explicit column order. */
    columnOrder?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional collapsed column keys rendered as 44px vertical rails. */
    collapsedColumns?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Optional collapsed swimlane keys. */
    collapsedSwimlanes?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Shows inline `+ Add card` quick-add inputs at the bottom of columns when true. */
    enableQuickAdd?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Allows drag-and-drop moves (when entity/FLS permits). */
    allowCardDrag?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    /** Compact embedded dashboard card presentation. */
    compactMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Option item bound to `<mj-dropdown>` inside the Kanban property sheet. */
export interface KanbanDropdownOption {
    Value: string;
    Label: string;
}

const SUMMARY_OP_OPTIONS: readonly KanbanDropdownOption[] = [
    { Value: 'sum', Label: 'Sum' },
    { Value: 'avg', Label: 'Average' },
    { Value: 'min', Label: 'Min' },
    { Value: 'max', Label: 'Max' },
    { Value: 'count', Label: 'Count' },
];

const SUMMARY_FORMAT_OPTIONS: readonly KanbanDropdownOption[] = [
    { Value: 'compact', Label: 'Compact (12.4K)' },
    { Value: 'currency', Label: 'Currency ($12,400)' },
    { Value: 'number', Label: 'Number (12,400)' },
    { Value: 'integer', Label: 'Integer' },
    { Value: 'percent', Label: 'Percent (%)' },
];

const SORT_DIRECTION_OPTIONS: readonly KanbanDropdownOption[] = [
    { Value: 'asc', Label: 'Ascending (A → Z)' },
    { Value: 'desc', Label: 'Descending (Z → A)' },
];

/**
 * Configuration property sheet for {@link KanbanViewType} implementing {@link IViewPropSheet}.
 * Configures column grouping, horizontal swimlanes, numeric column summaries, WIP limits,
 * rich card field roles (title, subtitle, badge, priority, avatar, due date, progress),
 * sorting, and inline quick-add.
 */
@Component({
    standalone: false,
    selector: 'mj-kanban-view-prop-sheet',
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="kanban-prop-sheet">
            <div class="kanban-prop-section">
                <div class="kanban-prop-section-title">
                    <i class="fa-solid fa-table-columns" aria-hidden="true"></i>
                    <span>Columns, Swimlanes &amp; Sort</span>
                </div>
                <div class="kanban-prop-grid">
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
                            (ValueChange)="OnGroupByFieldChange(AsString($event))">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Horizontal swimlanes</span>
                        <mj-dropdown
                            AriaLabel="Horizontal swimlanes"
                            data-testid="kanban-swimlane-field-select"
                            [Data]="SwimlaneFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.swimlaneField ?? ''"
                            (ValueChange)="Patch({ swimlaneField: AsNullableString($event) })">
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

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Sort direction</span>
                        <mj-dropdown
                            AriaLabel="Sort direction"
                            data-testid="kanban-sort-dir-select"
                            [Data]="SortDirectionOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [ngModel]="config.sortDirection ?? 'asc'"
                            (ValueChange)="Patch({ sortDirection: AsSortDirection($event) })">
                        </mj-dropdown>
                    </div>
                </div>

                <div class="kanban-prop-toggles">
                    <label class="kanban-prop-toggle">
                        <input
                            type="checkbox"
                            data-testid="kanban-unassigned-checkbox"
                            [checked]="config.includeUnassignedColumn !== false"
                            (change)="Patch({ includeUnassignedColumn: ReadCheckboxValue($event) })" />
                        <span>Show unassigned column</span>
                    </label>
                    <label class="kanban-prop-toggle">
                        <input
                            type="checkbox"
                            data-testid="kanban-quick-add-checkbox"
                            [checked]="config.enableQuickAdd === true"
                            (change)="Patch({ enableQuickAdd: ReadCheckboxValue($event) })" />
                        <span>Enable inline + Add card</span>
                    </label>
                </div>
            </div>

            <div class="kanban-prop-section">
                <div class="kanban-prop-section-title">
                    <i class="fa-solid fa-calculator" aria-hidden="true"></i>
                    <span>Column Summary Metric &amp; WIP Limits</span>
                </div>
                <div class="kanban-prop-grid">
                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Summary field</span>
                        <mj-dropdown
                            AriaLabel="Summary field"
                            data-testid="kanban-summary-field-select"
                            [Data]="NumericFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.summaryField ?? ''"
                            (ValueChange)="Patch({ summaryField: AsNullableString($event) })">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Aggregation</span>
                        <mj-dropdown
                            AriaLabel="Summary aggregation"
                            data-testid="kanban-summary-op-select"
                            [Data]="SummaryOpOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [ngModel]="config.summaryOp ?? 'sum'"
                            (ValueChange)="Patch({ summaryOp: AsSummaryOp($event) })">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Summary format</span>
                        <mj-dropdown
                            AriaLabel="Summary format"
                            data-testid="kanban-summary-format-select"
                            [Data]="SummaryFormatOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [ngModel]="config.summaryFormat ?? 'compact'"
                            (ValueChange)="Patch({ summaryFormat: AsSummaryFormat($event) })">
                        </mj-dropdown>
                    </div>
                </div>

                @if (WipColumnKeys.length > 0) {
                    <div class="kanban-wip-editor">
                        <div class="kanban-wip-header">
                            <span class="kanban-prop-label">WIP limits per column (leave blank for unlimited)</span>
                            @if (HasAnyWipLimits) {
                                <button
                                    mjButton
                                    type="button"
                                    Variant="flat"
                                    Size="sm"
                                    (click)="ClearAllWipLimits()">
                                    Clear limits
                                </button>
                            }
                        </div>
                        <div class="kanban-wip-grid">
                            @for (colKey of WipColumnKeys; track colKey) {
                                <label class="kanban-wip-item">
                                    <span class="kanban-wip-col-name">{{ colKey }}</span>
                                    <input
                                        type="number"
                                        min="1"
                                        step="1"
                                        class="kanban-wip-input"
                                        placeholder="∞"
                                        [attr.data-testid]="'kanban-wip-input-' + colKey"
                                        [value]="GetWipLimit(colKey) ?? ''"
                                        (change)="OnWipLimitChange(colKey, $event)" />
                                </label>
                            }
                        </div>
                    </div>
                }
            </div>

            <div class="kanban-prop-section">
                <div class="kanban-prop-section-title">
                    <i class="fa-solid fa-id-card" aria-hidden="true"></i>
                    <span>Card Display Fields</span>
                </div>
                <div class="kanban-prop-grid">
                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Card title</span>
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
                        <span class="kanban-prop-label">Subtitle</span>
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
                        <span class="kanban-prop-label">Badge pill</span>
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
                        <span class="kanban-prop-label">Priority</span>
                        <mj-dropdown
                            AriaLabel="Card priority field"
                            data-testid="kanban-priority-field-select"
                            [Data]="OptionalDisplayFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.priorityField ?? ''"
                            (ValueChange)="Patch({ priorityField: AsOptionalString($event) })">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Owner / Avatar</span>
                        <mj-dropdown
                            AriaLabel="Card avatar field"
                            data-testid="kanban-avatar-field-select"
                            [Data]="OptionalDisplayFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.avatarField ?? ''"
                            (ValueChange)="Patch({ avatarField: AsOptionalString($event) })">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Due date</span>
                        <mj-dropdown
                            AriaLabel="Card due date field"
                            data-testid="kanban-duedate-field-select"
                            [Data]="DateFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.dueDateField ?? ''"
                            (ValueChange)="Patch({ dueDateField: AsOptionalString($event) })">
                        </mj-dropdown>
                    </div>

                    <div class="kanban-prop-row">
                        <span class="kanban-prop-label">Progress (%)</span>
                        <mj-dropdown
                            AriaLabel="Card progress field"
                            data-testid="kanban-progress-field-select"
                            [Data]="NumericFieldOptions"
                            TextField="Label"
                            ValueField="Value"
                            [ValuePrimitive]="true"
                            [Filterable]="true"
                            [ngModel]="config.progressField ?? ''"
                            (ValueChange)="Patch({ progressField: AsOptionalString($event) })">
                        </mj-dropdown>
                    </div>
                </div>
            </div>
        </div>
    `,
    styles: [`
        .kanban-prop-sheet {
            display: flex;
            flex-direction: column;
            gap: 14px;
            padding: 14px;
            background: var(--mj-bg-surface-card);
            border-bottom: 1px solid var(--mj-border-default);
        }
        .kanban-prop-section {
            display: flex;
            flex-direction: column;
            gap: 10px;
            padding-bottom: 12px;
            border-bottom: 1px solid var(--mj-border-subtle);
        }
        .kanban-prop-section:last-child {
            padding-bottom: 0;
            border-bottom: none;
        }
        .kanban-prop-section-title {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: 12px;
            font-weight: 700;
            color: var(--mj-text-primary);
            letter-spacing: 0.01em;
        }
        .kanban-prop-section-title i {
            color: var(--mj-brand-primary);
            font-size: 11px;
        }
        .kanban-prop-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
            gap: 10px 12px;
        }
        .kanban-prop-row {
            display: flex;
            flex-direction: column;
            gap: 4px;
            min-width: 0;
        }
        .kanban-prop-label {
            font-size: 11.5px;
            font-weight: 600;
            color: var(--mj-text-secondary);
        }
        .kanban-prop-toggles {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 16px;
        }
        .kanban-prop-toggle {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12.5px;
            color: var(--mj-text-primary);
            cursor: pointer;
            user-select: none;
        }
        .kanban-prop-toggle input {
            accent-color: var(--mj-brand-primary);
            cursor: pointer;
        }
        .kanban-wip-editor {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding: 10px;
            border-radius: 8px;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
        }
        .kanban-wip-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }
        .kanban-wip-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
            gap: 8px;
        }
        .kanban-wip-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 4px 8px;
            border-radius: 6px;
            background: var(--mj-bg-surface-sunken);
            border: 1px solid var(--mj-border-default);
            font-size: 12px;
            color: var(--mj-text-primary);
        }
        .kanban-wip-col-name {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .kanban-wip-input {
            width: 54px;
            padding: 2px 6px;
            border-radius: 4px;
            border: 1px solid var(--mj-border-strong);
            background: var(--mj-bg-surface);
            color: var(--mj-text-primary);
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 12px;
            text-align: right;
        }
    `],
})
export class KanbanViewPropSheetComponent
    extends BaseAngularComponent
    implements IViewPropSheet<KanbanViewConfig>
{
    private readonly cdr = inject(ChangeDetectorRef);
    private _entity: EntityInfo | null = null;
    private _config: KanbanViewConfig = {};
    private _activeColumnKeys: readonly string[] = [];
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
    @Input()
    set config(value: KanbanViewConfig) {
        this._config = value ?? {};
        this.rebuildWipColumnKeys();
        this.cdr.markForCheck();
    }
    get config(): KanbanViewConfig {
        return this._config;
    }

    /** Optional live column keys currently visible on the board (for dynamic WIP editing). */
    @Input()
    set ActiveColumnKeys(value: readonly string[]) {
        this._activeColumnKeys = value ?? [];
        this.rebuildWipColumnKeys();
        this.cdr.markForCheck();
    }
    get ActiveColumnKeys(): readonly string[] {
        return this._activeColumnKeys;
    }

    /** Emits the updated configuration whenever a user edits a Kanban property. */
    @Output() configChange = new EventEmitter<KanbanViewConfig>();

    public GroupableFields: EntityFieldInfo[] = [];
    public DisplayFields: EntityFieldInfo[] = [];

    public GroupableFieldOptions: KanbanDropdownOption[] = [];
    public SwimlaneFieldOptions: KanbanDropdownOption[] = [];
    public TitleFieldOptions: KanbanDropdownOption[] = [];
    public OptionalDisplayFieldOptions: KanbanDropdownOption[] = [];
    public SortFieldOptions: KanbanDropdownOption[] = [];
    public NumericFieldOptions: KanbanDropdownOption[] = [];
    public DateFieldOptions: KanbanDropdownOption[] = [];
    public WipColumnKeys: string[] = [];

    public readonly SummaryOpOptions: KanbanDropdownOption[] = [...SUMMARY_OP_OPTIONS];
    public readonly SummaryFormatOptions: KanbanDropdownOption[] = [...SUMMARY_FORMAT_OPTIONS];
    public readonly SortDirectionOptions: KanbanDropdownOption[] = [...SORT_DIRECTION_OPTIONS];

    /** Effective group-by field name (configured, smart default, or first resolved groupable field). */
    get EffectiveGroupByField(): string {
        return this._config?.groupByField ?? this._smartGroupByField ?? this.GroupableFields[0]?.Name ?? '';
    }

    /** Effective card title field name (configured, `entity.NameField`, or first visible field). */
    get EffectiveTitleField(): string {
        return (
            this._config?.titleField ??
            this._entity?.NameField?.Name ??
            this.DisplayFields[0]?.Name ??
            ''
        );
    }

    get HasAnyWipLimits(): boolean {
        return Object.keys(this._config?.wipLimits ?? {}).length > 0;
    }

    /** Handles group-by field change and clears colliding swimlane selection. */
    public OnGroupByFieldChange(fieldName: string): void {
        const clearSwimlane =
            this._config?.swimlaneField &&
            this._config.swimlaneField.toLowerCase() === fieldName.toLowerCase();
        this.Patch({
            groupByField: fieldName,
            ...(clearSwimlane ? { swimlaneField: null } : {}),
        });
    }

    /** Reads configured WIP limit for a column key, if any. */
    public GetWipLimit(colKey: string): number | undefined {
        const limits = this._config?.wipLimits;
        if (!limits) return undefined;
        return limits[colKey];
    }

    /** Updates or removes a single column's WIP limit. */
    public OnWipLimitChange(colKey: string, event: Event): void {
        const input = event.target as HTMLInputElement | null;
        const raw = input?.value?.trim() ?? '';
        const nextLimits: Record<string, number> = { ...(this._config?.wipLimits ?? {}) };
        const parsed = raw ? Number(raw) : NaN;
        if (Number.isFinite(parsed) && parsed >= 1) {
            nextLimits[colKey] = Math.floor(parsed);
        } else {
            delete nextLimits[colKey];
        }
        this.Patch({ wipLimits: Object.keys(nextLimits).length > 0 ? nextLimits : undefined });
    }

    /** Removes all configured WIP limits. */
    public ClearAllWipLimits(): void {
        this.Patch({ wipLimits: undefined });
    }

    /** Applies a partial config change and emits the updated configuration object. */
    public Patch(change: Partial<KanbanViewConfig>): void {
        this._config = { ...(this._config ?? {}), ...change };
        this.rebuildWipColumnKeys();
        this.configChange.emit(this._config);
        this.cdr.markForCheck();
    }

    public AsString(val: unknown): string {
        return typeof val === 'string' ? val : '';
    }

    public AsOptionalString(val: unknown): string | undefined {
        const str = typeof val === 'string' ? val : '';
        return str || undefined;
    }

    public AsNullableString(val: unknown): string | null {
        const str = typeof val === 'string' ? val : '';
        return str || null;
    }

    public AsSummaryOp(val: unknown): KanbanSummaryOp {
        if (val === 'sum' || val === 'avg' || val === 'min' || val === 'max' || val === 'count') {
            return val;
        }
        return 'sum';
    }

    public AsSummaryFormat(val: unknown): PivotNumberFormat {
        if (val === 'number' || val === 'currency' || val === 'percent' || val === 'compact' || val === 'integer') {
            return val;
        }
        return 'compact';
    }

    public AsSortDirection(val: unknown): 'asc' | 'desc' {
        return val === 'desc' ? 'desc' : 'asc';
    }

    /** Reads a checkbox state safely from a DOM change event. */
    public ReadCheckboxValue(event: Event): boolean {
        const target = event.target as HTMLInputElement | null;
        return Boolean(target?.checked);
    }

    private refreshFields(): void {
        if (!this._entity) {
            this.resetEmptyOptions();
            return;
        }
        const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
        const defaults = ResolveSmartViewDefaults(this._entity, user);
        this._smartGroupByField = defaults.KanbanGroupByField;

        const kanbanCandidates = KanbanGroupingEngine.ResolveGroupableFields(this._entity, user);
        const rankedNames = new Map(
            defaults.RankedCategoricalFields.map((c, idx) => [
                c.Field.Name.toLowerCase(),
                { idx, rec: c.IsRecommended },
            ]),
        );
        this.GroupableFields = [...kanbanCandidates].sort((a, b) => {
            const ra = rankedNames.get(a.Name.toLowerCase())?.idx ?? Number.MAX_SAFE_INTEGER;
            const rb = rankedNames.get(b.Name.toLowerCase())?.idx ?? Number.MAX_SAFE_INTEGER;
            return ra - rb;
        });

        const denied =
            user && this._entity.EffectiveReadFieldSecurityApplies
                ? new Set(Array.from(this._entity.GetEffectiveDeniedReadFields(user)).map((n) => n.toLowerCase()))
                : new Set<string>();
        this.DisplayFields = this._entity.Fields.filter(
            (f) => !f.Name.startsWith('__mj_') && !f.IsPrimaryKey && !denied.has(f.Name.toLowerCase()),
        );

        this.GroupableFieldOptions = this.GroupableFields.map((f) => ({
            Value: f.Name,
            Label: rankedNames.get(f.Name.toLowerCase())?.rec ? `★ ${f.DisplayNameOrName}` : f.DisplayNameOrName,
        }));
        this.SwimlaneFieldOptions = [{ Value: '', Label: '(no swimlanes)' }, ...this.GroupableFieldOptions];
        this.TitleFieldOptions = this.DisplayFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
        this.OptionalDisplayFieldOptions = [{ Value: '', Label: '(none)' }, ...this.TitleFieldOptions];
        this.SortFieldOptions = [{ Value: '', Label: '(default order)' }, ...this.TitleFieldOptions];

        const numericFields = this.DisplayFields.filter((f) => f.TSType === 'number');
        this.NumericFieldOptions = [
            { Value: '', Label: '(none)' },
            ...numericFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
        ];

        const dateFields = this.DisplayFields.filter((f) => f.TSType === 'Date');
        this.DateFieldOptions = [
            { Value: '', Label: '(none)' },
            ...dateFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
        ];
        this.rebuildWipColumnKeys();
        this.cdr.markForCheck();
    }

    private rebuildWipColumnKeys(): void {
        const keys = new Set<string>();
        const groupField = this._entity?.Fields.find(
            (f) => f.Name.toLowerCase() === this.EffectiveGroupByField.toLowerCase(),
        );
        if (groupField?.EntityFieldValues?.length) {
            const sorted = [...groupField.EntityFieldValues].sort((a, b) => a.Sequence - b.Sequence);
            for (const v of sorted) {
                if (v.Value) keys.add(v.Value);
            }
        }
        for (const colKey of this._activeColumnKeys) {
            if (colKey && !colKey.startsWith('__')) keys.add(colKey);
        }
        for (const existing of Object.keys(this._config?.wipLimits ?? {})) {
            if (existing) keys.add(existing);
        }
        this.WipColumnKeys = Array.from(keys);
    }

    private resetEmptyOptions(): void {
        this.GroupableFields = [];
        this.DisplayFields = [];
        this.GroupableFieldOptions = [];
        this.SwimlaneFieldOptions = [{ Value: '', Label: '(no swimlanes)' }];
        this.TitleFieldOptions = [];
        this.OptionalDisplayFieldOptions = [{ Value: '', Label: '(none)' }];
        this.SortFieldOptions = [{ Value: '', Label: '(default order)' }];
        this.NumericFieldOptions = [{ Value: '', Label: '(none)' }];
        this.DateFieldOptions = [{ Value: '', Label: '(none)' }];
        this.WipColumnKeys = [];
        this._smartGroupByField = null;
        this.cdr.markForCheck();
    }
}
