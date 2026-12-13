import { Component, Input, Output, EventEmitter, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo } from '@memberjunction/core';
import { IViewPropSheet } from '../view-type.contracts';
import {
  CalendarMode,
  CalendarViewConfig,
  GetCalendarDateFields,
  ResolveCalendarFields,
} from '@memberjunction/viewing-core';

interface CalendarDropdownOption {
  Value: string;
  Label: string;
}

const CALENDAR_MODE_OPTIONS: readonly CalendarDropdownOption[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'agenda', Label: 'Agenda' },
];

/**
 * CalendarViewPropSheetComponent
 * ------------------------------
 * Configuration sheet for {@link CalendarViewType} (`IViewPropSheet<CalendarViewConfig>`):
 * start date, optional end date, opening mode (Day/Week/Month/Agenda), Color By categorical
 * field, Mini-Month toggle, Drag-to-Reschedule toggle, and Quick-Create toggle.
 */
@Component({
  standalone: false,
  selector: 'mj-calendar-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="calendar-prop-sheet">
      <div class="calendar-prop-row">
        <span class="calendar-prop-label">Starts on</span>
        <mj-dropdown
          AriaLabel="Starts on"
          data-testid="calendar-start-field-select"
          [Data]="StartDateOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="StartFieldName"
          (ValueChange)="OnStartFieldChange($event)">
        </mj-dropdown>
      </div>

      <div class="calendar-prop-row">
        <span class="calendar-prop-label">Ends on</span>
        <mj-dropdown
          AriaLabel="Ends on"
          data-testid="calendar-end-field-select"
          [Data]="EndDateOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="EndFieldName"
          (ValueChange)="OnEndFieldChange($event)">
        </mj-dropdown>
      </div>

      <div class="calendar-prop-row">
        <span class="calendar-prop-label">Opens in</span>
        <mj-dropdown
          AriaLabel="Opens in"
          data-testid="calendar-mode-select"
          [Data]="ModeOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="Mode"
          (ValueChange)="OnModeChange($event)">
        </mj-dropdown>
      </div>

      <div class="calendar-prop-row">
        <span class="calendar-prop-label">Color by</span>
        <mj-dropdown
          AriaLabel="Color by"
          data-testid="calendar-colorby-select"
          [Data]="ColorByOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="ColorByField"
          (ValueChange)="OnColorByChange($event)">
        </mj-dropdown>
      </div>

      <div class="calendar-prop-toggles">
        <label class="calendar-prop-toggle">
          <mj-switch
            [ngModel]="ShowMiniMonth"
            (ngModelChange)="Patch({ showMiniMonth: $event })">
          </mj-switch>
          <span>Mini-Month Sidebar</span>
        </label>

        <label class="calendar-prop-toggle">
          <mj-switch
            [ngModel]="AllowDragReschedule"
            (ngModelChange)="Patch({ allowDragReschedule: $event })">
          </mj-switch>
          <span>Drag to Reschedule</span>
        </label>

        <label class="calendar-prop-toggle">
          <mj-switch
            [ngModel]="EnableQuickCreate"
            (ngModelChange)="Patch({ enableQuickCreate: $event })">
          </mj-switch>
          <span>Click Day to Create</span>
        </label>
      </div>
    </div>
  `,
  styles: [`
    .calendar-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .calendar-prop-row { display: flex; flex-direction: column; gap: 4px; min-width: 170px; }
    .calendar-prop-label { font-size: 12px; font-weight: 500; color: var(--mj-text-secondary); }
    .calendar-prop-toggles {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 16px;
      width: 100%;
      padding-top: 6px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .calendar-prop-toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
  `],
})
export class CalendarViewPropSheetComponent implements IViewPropSheet<CalendarViewConfig> {
  private _entity: EntityInfo | null = null;
  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.DateFields = GetCalendarDateFields(value);
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: CalendarViewConfig = {};
  @Output() configChange = new EventEmitter<CalendarViewConfig>();

  public readonly ModeOptions = CALENDAR_MODE_OPTIONS;
  public DateFields: EntityFieldInfo[] = [];

  get StartDateOptions(): CalendarDropdownOption[] {
    return this.DateFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
  }

  get EndDateOptions(): CalendarDropdownOption[] {
    const startName = this.StartFieldName;
    return [
      { Value: '', Label: '(none: one day)' },
      ...this.DateFields
        .filter((f) => f.Name !== startName)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }

  get ColorByOptions(): CalendarDropdownOption[] {
    const categorical = (this._entity?.Fields ?? []).filter(
      (f) =>
        (f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean) &&
        !f.IsPrimaryKey &&
        !f.Name.toLowerCase().startsWith('__mj_')
    );
    return [
      { Value: '', Label: '(Single color)' },
      ...categorical.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }

  get StartFieldName(): string {
    return ResolveCalendarFields(this._entity, this.config ?? {}).Start?.Name ?? '';
  }

  get EndFieldName(): string {
    return ResolveCalendarFields(this._entity, this.config ?? {}).End?.Name ?? '';
  }

  get Mode(): CalendarMode {
    return this.config?.mode ?? 'month';
  }

  get ColorByField(): string {
    return this.config?.colorByField ?? '';
  }

  get ShowMiniMonth(): boolean {
    return this.config?.showMiniMonth ?? false;
  }

  get AllowDragReschedule(): boolean {
    return this.config?.allowDragReschedule ?? true;
  }

  get EnableQuickCreate(): boolean {
    return this.config?.enableQuickCreate ?? true;
  }

  public OnStartFieldChange(val: unknown): void {
    if (typeof val === 'string' && val) {
      this.Patch({ startFieldName: val });
    }
  }

  public OnEndFieldChange(val: unknown): void {
    const str = typeof val === 'string' ? val : '';
    this.Patch({ endFieldName: str || undefined });
  }

  public OnModeChange(val: unknown): void {
    if (val === 'day' || val === 'week' || val === 'month' || val === 'agenda') {
      this.Patch({ mode: val });
    }
  }

  public OnColorByChange(val: unknown): void {
    const str = typeof val === 'string' ? val.trim() : '';
    this.Patch({ colorByField: str || undefined });
  }

  public Patch(change: Partial<CalendarViewConfig>): void {
    this.config = { ...this.config, ...change };
    this.configChange.emit(this.config);
  }
}
