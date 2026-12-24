import { ChangeDetectorRef, Component, EventEmitter, inject, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo } from '@memberjunction/core';
import { TimeSegmentGrouping, TimelineSortOrder } from '@memberjunction/ng-timeline';
import { TimelineViewConfigSpec, TimelineZoomLevel } from '@memberjunction/viewing-core';
import { TimelineOrientation } from '../../types';
import { IViewPropSheet } from '../view-type.contracts';

/**
 * The persisted configuration shape for the Timeline view type (Chronological Feed + Gantt Swimlanes).
 */
export interface TimelineViewConfig extends TimelineViewConfigSpec {
  orientation?: TimelineOrientation;
  sortOrder?: TimelineSortOrder;
  segmentGrouping?: TimeSegmentGrouping;
}

interface TimelinePropDropdownOption {
  Value: string;
  Label: string;
}

const LAYOUT_MODE_OPTIONS: readonly TimelinePropDropdownOption[] = [
  { Value: 'feed', Label: 'Chronological Feed' },
  { Value: 'gantt', Label: 'Gantt Swimlanes' },
];

const ORIENTATION_OPTIONS: readonly TimelinePropDropdownOption[] = [
  { Value: 'vertical', Label: 'Vertical' },
  { Value: 'horizontal', Label: 'Horizontal' },
];

const SORT_ORDER_OPTIONS: readonly TimelinePropDropdownOption[] = [
  { Value: 'desc', Label: 'Newest First' },
  { Value: 'asc', Label: 'Oldest First' },
];

const SEGMENT_GROUPING_OPTIONS: readonly TimelinePropDropdownOption[] = [
  { Value: 'none', Label: 'None (Flat)' },
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

const ZOOM_LEVEL_OPTIONS: readonly TimelinePropDropdownOption[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

/**
 * Returns true when a field stores a raw GUID or non-virtual foreign-key ID rather than human-readable labels.
 */
function isGuidOrRawForeignKey(field: EntityFieldInfo): boolean {
  const sqlType = (field.Type ?? '').trim().toLowerCase();
  if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
    return true;
  }
  return Boolean(field.RelatedEntityID && !field.IsVirtual);
}

/**
 * Configuration property sheet for {@link TimelineViewType} (`IViewPropSheet<TimelineViewConfig>`).
 * Exposes Layout Mode (`feed | gantt`), Start Date field, Feed options (Orientation, Sort Order,
 * Segment Grouping), and Gantt options (End Date, Zoom Level, Swimlane, Color By, Progress,
 * Today Marker toggle, Drag-to-Reschedule toggle).
 */
@Component({
  standalone: false,
  selector: 'mj-timeline-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="timeline-prop-sheet" data-testid="timeline-prop-sheet">
      <div class="timeline-prop-grid">
        <div class="timeline-prop-row">
          <span class="timeline-prop-label">Layout Mode</span>
          <mj-dropdown
            AriaLabel="Layout Mode"
            data-testid="timeline-layout-mode-select"
            [Data]="LayoutModeOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="LayoutMode"
            (ValueChange)="OnLayoutModeChange($event)">
          </mj-dropdown>
        </div>

        <div class="timeline-prop-row">
          <span class="timeline-prop-label">{{ LayoutMode === 'gantt' ? 'Start Date Field' : 'Event Date Field' }}</span>
          <mj-dropdown
            AriaLabel="Date Field"
            data-testid="timeline-date-field-select"
            [Data]="DateFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="DateFieldName"
            (ValueChange)="OnDateFieldNameChange($event)">
          </mj-dropdown>
        </div>

        @if (LayoutMode === 'feed') {
          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Orientation</span>
            <mj-dropdown
              AriaLabel="Orientation"
              data-testid="timeline-orientation-select"
              [Data]="OrientationOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="Orientation"
              (ValueChange)="OnOrientationChange($event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Sort Order</span>
            <mj-dropdown
              AriaLabel="Sort Order"
              data-testid="timeline-sort-order-select"
              [Data]="SortOrderOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="SortOrder"
              (ValueChange)="OnSortOrderChange($event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Segment Grouping</span>
            <mj-dropdown
              AriaLabel="Segment Grouping"
              data-testid="timeline-segment-grouping-select"
              [Data]="SegmentGroupingOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="SegmentGrouping"
              (ValueChange)="OnSegmentGroupingChange($event)">
            </mj-dropdown>
          </div>
        } @else {
          <div class="timeline-prop-row">
            <span class="timeline-prop-label">End Date Field</span>
            <mj-dropdown
              AriaLabel="End Date Field"
              data-testid="timeline-end-date-field-select"
              [Data]="EndDateFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="EndDateFieldName"
              (ValueChange)="OnOptionalFieldChange('endDateFieldName', $event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Zoom Level</span>
            <mj-dropdown
              AriaLabel="Zoom Level"
              data-testid="timeline-zoom-level-select"
              [Data]="ZoomLevelOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="ZoomLevel"
              (ValueChange)="OnZoomLevelChange($event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Swimlane Field</span>
            <mj-dropdown
              AriaLabel="Swimlane Field"
              data-testid="timeline-swimlane-field-select"
              [Data]="SwimlaneFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="SwimlaneField"
              (ValueChange)="OnOptionalFieldChange('swimlaneField', $event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Color By</span>
            <mj-dropdown
              AriaLabel="Color By"
              data-testid="timeline-colorby-field-select"
              [Data]="ColorByFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="ColorByField"
              (ValueChange)="OnOptionalFieldChange('colorByField', $event)">
            </mj-dropdown>
          </div>

          <div class="timeline-prop-row">
            <span class="timeline-prop-label">Progress Field</span>
            <mj-dropdown
              AriaLabel="Progress Field"
              data-testid="timeline-progress-field-select"
              [Data]="ProgressFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="ProgressField"
              (ValueChange)="OnOptionalFieldChange('progressField', $event)">
            </mj-dropdown>
          </div>
        }
      </div>

      @if (LayoutMode === 'gantt') {
        <div class="timeline-prop-toggles">
          <label class="timeline-prop-toggle" data-testid="timeline-today-marker-toggle">
            <mj-switch
              [ngModel]="ShowTodayMarker"
              (ngModelChange)="Patch({ showTodayMarker: $event })">
            </mj-switch>
            <span>Show Today Marker</span>
          </label>

          <label class="timeline-prop-toggle" data-testid="timeline-drag-reschedule-toggle">
            <mj-switch
              [ngModel]="AllowDragReschedule"
              (ngModelChange)="Patch({ allowDragReschedule: $event })">
            </mj-switch>
            <span>Drag to Reschedule</span>
          </label>
        </div>
      }
    </div>
  `,
  styles: [`
    .timeline-prop-sheet {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 12px;
      background: var(--mj-bg-surface);
    }
    .timeline-prop-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }
    .timeline-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 175px;
    }
    .timeline-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
    .timeline-prop-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 18px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .timeline-prop-toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
  `],
})
export class TimelineViewPropSheetComponent implements IViewPropSheet<TimelineViewConfig> {
  private readonly cdr = inject(ChangeDetectorRef);
  private _entity: EntityInfo | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.rebuildFieldOptions();
    this.cdr.markForCheck();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: TimelineViewConfig = {};

  @Output() configChange = new EventEmitter<TimelineViewConfig>();

  public readonly LayoutModeOptions = LAYOUT_MODE_OPTIONS;
  public readonly OrientationOptions = ORIENTATION_OPTIONS;
  public readonly SortOrderOptions = SORT_ORDER_OPTIONS;
  public readonly SegmentGroupingOptions = SEGMENT_GROUPING_OPTIONS;
  public readonly ZoomLevelOptions = ZOOM_LEVEL_OPTIONS;

  public DateFields: EntityFieldInfo[] = [];
  public SwimlaneFieldOptions: TimelinePropDropdownOption[] = [];
  public ColorByFieldOptions: TimelinePropDropdownOption[] = [];
  public ProgressFieldOptions: TimelinePropDropdownOption[] = [];

  public get DateFieldOptions(): TimelinePropDropdownOption[] {
    return this.DateFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
  }

  public get EndDateFieldOptions(): TimelinePropDropdownOption[] {
    const startName = this.DateFieldName;
    return [
      { Value: '', Label: '(Milestone)' },
      ...this.DateFields
        .filter((f) => f.Name !== startName)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }

  public get LayoutMode(): 'feed' | 'gantt' {
    return this.config?.layoutMode ?? 'feed';
  }

  public get DateFieldName(): string {
    if (this.config?.dateFieldName) {
      return this.config.dateFieldName;
    }
    return this.DateFields[0]?.Name ?? '';
  }

  public get EndDateFieldName(): string {
    return this.config?.endDateFieldName ?? '';
  }

  public get Orientation(): TimelineOrientation {
    return this.config?.orientation ?? 'vertical';
  }

  public get SortOrder(): TimelineSortOrder {
    return this.config?.sortOrder ?? 'desc';
  }

  public get SegmentGrouping(): TimeSegmentGrouping {
    return this.config?.segmentGrouping ?? 'month';
  }

  public get ZoomLevel(): TimelineZoomLevel {
    return this.config?.zoomLevel ?? 'month';
  }

  public get SwimlaneField(): string {
    return this.config?.swimlaneField ?? '';
  }

  public get ColorByField(): string {
    return this.config?.colorByField ?? '';
  }

  public get ProgressField(): string {
    return this.config?.progressField ?? '';
  }

  public get ShowTodayMarker(): boolean {
    return this.config?.showTodayMarker ?? true;
  }

  public get AllowDragReschedule(): boolean {
    return this.config?.allowDragReschedule ?? true;
  }

  public OnLayoutModeChange(val: unknown): void {
    if (val === 'feed' || val === 'gantt') {
      this.Patch({ layoutMode: val });
    }
  }

  public OnDateFieldNameChange(val: unknown): void {
    if (typeof val !== 'string' || val.trim().length === 0) {
      return;
    }
    const nextStart = val.trim();
    const clearEnd =
      this.config?.endDateFieldName &&
      this.config.endDateFieldName.toLowerCase() === nextStart.toLowerCase();
    this.Patch({
      dateFieldName: nextStart,
      ...(clearEnd ? { endDateFieldName: undefined } : {}),
    });
  }

  public OnOrientationChange(val: unknown): void {
    if (val === 'vertical' || val === 'horizontal') {
      this.Patch({ orientation: val });
    }
  }

  public OnSortOrderChange(val: unknown): void {
    if (val === 'asc' || val === 'desc') {
      this.Patch({ sortOrder: val });
    }
  }

  public OnSegmentGroupingChange(val: unknown): void {
    if (
      val === 'none' ||
      val === 'day' ||
      val === 'week' ||
      val === 'month' ||
      val === 'quarter' ||
      val === 'year'
    ) {
      this.Patch({ segmentGrouping: val });
    }
  }

  public OnZoomLevelChange(val: unknown): void {
    if (val === 'day' || val === 'week' || val === 'month' || val === 'quarter' || val === 'year') {
      this.Patch({ zoomLevel: val });
    }
  }

  public OnOptionalFieldChange(
    key: 'endDateFieldName' | 'swimlaneField' | 'colorByField' | 'progressField',
    val: unknown
  ): void {
    const trimmed = typeof val === 'string' ? val.trim() : '';
    if (key === 'endDateFieldName' || key === 'swimlaneField') {
      // Preserve explicit empty string ('') for "(Milestone)" / "(All Items)" so the renderer
      // distinguishes an intentional blank choice from an unconfigured `undefined` field.
      this.Patch({ [key]: trimmed });
      return;
    }
    this.Patch({ [key]: trimmed.length > 0 ? trimmed : undefined });
  }

  public Patch(change: Partial<TimelineViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
    this.cdr.markForCheck();
  }

  private rebuildFieldOptions(): void {
    const allFields = this._entity?.Fields ?? [];
    const dateFields = allFields.filter((f) => f.TSType === EntityFieldTSType.Date);
    const defaultDates = dateFields.filter((f) => f.DefaultInView).sort((a, b) => a.Sequence - b.Sequence);
    const otherDates = dateFields.filter((f) => !f.DefaultInView).sort((a, b) => a.Sequence - b.Sequence);
    this.DateFields = [...defaultDates, ...otherDates];

    const nonAudit = allFields.filter(
      (f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_') && !isGuidOrRawForeignKey(f)
    );
    const categorical = nonAudit
      .filter((f) => f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean)
      .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));

    this.SwimlaneFieldOptions = [{ Value: '', Label: '(All Items)' }, ...categorical];
    this.ColorByFieldOptions = [{ Value: '', Label: '(Auto / Swimlane)' }, ...categorical];
    this.ProgressFieldOptions = [
      { Value: '', Label: '(None)' },
      ...nonAudit
        .filter((f) => f.TSType === EntityFieldTSType.Number)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }
}
