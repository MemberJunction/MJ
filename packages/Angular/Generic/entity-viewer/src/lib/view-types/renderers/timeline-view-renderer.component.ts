import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  OnInit,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, EntityFieldInfo, EntityFieldTSType, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  TimelineGroup,
  TimeSegmentGrouping,
  TimelineSortOrder,
  AfterEventClickArgs,
} from '@memberjunction/ng-timeline';
import {
  BuildEntityFieldEditEligibilityCache,
  BuildPkString,
  CanInlineEditField,
  DescribeFieldReadonlyReason,
  EntityFieldEditEligibilityCache,
  GridMutationProvider,
  IsEligibilityCacheValidFor,
  ResolveSmartViewDefaults,
  SaveInlineRecordPatch,
  TimelineGanttBar,
  TimelineGanttEngine,
  TimelineGanttProjection,
  TimelineViewConfigSpec,
  TimelineZoomLevel,
  ViewingFieldValue,
  ViewingRecord,
} from '@memberjunction/viewing-core';
import { TimelineOrientation } from '../../types';
import { IViewRenderer } from '../view-type.contracts';

/** Semantic token palette assigned to Gantt bars by ColorKey or SwimlaneKey. */
const GANTT_BAR_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-info)',
  'var(--mj-status-warning)',
  'var(--mj-brand-primary-hover)',
  'var(--mj-status-error)',
];

/** Milliseconds in one day for converting drag pixel delta to calendar days. */
const MS_PER_DAY = 86_400_000; // Time invariant: 24 * 60 * 60 * 1000 ms

interface TimelineDropdownOption {
  Value: string;
  Label: string;
}

/**
 * The persisted configuration shape for the Timeline view type (Chronological Feed + Gantt Swimlanes).
 */
export interface TimelineViewConfig extends TimelineViewConfigSpec {
  orientation?: TimelineOrientation;
  sortOrder?: TimelineSortOrder;
  segmentGrouping?: TimeSegmentGrouping;
}

/**
 * TimelineViewRendererComponent
 * -----------------------------
 * Renders entity records in either **Chronological Feed** mode (`<mj-timeline>`) or
 * **Zoomable Gantt Swimlanes** mode (powered by {@link TimelineGanttEngine}), featuring
 * Day/Wk/Month/Qtr/Year zoom pills, optional End Date / Swimlane / Progress pickers,
 * completion overlays, a vertical Today marker line, rich hover popover, and FLS-guarded
 * drag-to-reschedule & edge-resize persisting date patches via {@link SaveInlineCellEdit}.
 */
@Component({
  standalone: false,
  selector: 'mj-timeline-view-renderer',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="timeline-view-chrome">
      <!-- Mode Switcher: Feed | Gantt -->
      <div class="timeline-mode-switcher" role="group" aria-label="Timeline mode">
        <button
          mjButton
          type="button"
          Size="sm"
          [Variant]="LayoutMode === 'feed' ? 'primary' : 'outline'"
          data-testid="timeline-mode-feed"
          (click)="SetLayoutMode('feed')">
          <i class="fa-solid fa-timeline" aria-hidden="true"></i>
          <span>Feed</span>
        </button>
        <button
          mjButton
          type="button"
          Size="sm"
          [Variant]="LayoutMode === 'gantt' ? 'primary' : 'outline'"
          data-testid="timeline-mode-gantt"
          (click)="SetLayoutMode('gantt')">
          <i class="fa-solid fa-bars-staggered" aria-hidden="true"></i>
          <span>Gantt</span>
        </button>
      </div>

      <!-- Date Field Selector -->
      <div class="timeline-date-selector">
        <i class="fa-solid fa-calendar-days" aria-hidden="true"></i>
        @if (AvailableDateFields.length === 1) {
          <span class="date-field-label">{{ SelectedDateFieldDisplayName }}</span>
        } @else if (AvailableDateFields.length > 1) {
          <mj-dropdown
            class="date-field-dropdown"
            AriaLabel="Timeline start date field"
            data-testid="timeline-date-field-select"
            [Data]="DateFieldDropdownOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="SelectedTimelineDateField"
            (ValueChange)="OnTimelineDateFieldDropdownChange($event)">
          </mj-dropdown>
        }
      </div>

      @if (LayoutMode === 'feed') {
        <!-- Orientation Toggle -->
        <div class="timeline-orientation-toggle">
          <button
            class="toggle-btn"
            (click)="ToggleTimelineOrientation()"
            [title]="TimelineOrientationState === 'vertical' ? 'Switch to Horizontal' : 'Switch to Vertical'">
            <i [class]="TimelineOrientationState === 'vertical' ? 'fa-solid fa-ellipsis-vertical' : 'fa-solid fa-ellipsis'"></i>
          </button>
        </div>

        <!-- Sort Order Toggle -->
        <div class="timeline-sort-toggle">
          <button
            class="toggle-btn"
            (click)="ToggleTimelineSortOrder()"
            [title]="TimelineSortOrderState === 'desc' ? 'Showing Newest First (click for Oldest First)' : 'Showing Oldest First (click for Newest First)'">
            <i [class]="TimelineSortOrderState === 'desc' ? 'fa-solid fa-arrow-down-wide-short' : 'fa-solid fa-arrow-up-wide-short'"></i>
          </button>
        </div>
      } @else {
        <!-- Gantt Zoom Pills -->
        <div class="gantt-zoom-pills" role="group" aria-label="Gantt zoom level" data-testid="gantt-zoom-pills">
          @for (z of ZoomLevels; track z.Value) {
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="ZoomLevel === z.Value ? 'primary' : 'outline'"
              [attr.data-testid]="'gantt-zoom-' + z.Value"
              (click)="SetZoomLevel(z.Value)">
              {{ z.Label }}
            </button>
          }
        </div>

        <!-- Optional Gantt Field Pickers -->
        @if (EndDateDropdownOptions.length > 1) {
          <div class="gantt-picker-inline">
            <span class="gantt-picker-label">End</span>
            <mj-dropdown
              AriaLabel="Gantt end date field"
              data-testid="gantt-end-field-select"
              [Data]="EndDateDropdownOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="SelectedEndDateField"
              (ValueChange)="OnEndDateFieldChange($event)">
            </mj-dropdown>
          </div>
        }

        <div class="gantt-picker-inline">
          <span class="gantt-picker-label">Lane</span>
          <mj-dropdown
            AriaLabel="Gantt swimlane field"
            data-testid="gantt-swimlane-select"
            [Data]="SwimlaneDropdownOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="SelectedSwimlaneField"
            (ValueChange)="OnSwimlaneFieldChange($event)">
          </mj-dropdown>
        </div>

        @if (ProgressDropdownOptions.length > 1) {
          <div class="gantt-picker-inline">
            <span class="gantt-picker-label">Progress</span>
            <mj-dropdown
              AriaLabel="Gantt progress field"
              data-testid="gantt-progress-select"
              [Data]="ProgressDropdownOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="SelectedProgressField"
              (ValueChange)="OnProgressFieldChange($event)">
            </mj-dropdown>
          </div>
        }
      }
    </div>

    @if (GanttNotice) {
      <div class="gantt-notice-bar" role="status" data-testid="gantt-notice-bar">
        <span>{{ GanttNotice }}</span>
        <button type="button" class="gantt-notice-close" (click)="GanttNotice = null" aria-label="Dismiss">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>
    }

    @if (!HasDateFields) {
      <mj-empty-state
        class="timeline-view-empty-fill"
        Variant="warning"
        Icon="fa-solid fa-calendar-xmark"
        Title="This entity has no date fields to plot on a timeline." />
    } @else if (LayoutMode === 'feed') {
      <mj-timeline
        [groups]="TimelineGroups"
        [orientation]="TimelineOrientationState"
        [layout]="TimelineOrientationState === 'vertical' ? 'alternating' : 'single'"
        [sortOrder]="TimelineSortOrderState"
        [segmentGrouping]="TimelineSegmentGrouping"
        [segmentsCollapsible]="true"
        [segmentsDefaultExpanded]="true"
        [selectedEventId]="TimelineSelectedEventID"
        (afterEventClick)="OnTimelineEventClick($event)">
      </mj-timeline>
    } @else {
      <!-- Zoomable Gantt Swimlanes Canvas -->
      <div class="gantt-canvas" data-testid="timeline-gantt-canvas">
        @if (GanttProjection.RestrictedByFls) {
          <mj-empty-state
            class="timeline-view-empty-fill"
            Icon="fa-solid fa-lock"
            Title="Date field access restricted" />
        } @else if (GanttProjection.TotalBars === 0) {
          <mj-empty-state
            class="timeline-view-empty-fill"
            Icon="fa-solid fa-bars-staggered"
            Title="No dated records to display on Gantt." />
        } @else {
          <!-- Axis Header & Scrollable Swimlanes -->
          <div class="gantt-scroll-container">
            <div class="gantt-header-row" [style.min-width.px]="GanttRowMinWidthPx">
              <div class="gantt-lane-label-col gantt-lane-label-header">Swimlane</div>
              <div class="gantt-track-col gantt-ticks-track">
                @for (tick of GanttProjection.Ticks; track tick.Label + tick.LeftPct) {
                  <div
                    class="gantt-tick"
                    data-testid="gantt-axis-tick"
                    [style.left.%]="tick.LeftPct"
                    [style.width.%]="tick.WidthPct">
                    {{ tick.Label }}
                  </div>
                }
              </div>
            </div>

            <!-- Swimlanes Body -->
            <div class="gantt-lanes-body">
              @for (lane of GanttProjection.Swimlanes; track lane.Key) {
                <div class="gantt-lane-row" data-testid="gantt-swimlane" [style.min-width.px]="GanttRowMinWidthPx">
                <div class="gantt-lane-label-col">
                  <span class="gantt-lane-name">{{ lane.Label }}</span>
                  <span class="gantt-lane-count">{{ lane.Bars.length }}</span>
                </div>
                <div class="gantt-track-col gantt-lane-track">
                  @if (ShowTodayMarker && GanttProjection.TodayMarkerPct !== null) {
                    <div
                      class="gantt-today-line"
                      data-testid="gantt-today-marker"
                      [style.left.%]="GanttProjection.TodayMarkerPct"
                      title="Today">
                    </div>
                  }

                  @for (bar of lane.Bars; track bar.Title + bar.LeftPct + $index) {
                    <div
                      class="gantt-bar-row">
                      <div
                        class="gantt-bar"
                        [class.gantt-bar--milestone]="bar.IsMilestone"
                        [class.gantt-bar--draggable]="CanRescheduleGantt"
                        data-testid="gantt-bar"
                        [style.left.%]="bar.LeftPct"
                        [style.width.%]="bar.WidthPct"
                        [style.--gantt-bar-color]="GetGanttBarColor(bar)"
                        (click)="OnGanttBarClick(bar)"
                        (dblclick)="OnGanttBarDoubleClick(bar)"
                        (mouseenter)="HoveredBar = bar"
                        (mouseleave)="HoveredBar = null"
                        (pointerdown)="OnGanttBarPointerDown($event, bar, 'move')">
                        @if (CanRescheduleGantt) {
                          <span
                            class="gantt-resize-handle gantt-resize-handle--start"
                            title="Drag to change start date"
                            (pointerdown)="$event.stopPropagation(); OnGanttBarPointerDown($event, bar, 'resize_start')">
                          </span>
                        }
                        @if (bar.ProgressPct !== null) {
                          <span
                            class="gantt-bar-progress"
                            data-testid="gantt-bar-progress"
                            [style.width.%]="bar.ProgressPct">
                          </span>
                        }
                        <span class="gantt-bar-label">{{ bar.Title }}</span>
                        @if (bar.ProgressPct !== null) {
                          <span class="gantt-bar-pct">{{ bar.ProgressPct }}%</span>
                        }
                        @if (CanRescheduleGantt && SelectedEndDateField) {
                          <span
                            class="gantt-resize-handle gantt-resize-handle--end"
                            title="Drag to change end date"
                            (pointerdown)="$event.stopPropagation(); OnGanttBarPointerDown($event, bar, 'resize_end')">
                          </span>
                        }
                      </div>
                    </div>
                  }
                </div>
              </div>
            }
          </div>
          </div>

          <!-- Rich Hover Popover -->
          @if (HoveredBar) {
            <div class="gantt-hover-popover" data-testid="gantt-hover-popover">
              <div class="gantt-popover-title">{{ HoveredBar.Title }}</div>
              <div class="gantt-popover-meta">
                <span>{{ FormatShortDate(HoveredBar.StartDate) }} → {{ FormatShortDate(HoveredBar.EndDate) }}</span>
                <span>· {{ HoveredBar.SwimlaneKey }}</span>
                @if (HoveredBar.ProgressPct !== null) {
                  <span>· {{ HoveredBar.ProgressPct }}% complete</span>
                }
              </div>
            </div>
          }
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
      }

      .timeline-view-chrome {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
        padding: 8px 12px;
        flex: 0 0 auto;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
      }

      .timeline-mode-switcher,
      .gantt-zoom-pills {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }

      .gantt-picker-inline {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 145px;
      }

      .gantt-picker-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--mj-text-secondary);
      }

      .timeline-view-renderer mj-timeline,
      :host mj-timeline {
        flex: 1 1 auto;
        min-height: 0;
      }

      .timeline-date-selector {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 13px;
        color: var(--mj-text-secondary);
      }

      .timeline-date-selector i {
        color: var(--mj-text-disabled);
      }

      .date-field-label {
        color: var(--mj-text-secondary);
        font-weight: 500;
      }

      .timeline-orientation-toggle,
      .timeline-sort-toggle {
        display: flex;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        padding: 2px;
      }

      .toggle-btn {
        width: 30px;
        height: 28px;
        border: none;
        background: transparent;
        border-radius: 4px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--mj-text-muted);
        transition: all 0.15s ease;
      }

      .toggle-btn:hover {
        color: var(--mj-text-secondary);
      }

      .timeline-view-empty-fill {
        flex: 1 1 auto;
      }

      .gantt-notice-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 12px;
        background: var(--mj-status-warning-bg);
        border-bottom: 1px solid var(--mj-status-warning-border);
        color: var(--mj-status-warning-text);
        font-size: 12px;
      }
      .gantt-notice-close {
        border: none;
        background: transparent;
        color: inherit;
        cursor: pointer;
      }

      /* Gantt Swimlane Canvas */
      .gantt-canvas {
        position: relative;
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        background: var(--mj-bg-surface);
      }

      .gantt-header-row {
        display: flex;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        flex-shrink: 0;
        min-height: 34px;
      }

      .gantt-lane-label-col {
        position: sticky;
        left: 0;
        z-index: 5;
        width: 190px;
        flex: 0 0 190px;
        padding: 8px 12px;
        border-right: 1px solid var(--mj-border-default);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        box-sizing: border-box;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface-card);
      }

      .gantt-lane-row .gantt-lane-label-col {
        align-items: flex-start;
        padding-top: 10px;
      }

      .gantt-lane-label-header {
        color: var(--mj-text-secondary);
        text-transform: uppercase;
        font-size: 11px;
        letter-spacing: 0.4px;
      }

      .gantt-lane-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .gantt-lane-count {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }

      .gantt-scroll-container {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 0;
        overflow-x: auto;
        overflow-y: hidden;
      }

      .gantt-track-col {
        position: relative;
        flex: 1 1 auto;
        min-width: 0;
      }

      .gantt-ticks-track {
        height: 34px;
        overflow: hidden;
      }

      .gantt-tick {
        position: absolute;
        top: 0;
        bottom: 0;
        display: flex;
        align-items: center;
        padding-left: 6px;
        border-left: 1px solid var(--mj-border-subtle);
        font-size: 11px;
        font-weight: 500;
        color: var(--mj-text-secondary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        box-sizing: border-box;
      }

      .gantt-lanes-body {
        flex: 1 1 auto;
        overflow-y: auto;
      }

      .gantt-lane-row {
        display: flex;
        border-bottom: 1px solid var(--mj-border-subtle);
        min-height: 44px;
      }

      .gantt-lane-track {
        padding: 6px 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }

      .gantt-today-line {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 2px;
        background: var(--mj-status-error);
        box-shadow: 0 0 8px color-mix(in srgb, var(--mj-status-error) 55%, transparent);
        z-index: 4;
        pointer-events: none;
      }

      .gantt-bar-row {
        position: relative;
        height: 26px;
      }

      .gantt-bar {
        position: absolute;
        top: 0;
        height: 26px;
        border-radius: 6px;
        background: color-mix(in srgb, var(--gantt-bar-color, var(--mj-brand-primary)) 86%, var(--mj-bg-surface));
        color: var(--mj-brand-on-primary);
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 8px;
        box-sizing: border-box;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        overflow: hidden;
        user-select: none;
        z-index: 2;
      }

      .gantt-bar--draggable {
        cursor: grab;
      }

      .gantt-bar--milestone {
        border-radius: 999px;
        min-width: 120px;
        max-width: 240px;
      }

      .gantt-bar-progress {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        background: color-mix(in srgb, var(--mj-text-inverse) 22%, transparent);
        pointer-events: none;
      }

      .gantt-bar-label {
        position: relative;
        z-index: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1 1 auto;
      }

      .gantt-bar-pct {
        position: relative;
        z-index: 1;
        font-size: 10px;
        opacity: 0.9;
        font-variant-numeric: tabular-nums;
      }

      .gantt-resize-handle {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 6px;
        cursor: ew-resize;
        z-index: 3;
      }
      .gantt-resize-handle--start { left: 0; }
      .gantt-resize-handle--end { right: 0; }

      .gantt-hover-popover {
        position: absolute;
        right: 16px;
        bottom: 16px;
        z-index: 20;
        padding: 10px 14px;
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-default);
        box-shadow: 0 8px 22px rgba(0, 0, 0, 0.16);
        pointer-events: none;
      }

      .gantt-popover-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--mj-text-primary);
        margin-bottom: 3px;
      }

      .gantt-popover-meta {
        font-size: 12px;
        color: var(--mj-text-secondary);
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
    `,
  ],
})
export class TimelineViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<TimelineViewConfig>, OnInit
{
  private _entity: EntityInfo | null = null;
  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(value?.ID, this._entity?.ID);
    this._entity = value;
    if (changed) {
      this._eligibilityCache = null;
      this.detectDateFields();
      this.rebuildGanttOptionLists();
      this.rebuildGanttProjection();
      this.cdr.detectChanges();
    }
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  private _records: Record<string, unknown>[] = [];
  @Input()
  set records(value: Record<string, unknown>[]) {
    this._records = value ?? [];
    this.updateTimelineGroups();
    this.rebuildGanttProjection();
    this.cdr.detectChanges();
  }
  get records(): Record<string, unknown>[] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  private _config: TimelineViewConfig = {};
  @Input()
  set config(value: TimelineViewConfig) {
    this._config = value ?? {};
    if (this._initialized) {
      this.applyConfigToState();
      this.rebuildGanttProjection();
      this.cdr.detectChanges();
    }
  }
  get config(): TimelineViewConfig {
    return this._config;
  }

  // ---- IViewRenderer outputs ----
  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<TimelineViewConfig>();

  // ---- Feed & Gantt State ----
  public readonly ZoomLevels: ReadonlyArray<{ Value: TimelineZoomLevel; Label: string }> = [
    { Value: 'day', Label: 'Day' },
    { Value: 'week', Label: 'Wk' },
    { Value: 'month', Label: 'Month' },
    { Value: 'quarter', Label: 'Qtr' },
    { Value: 'year', Label: 'Year' },
  ];

  public LayoutMode: 'feed' | 'gantt' = 'feed';
  public ZoomLevel: TimelineZoomLevel = 'month';
  public SelectedEndDateField = '';
  public SelectedSwimlaneField = '';
  public SelectedProgressField = '';
  public ShowTodayMarker = true;
  public HoveredBar: TimelineGanttBar | null = null;
  public GanttNotice: string | null = null;

  public HasDateFields = false;
  public AvailableDateFields: EntityFieldInfo[] = [];
  public SelectedTimelineDateField: string | null = null;
  public TimelineGroups: TimelineGroup<Record<string, unknown>>[] = [];
  public TimelineSortOrderState: TimelineSortOrder = 'desc';
  public TimelineSegmentGrouping: TimeSegmentGrouping = 'month';
  public TimelineOrientationState: TimelineOrientation = 'vertical';

  public EndDateDropdownOptions: TimelineDropdownOption[] = [];
  public SwimlaneDropdownOptions: TimelineDropdownOption[] = [];
  public ProgressDropdownOptions: TimelineDropdownOption[] = [];

  public GanttProjection: TimelineGanttProjection = {
    WindowStart: new Date(),
    WindowEnd: new Date(),
    ZoomLevel: 'month',
    Ticks: [],
    Swimlanes: [],
    TodayMarkerPct: null,
    TotalBars: 0,
    RestrictedByFls: false,
  };

  private _initialized = false;
  private _eligibilityCache: EntityFieldEditEligibilityCache | null = null;
  private cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    this._initialized = true;
    this.applyConfigToState();
    this.detectDateFields();
    this.rebuildGanttOptionLists();
    this.rebuildGanttProjection();
    this.cdr.detectChanges();
  }

  public get SelectedDateFieldDisplayName(): string {
    if (!this.SelectedTimelineDateField) return '';
    const field = this.AvailableDateFields.find((f) => f.Name === this.SelectedTimelineDateField);
    return field?.DisplayNameOrName || this.SelectedTimelineDateField;
  }

  public get TimelineSelectedEventID(): string | null {
    if (!this.selectedRecordId) return null;
    if (this.selectedRecordId.includes('|')) {
      const parts = this.selectedRecordId.split('|');
      return parts.length > 1 ? parts[1] : this.selectedRecordId;
    }
    if (this.selectedRecordId.includes('=')) {
      const parts = this.selectedRecordId.split('=');
      return parts.length > 1 ? parts[1] : this.selectedRecordId;
    }
    return this.selectedRecordId;
  }

  public get DateFieldDropdownOptions(): TimelineDropdownOption[] {
    return this.AvailableDateFields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
  }

  public get CanRescheduleGantt(): boolean {
    if (this._config.allowDragReschedule === false) return false;
    const entity = this._entity;
    const user = this.ProviderToUse?.CurrentUser;
    const startField = this.SelectedTimelineDateField;
    if (!entity || !user || !startField) return false;
    const cache = this.ensureEligibilityCache(entity, user);
    return CanInlineEditField(cache, startField).editable;
  }

  public SetLayoutMode(mode: 'feed' | 'gantt'): void {
    if (this.LayoutMode === mode) return;
    this.LayoutMode = mode;
    if (mode === 'gantt') {
      this.applySmartGanttDefaults();
    }
    this.rebuildGanttProjection();
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public SetZoomLevel(zoom: TimelineZoomLevel): void {
    if (this.ZoomLevel === zoom) return;
    this.ZoomLevel = zoom;
    this.rebuildGanttProjection();
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public OnEndDateFieldChange(val: unknown): void {
    this.SelectedEndDateField = typeof val === 'string' ? val : '';
    this.rebuildGanttProjection();
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public OnSwimlaneFieldChange(val: unknown): void {
    this.SelectedSwimlaneField = typeof val === 'string' ? val : '';
    this.rebuildGanttProjection();
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public OnProgressFieldChange(val: unknown): void {
    this.SelectedProgressField = typeof val === 'string' ? val : '';
    this.rebuildGanttProjection();
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public ToggleTimelineOrientation(): void {
    this.TimelineOrientationState = this.TimelineOrientationState === 'vertical' ? 'horizontal' : 'vertical';
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public ToggleTimelineSortOrder(): void {
    this.TimelineSortOrderState = this.TimelineSortOrderState === 'desc' ? 'asc' : 'desc';
    this.emitConfigChange();
    this.cdr.detectChanges();
  }

  public OnTimelineDateFieldDropdownChange(val: unknown): void {
    if (typeof val === 'string' && val) {
      this.SetTimelineDateField(val);
    }
  }

  public SetTimelineDateField(fieldName: string): void {
    if (this.AvailableDateFields.some((f) => f.Name === fieldName)) {
      this.SelectedTimelineDateField = fieldName;
      this.updateTimelineGroups();
      this.rebuildGanttOptionLists();
      this.rebuildGanttProjection();
      this.emitConfigChange();
      this.cdr.detectChanges();
    }
  }

  public OnTimelineEventClick(event: AfterEventClickArgs): void {
    const record = event.event.entity as Record<string, unknown> | undefined;
    if (record) {
      this.recordSelected.emit(record);
    }
  }

  public OnGanttBarClick(bar: TimelineGanttBar): void {
    this.recordSelected.emit(bar.Record);
  }

  public OnGanttBarDoubleClick(bar: TimelineGanttBar): void {
    this.recordOpened.emit(bar.Record);
  }

  public GetGanttBarColor(bar: TimelineGanttBar): string {
    const key = bar.ColorKey || bar.SwimlaneKey || bar.Title;
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = key.charCodeAt(i) + ((hash << 5) - hash);
    }
    return GANTT_BAR_PALETTE[Math.abs(hash) % GANTT_BAR_PALETTE.length];
  }

  public FormatShortDate(date: Date): string {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  public OnGanttBarPointerDown(
    event: PointerEvent,
    bar: TimelineGanttBar,
    mode: 'move' | 'resize_start' | 'resize_end'
  ): void {
    if (!this.CanRescheduleGantt) return;
    const barEl = event.currentTarget as HTMLElement | null;
    const trackEl = barEl?.closest('.gantt-lane-track') as HTMLElement | null;
    if (!trackEl) return;
    const startX = event.clientX;
    const trackWidth = Math.max(1, trackEl.getBoundingClientRect().width);
    const totalDays = Math.max(
      1,
      (this.GanttProjection.WindowEnd.getTime() - this.GanttProjection.WindowStart.getTime()) / MS_PER_DAY
    );

    const onUp = (upEvent: PointerEvent): void => {
      window.removeEventListener('pointerup', onUp);
      const dx = upEvent.clientX - startX;
      const deltaDays = Math.round((dx / trackWidth) * totalDays);
      if (deltaDays !== 0) {
        void this.RescheduleGanttBar(bar, deltaDays, mode);
      }
    };
    window.addEventListener('pointerup', onUp);
  }

  /**
   * Minimum row width in pixels ensuring every Gantt axis tick has readable spacing (~78px/tick)
   * and scrolls smoothly when spanning many months/quarters.
   */
  public get GanttRowMinWidthPx(): number {
    const tickCount = this.GanttProjection?.Ticks.length ?? 0;
    const minPxPerTick = 78; // UX readability: fits "Jan 2026" without clipping
    const laneLabelWidthPx = 190; // matches .gantt-lane-label-col flex basis
    return Math.max(820, laneLabelWidthPx + tickCount * minPxPerTick);
  }

  /**
   * Computes timestamp-preserving Gantt bar drag/resize patches via {@link TimelineGanttEngine.ComputeDragDatePatch}
   * (preserving nullable milestone ends and per-field SQL date types), preflights update eligibility for every
   * field in the patch, persists via a single atomic {@link SaveInlineRecordPatch} against the unmutated original
   * record snapshot, and rolls back only the affected record on failure.
   */
  public async RescheduleGanttBar(
    bar: TimelineGanttBar,
    deltaDays: number,
    mode: 'move' | 'resize_start' | 'resize_end'
  ): Promise<boolean> {
    if (!this.CanRescheduleGantt || !this._entity || !this.SelectedTimelineDateField) {
      return false;
    }
    const entity = this._entity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!user) {
      return false;
    }

    const startField = this.SelectedTimelineDateField;
    const endField = this.SelectedEndDateField || undefined;
    const patch = TimelineGanttEngine.ComputeDragDatePatch({
      Bar: bar,
      DeltaDays: deltaDays,
      Mode: mode,
      StartDateField: startField,
      EndDateField: endField,
      StartFieldSqlType: this.resolveFieldSqlType(startField),
      EndFieldSqlType: this.resolveFieldSqlType(endField),
    });
    const patchedFields = Object.keys(patch);
    if (patchedFields.length === 0) return false;

    // Preflight FLS & update eligibility for EVERY field in the patch before mutating local UI state.
    const cache = this.ensureEligibilityCache(entity, user);
    for (const fieldName of patchedFields) {
      const check = CanInlineEditField(cache, fieldName);
      if (!check.editable) {
        this.GanttNotice = DescribeFieldReadonlyReason(fieldName, check.reason ?? 'unknown-field');
        this.cdr.detectChanges();
        return false;
      }
    }

    // Capture the UNMUTATED original record snapshot BEFORE applying any optimistic UI update.
    const originalRecord: ViewingRecord = { ...bar.Record };
    const previousValues: Record<string, ViewingFieldValue> = {};
    for (const fieldName of patchedFields) {
      previousValues[fieldName] = originalRecord[fieldName];
    }

    const targetPk = BuildPkString(originalRecord, entity).trim().toLowerCase();
    this.patchAffectedGanttRecord(entity, bar.Record, targetPk, patch);
    this.rebuildGanttProjection();
    this.cdr.detectChanges();

    const res = await SaveInlineRecordPatch({
      EntityInfo: entity,
      Record: originalRecord,
      Patch: patch,
      Provider: (this.ProviderToUse as GridMutationProvider) ?? null,
      ContextUser: user,
      EligibilityCache: cache,
    });

    if (!res.Success) {
      // Roll back ONLY the affected record so concurrent edits to other Gantt bars remain intact.
      this.patchAffectedGanttRecord(entity, bar.Record, targetPk, previousValues);
      this.GanttNotice = res.ErrorMessage ?? 'Could not save rescheduled date.';
      this.rebuildGanttProjection();
      this.cdr.detectChanges();
      return false;
    }

    const reconciled: Record<string, ViewingFieldValue> = res.UpdatedRecord ? res.UpdatedRecord : patch;
    this.patchAffectedGanttRecord(entity, bar.Record, targetPk, reconciled);
    this.GanttNotice = null;
    this.rebuildGanttProjection();
    this.cdr.detectChanges();
    return true;
  }

  private ensureEligibilityCache(entity: EntityInfo, user: UserInfo): EntityFieldEditEligibilityCache {
    if (!IsEligibilityCacheValidFor(this._eligibilityCache, entity, user)) {
      this._eligibilityCache = BuildEntityFieldEditEligibilityCache(entity, user);
    }
    return this._eligibilityCache;
  }

  private resolveFieldSqlType(fieldName: string | null | undefined): string | undefined {
    if (!fieldName || !this._entity) return undefined;
    return this._entity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase())?.Type;
  }

  private patchAffectedGanttRecord(
    entity: EntityInfo,
    sourceRef: ViewingRecord,
    targetPk: string,
    fieldValues: Readonly<Record<string, ViewingFieldValue>>
  ): void {
    this._records = this._records.map((rec) => {
      const isMatch =
        rec === sourceRef ||
        (targetPk.length > 0 && BuildPkString(rec as ViewingRecord, entity).trim().toLowerCase() === targetPk);
      if (!isMatch) {
        return rec;
      }
      return { ...rec, ...fieldValues };
    });
  }

  private applyConfigToState(): void {
    const c = this._config;
    this.LayoutMode = c.layoutMode ?? 'feed';
    this.ZoomLevel = c.zoomLevel ?? 'month';
    this.SelectedEndDateField = c.endDateFieldName ?? '';
    this.SelectedSwimlaneField = c.swimlaneField ?? '';
    this.SelectedProgressField = c.progressField ?? '';
    this.ShowTodayMarker = c.showTodayMarker ?? true;
    this.TimelineOrientationState = c.orientation ?? 'vertical';
    this.TimelineSortOrderState = c.sortOrder ?? 'desc';
    this.TimelineSegmentGrouping = c.segmentGrouping ?? 'month';
  }

  private emitConfigChange(): void {
    this._config = {
      ...this._config,
      layoutMode: this.LayoutMode,
      zoomLevel: this.ZoomLevel,
      dateFieldName: this.SelectedTimelineDateField ?? undefined,
      endDateFieldName: this.SelectedEndDateField || undefined,
      swimlaneField: this.SelectedSwimlaneField || undefined,
      progressField: this.SelectedProgressField || undefined,
      showTodayMarker: this.ShowTodayMarker,
      orientation: this.TimelineOrientationState,
      sortOrder: this.TimelineSortOrderState,
      segmentGrouping: this.TimelineSegmentGrouping,
    };
    this.configChanged.emit(this._config);
  }

  private rebuildGanttOptionLists(): void {
    const startField = this.SelectedTimelineDateField;
    this.EndDateDropdownOptions = [
      { Value: '', Label: '(Milestone)' },
      ...this.AvailableDateFields
        .filter((f) => f.Name !== startField)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];

    const nonAudit = (this._entity?.Fields ?? []).filter(
      (f) =>
        !f.IsPrimaryKey &&
        !f.Name.toLowerCase().startsWith('__mj_') &&
        (f.Type ?? '').trim().toLowerCase() !== 'uniqueidentifier' &&
        (f.Type ?? '').trim().toLowerCase() !== 'uuid' &&
        !(f.RelatedEntityID && !f.IsVirtual)
    );
    this.SwimlaneDropdownOptions = [
      { Value: '', Label: '(All Items)' },
      ...nonAudit
        .filter((f) => f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
    this.ProgressDropdownOptions = [
      { Value: '', Label: '(None)' },
      ...nonAudit
        .filter((f) => f.TSType === EntityFieldTSType.Number)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];

    if (this.LayoutMode === 'gantt') {
      this.applySmartGanttDefaults();
    }
  }

  private applySmartGanttDefaults(): void {
    if (!this._entity) return;
    if (this._config.endDateFieldName === undefined && !this.SelectedEndDateField) {
      const candidates = this.AvailableDateFields.filter((f) => f.Name !== this.SelectedTimelineDateField);
      const endKeywords = ['due', 'end', 'finish', 'complete', 'close', 'delivery', 'expire', 'target'];
      const preferredEnd =
        candidates.find((f) => endKeywords.some((kw) => f.Name.toLowerCase().includes(kw))) ??
        candidates.find((f) => f.DefaultInView) ??
        candidates[0];
      if (preferredEnd) {
        this.SelectedEndDateField = preferredEnd.Name;
      }
    }

    if (this._config.swimlaneField === undefined && !this.SelectedSwimlaneField) {
      const smart = ResolveSmartViewDefaults(this._entity, this.ProviderToUse?.CurrentUser);
      const candidateNames = [smart.KanbanGroupByField, smart.ChartCategoryField].filter(
        (n): n is string => Boolean(n)
      );
      const validSet = new Set(this.SwimlaneDropdownOptions.map((o) => o.Value.toLowerCase()).filter(Boolean));
      const matched = candidateNames.find((n) => validSet.has(n.toLowerCase()));
      if (matched) {
        const canonical = this.SwimlaneDropdownOptions.find((o) => o.Value.toLowerCase() === matched.toLowerCase());
        if (canonical) {
          this.SelectedSwimlaneField = canonical.Value;
        }
      } else if (this.SwimlaneDropdownOptions.length > 1) {
        this.SelectedSwimlaneField = this.SwimlaneDropdownOptions[1].Value;
      }
    }
  }

  private rebuildGanttProjection(): void {
    if (!this._entity || !this.SelectedTimelineDateField) {
      this.GanttProjection = {
        WindowStart: new Date(),
        WindowEnd: new Date(),
        ZoomLevel: this.ZoomLevel,
        Ticks: [],
        Swimlanes: [],
        TodayMarkerPct: null,
        TotalBars: 0,
        RestrictedByFls: false,
      };
      return;
    }

    this.GanttProjection = TimelineGanttEngine.Build(
      (this._records ?? []) as ViewingRecord[],
      {
        StartDateField: this.SelectedTimelineDateField,
        EndDateField: this.SelectedEndDateField || undefined,
        TitleField: this.findTitleField(),
        SwimlaneField: this.SelectedSwimlaneField || undefined,
        ColorByField: this._config.colorByField || this.SelectedSwimlaneField || undefined,
        ProgressField: this.SelectedProgressField || undefined,
        ZoomLevel: this.ZoomLevel,
      },
      this._entity,
      this.ProviderToUse?.CurrentUser ?? null
    );
  }

  private detectDateFields(): void {
    if (!this._entity) {
      this.HasDateFields = false;
      this.AvailableDateFields = [];
      this.TimelineGroups = [];
      return;
    }

    const dateFields = this._entity.Fields.filter((f) => f.TSType === EntityFieldTSType.Date);
    if (dateFields.length === 0) {
      this.HasDateFields = false;
      this.AvailableDateFields = [];
      this.TimelineGroups = [];
      return;
    }

    this.AvailableDateFields = this.sortDateFieldsByPriority(dateFields);
    this.HasDateFields = true;
    this.SelectedTimelineDateField = this.getEffectiveTimelineDateField();
    this.updateTimelineGroups();
  }

  private sortDateFieldsByPriority(dateFields: EntityFieldInfo[]): EntityFieldInfo[] {
    const defaultInView = dateFields.filter((f) => f.DefaultInView).sort((a, b) => a.Sequence - b.Sequence);
    const others = dateFields.filter((f) => !f.DefaultInView).sort((a, b) => a.Sequence - b.Sequence);
    return [...defaultInView, ...others];
  }

  private getEffectiveTimelineDateField(): string {
    if (this._config.dateFieldName) {
      const configField = this.AvailableDateFields.find((f) => f.Name === this._config.dateFieldName);
      if (configField) return configField.Name;
    }
    return this.AvailableDateFields[0].Name;
  }

  private updateTimelineGroups(): void {
    if (!this._entity || !this.SelectedTimelineDateField || this._records.length === 0) {
      this.TimelineGroups = [];
      return;
    }

    const titleField = this.findTitleField();
    const group = new TimelineGroup<Record<string, unknown>>();
    group.DataSourceType = 'array';
    group.EntityObjects = this._records;
    group.TitleFieldName = titleField;
    group.DateFieldName = this.SelectedTimelineDateField;
    group.IdFieldName = 'ID';
    group.GroupLabel = this._entity.Name;
    group.EntityInfo = this._entity;

    const descField = this.findDescriptionField();
    if (descField) group.DescriptionFieldName = descField;

    const subtitleField = this.findSubtitleField(titleField);
    if (subtitleField) group.SubtitleFieldName = subtitleField;

    const imageField = this.findImageField();
    group.CardConfig = {
      collapsible: true,
      defaultExpanded: false,
      showDate: true,
      dateFormat: this.isDateOnlyField(this.SelectedTimelineDateField) ? 'MMM d, yyyy' : 'MMM d, yyyy h:mm a',
      ...(imageField ? { imageField, imagePosition: 'left' as const, imageSize: 'small' as const } : {}),
    };

    this.TimelineGroups = [group];
  }

  private isDateOnlyField(fieldName: string): boolean {
    const field = this._entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    return IsDateOnlySQLType(field?.Type);
  }

  private findTitleField(): string {
    if (!this._entity) return 'ID';
    if (this._entity.NameField) return this._entity.NameField.Name;

    const stringFields = this._entity.Fields.filter(
      (f) => f.TSType === EntityFieldTSType.String && f.DefaultInView && !f.Name.startsWith('__mj_'),
    ).sort((a, b) => a.Sequence - b.Sequence);

    const namePatterns = ['name', 'title', 'subject', 'label'];
    for (const pattern of namePatterns) {
      const match = stringFields.find((f) => f.Name.toLowerCase().includes(pattern));
      if (match) return match.Name;
    }

    return stringFields.length > 0 ? stringFields[0].Name : 'ID';
  }

  private findDescriptionField(): string | null {
    if (!this._entity) return null;
    const descPatterns = ['description', 'notes', 'summary', 'content', 'body', 'details'];
    const textFields = this._entity.Fields.filter(
      (f) => f.TSType === EntityFieldTSType.String && !f.Name.startsWith('__mj_'),
    );
    for (const pattern of descPatterns) {
      const match = textFields.find((f) => f.Name.toLowerCase().includes(pattern));
      if (match) return match.Name;
    }
    return null;
  }

  private findSubtitleField(excludeField: string): string | null {
    if (!this._entity) return null;
    const patterns = ['status', 'type', 'category', 'state', 'priority'];
    const fields = this._entity.Fields.filter(
      (f) =>
        f.TSType === EntityFieldTSType.String &&
        f.DefaultInView &&
        f.Name !== excludeField &&
        !f.Name.startsWith('__mj_'),
    ).sort((a, b) => a.Sequence - b.Sequence);

    for (const pattern of patterns) {
      const match = fields.find((f) => f.Name.toLowerCase().includes(pattern));
      if (match) return match.Name;
    }

    const firstOther = fields.find((f) => f.Name !== excludeField);
    return firstOther?.Name || null;
  }

  private findImageField(): string | null {
    if (!this._entity) return null;
    const match = this._entity.Fields.find(
      (f) => f.ExtendedType === 'Image' && f.TSType === EntityFieldTSType.String,
    );
    return match?.Name ?? null;
  }
}

/** Tree-shaking guard. */
export function LoadTimelineViewRenderer(): void {
  void TimelineViewRendererComponent;
}
