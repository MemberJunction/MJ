import { Component, Input, Output, EventEmitter, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { IViewPropSheet } from '../view-type.contracts';
import { CalendarMode, CalendarViewConfig, GetCalendarDateFields, ResolveCalendarFields } from '@memberjunction/viewing-core';

interface CalendarDropdownOption {
  Value: string;
  Label: string;
}

const CALENDAR_MODE_OPTIONS: readonly CalendarDropdownOption[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
];

/**
 * CalendarViewPropSheetComponent
 * ------------------------------
 * The Calendar view type's configuration sheet ({@link IViewPropSheet}): the start field, the
 * optional end field, and the layout the view opens in. Uses searchable `<mj-dropdown [Filterable]="true">`.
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
    </div>
  `,
  styles: [`
    .calendar-prop-sheet { display: flex; flex-wrap: wrap; gap: 12px; padding: 12px; }
    .calendar-prop-row { display: flex; flex-direction: column; gap: 4px; min-width: 180px; }
    .calendar-prop-label { font-size: 12px; font-weight: 500; color: var(--mj-text-secondary); }
  `],
})
export class CalendarViewPropSheetComponent implements IViewPropSheet<CalendarViewConfig> {
  private _entity: EntityInfo | null = null;
  /** The entity whose date fields are offered. */
  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.DateFields = GetCalendarDateFields(value);
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  /** The current configuration. */
  @Input() config: CalendarViewConfig = {};

  /** Emitted with the full updated configuration on every change. */
  @Output() configChange = new EventEmitter<CalendarViewConfig>();

  public readonly ModeOptions = CALENDAR_MODE_OPTIONS;

  /** The entity's date fields, in the order the calendar falls back through them. */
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

  /** The effective start field (the configured one, or the default the calendar uses). */
  get StartFieldName(): string {
    return ResolveCalendarFields(this._entity, this.config ?? {}).Start?.Name ?? '';
  }

  /** The effective end field, or '' for none. */
  get EndFieldName(): string {
    return ResolveCalendarFields(this._entity, this.config ?? {}).End?.Name ?? '';
  }

  /** The layout the view opens in. */
  get Mode(): CalendarMode {
    return this.config?.mode ?? 'month';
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
    if (val === 'day' || val === 'week' || val === 'month') {
      this.Patch({ mode: val });
    }
  }

  /** Apply a partial change and emit the full config. */
  Patch(change: Partial<CalendarViewConfig>): void {
    this.config = { ...this.config, ...change };
    this.configChange.emit(this.config);
  }
}
