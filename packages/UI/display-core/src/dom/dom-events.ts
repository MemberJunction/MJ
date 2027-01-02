/**
 * Canonical L1 DOM controller event arguments extending `MJEventArgs` and
 * `MJCancellableEventArgs` from `@memberjunction/ui-primitives-core/core` (via `../events/index.js`).
 *
 * Every interactive operation exposes a synchronous `Before*` cancelable event
 * (listeners set `args.Cancel = true` and optional `args.CancelReason` to veto default behavior)
 * paired with an `After*` notification emitted only when the operation is not canceled.
 */

import { MJEventArgs, MJCancellableEventArgs } from '../events/index.js';
import type { DisplayFieldValue, DisplayRecord, SortDirection } from '../types/dataset-schema.js';
import type {
  CalendarMode,
  GanttZoomLevel,
  GraphLayoutMode,
  MapBoundingBoxFilter,
} from '../types/display-config.js';
import type { GanttDependencyType } from '../engines/gantt-cpm.engine.js';

/** Supported export formats across L1 DOM display controllers. */
export type DisplayExportFormat = 'csv' | 'json' | 'tsv' | 'svg' | 'xlsx' | 'png';

/** Synchronous event listener signature for display controller events. */
export type DisplayEventHandler<TArgs extends MJEventArgs = MJEventArgs> = (args: TArgs) => void;

// ─────────────────────────────────────────────────────────────────────────────
// Common lifecycle & interaction events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeSelectionChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousKeys: readonly string[];
  public readonly NextKeys: readonly string[];
  constructor(source: unknown, previousKeys: readonly string[], nextKeys: readonly string[]) {
    super(source);
    this.PreviousKeys = previousKeys;
    this.NextKeys = nextKeys;
  }
}

export class AfterSelectionChangeEventArgs extends MJEventArgs {
  public readonly SelectedKeys: readonly string[];
  constructor(source: unknown, selectedKeys: readonly string[]) {
    super(source);
    this.SelectedKeys = selectedKeys;
  }
}

export class BeforeFilterChangeEventArgs extends MJCancellableEventArgs {
  public readonly FilterActive: boolean;
  constructor(source: unknown, filterActive: boolean) {
    super(source);
    this.FilterActive = filterActive;
  }
}

export class AfterFilterChangeEventArgs extends MJEventArgs {
  public readonly FilterActive: boolean;
  public readonly VisibleCount: number;
  constructor(source: unknown, filterActive: boolean, visibleCount: number) {
    super(source);
    this.FilterActive = filterActive;
    this.VisibleCount = visibleCount;
  }
}

export class BeforeRefreshEventArgs extends MJCancellableEventArgs {
  constructor(source: unknown) {
    super(source);
  }
}

export class AfterRefreshEventArgs extends MJEventArgs {
  public readonly RecordCount: number;
  constructor(source: unknown, recordCount: number) {
    super(source);
    this.RecordCount = recordCount;
  }
}

export class BeforeExportEventArgs extends MJCancellableEventArgs {
  public readonly Format: DisplayExportFormat;
  constructor(source: unknown, format: DisplayExportFormat) {
    super(source);
    this.Format = format;
  }
}

export class AfterExportEventArgs extends MJEventArgs {
  public readonly Format: DisplayExportFormat;
  public readonly OutputLength: number;
  constructor(source: unknown, format: DisplayExportFormat, outputLength: number) {
    super(source);
    this.Format = format;
    this.OutputLength = outputLength;
  }
}

export class BeforeStateApplyEventArgs<TState = Record<string, unknown>> extends MJCancellableEventArgs {
  public readonly State: Partial<TState>;
  constructor(source: unknown, state: Partial<TState>) {
    super(source);
    this.State = state;
  }
}

export class AfterStateApplyEventArgs<TState = Record<string, unknown>> extends MJEventArgs {
  public readonly State: TState;
  constructor(source: unknown, state: TState) {
    super(source);
    this.State = state;
  }
}

export class BeforeViewportChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousZoom: number;
  public readonly NextZoom: number;
  constructor(source: unknown, previousZoom: number, nextZoom: number) {
    super(source);
    this.PreviousZoom = previousZoom;
    this.NextZoom = nextZoom;
  }
}

export class AfterViewportChangeEventArgs extends MJEventArgs {
  public readonly Zoom: number;
  constructor(source: unknown, zoom: number) {
    super(source);
    this.Zoom = zoom;
  }
}

export class BeforeItemActivateEventArgs extends MJCancellableEventArgs {
  public readonly ItemKey: string;
  public readonly Record: DisplayRecord | null;
  constructor(source: unknown, itemKey: string, record: DisplayRecord | null) {
    super(source);
    this.ItemKey = itemKey;
    this.Record = record;
  }
}

export class AfterItemActivateEventArgs extends MJEventArgs {
  public readonly ItemKey: string;
  public readonly Record: DisplayRecord | null;
  constructor(source: unknown, itemKey: string, record: DisplayRecord | null) {
    super(source);
    this.ItemKey = itemKey;
    this.Record = record;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Grid events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeRowExpandEventArgs extends MJCancellableEventArgs {
  public readonly RowKey: string;
  public readonly Expanding: boolean;
  public readonly Record: DisplayRecord | null;
  constructor(source: unknown, rowKey: string, expanding: boolean, record: DisplayRecord | null) {
    super(source);
    this.RowKey = rowKey;
    this.Expanding = expanding;
    this.Record = record;
  }
}

export class AfterRowExpandEventArgs extends MJEventArgs {
  public readonly RowKey: string;
  public readonly Expanded: boolean;
  public readonly ExpandedKeys: readonly string[];
  constructor(source: unknown, rowKey: string, expanded: boolean, expandedKeys: readonly string[]) {
    super(source);
    this.RowKey = rowKey;
    this.Expanded = expanded;
    this.ExpandedKeys = expandedKeys;
  }
}

export class BeforeRowSelectEventArgs extends MJCancellableEventArgs {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord | null;
  constructor(source: unknown, rowKey: string, record: DisplayRecord | null) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
  }
}

export class AfterRowSelectEventArgs extends MJEventArgs {
  public readonly RowKey: string;
  public readonly SelectedKeys: readonly string[];
  constructor(source: unknown, rowKey: string, selectedKeys: readonly string[]) {
    super(source);
    this.RowKey = rowKey;
    this.SelectedKeys = selectedKeys;
  }
}

export class BeforeCellEditEventArgs extends MJCancellableEventArgs {
  public readonly RowKey: string;
  public readonly Field: string;
  public readonly PreviousValue: DisplayFieldValue;
  public NextValue: DisplayFieldValue;
  constructor(
    source: unknown,
    rowKey: string,
    field: string,
    previousValue: DisplayFieldValue,
    nextValue: DisplayFieldValue,
  ) {
    super(source);
    this.RowKey = rowKey;
    this.Field = field;
    this.PreviousValue = previousValue;
    this.NextValue = nextValue;
  }
}

export class AfterCellEditEventArgs extends MJEventArgs {
  public readonly RowKey: string;
  public readonly Field: string;
  public readonly PreviousValue: DisplayFieldValue;
  public readonly NextValue: DisplayFieldValue;
  constructor(
    source: unknown,
    rowKey: string,
    field: string,
    previousValue: DisplayFieldValue,
    nextValue: DisplayFieldValue,
  ) {
    super(source);
    this.RowKey = rowKey;
    this.Field = field;
    this.PreviousValue = previousValue;
    this.NextValue = nextValue;
  }
}

export class BeforeSortChangeEventArgs extends MJCancellableEventArgs {
  public readonly Field: string;
  public readonly Direction: SortDirection;
  constructor(source: unknown, field: string, direction: SortDirection) {
    super(source);
    this.Field = field;
    this.Direction = direction;
  }
}

export class AfterSortChangeEventArgs extends MJEventArgs {
  public readonly Field: string;
  public readonly Direction: SortDirection;
  constructor(source: unknown, field: string, direction: SortDirection) {
    super(source);
    this.Field = field;
    this.Direction = direction;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cards events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeCardSelectEventArgs extends MJCancellableEventArgs {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord | null;
  constructor(source: unknown, cardKey: string, record: DisplayRecord | null) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
  }
}

export class AfterCardSelectEventArgs extends MJEventArgs {
  public readonly CardKey: string;
  public readonly SelectedKeys: readonly string[];
  constructor(source: unknown, cardKey: string, selectedKeys: readonly string[]) {
    super(source);
    this.CardKey = cardKey;
    this.SelectedKeys = selectedKeys;
  }
}

export class BeforeCardActionEventArgs extends MJCancellableEventArgs {
  public readonly CardKey: string;
  public readonly ActionId: string;
  constructor(source: unknown, cardKey: string, actionId: string) {
    super(source);
    this.CardKey = cardKey;
    this.ActionId = actionId;
  }
}

export class AfterCardActionEventArgs extends MJEventArgs {
  public readonly CardKey: string;
  public readonly ActionId: string;
  constructor(source: unknown, cardKey: string, actionId: string) {
    super(source);
    this.CardKey = cardKey;
    this.ActionId = actionId;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Kanban events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeCardMoveEventArgs extends MJCancellableEventArgs {
  public readonly CardId: string;
  public readonly FromColumnKey: string;
  public readonly ToColumnKey: string;
  public readonly FromSwimlaneKey?: string;
  public readonly ToSwimlaneKey?: string;
  constructor(
    source: unknown,
    cardId: string,
    fromColumnKey: string,
    toColumnKey: string,
    fromSwimlaneKey?: string,
    toSwimlaneKey?: string,
  ) {
    super(source);
    this.CardId = cardId;
    this.FromColumnKey = fromColumnKey;
    this.ToColumnKey = toColumnKey;
    this.FromSwimlaneKey = fromSwimlaneKey;
    this.ToSwimlaneKey = toSwimlaneKey;
  }
}

export class AfterCardMoveEventArgs extends MJEventArgs {
  public readonly CardId: string;
  public readonly FromColumnKey: string;
  public readonly ToColumnKey: string;
  public readonly FromSwimlaneKey?: string;
  public readonly ToSwimlaneKey?: string;
  public readonly FieldPatches: Readonly<Record<string, DisplayFieldValue>>;
  constructor(
    source: unknown,
    cardId: string,
    fromColumnKey: string,
    toColumnKey: string,
    fieldPatches: Readonly<Record<string, DisplayFieldValue>>,
    fromSwimlaneKey?: string,
    toSwimlaneKey?: string,
  ) {
    super(source);
    this.CardId = cardId;
    this.FromColumnKey = fromColumnKey;
    this.ToColumnKey = toColumnKey;
    this.FieldPatches = fieldPatches;
    this.FromSwimlaneKey = fromSwimlaneKey;
    this.ToSwimlaneKey = toSwimlaneKey;
  }
}

export class BeforeColumnToggleEventArgs extends MJCancellableEventArgs {
  public readonly ColumnKey: string;
  public readonly Collapsing: boolean;
  constructor(source: unknown, columnKey: string, collapsing: boolean) {
    super(source);
    this.ColumnKey = columnKey;
    this.Collapsing = collapsing;
  }
}

export class AfterColumnToggleEventArgs extends MJEventArgs {
  public readonly ColumnKey: string;
  public readonly Collapsed: boolean;
  constructor(source: unknown, columnKey: string, collapsed: boolean) {
    super(source);
    this.ColumnKey = columnKey;
    this.Collapsed = collapsed;
  }
}

export class BeforeQuickAddEventArgs extends MJCancellableEventArgs {
  public readonly ColumnKey: string;
  public readonly SwimlaneKey?: string;
  public readonly Title: string;
  public readonly Payload: Record<string, DisplayFieldValue>;
  constructor(
    source: unknown,
    columnKey: string,
    title: string,
    payload: Record<string, DisplayFieldValue>,
    swimlaneKey?: string,
  ) {
    super(source);
    this.ColumnKey = columnKey;
    this.Title = title;
    this.Payload = payload;
    this.SwimlaneKey = swimlaneKey;
  }
}

export class AfterQuickAddEventArgs extends MJEventArgs {
  public readonly CardId: string;
  public readonly ColumnKey: string;
  public readonly SwimlaneKey?: string;
  public readonly Record: DisplayRecord;
  constructor(
    source: unknown,
    cardId: string,
    columnKey: string,
    record: DisplayRecord,
    swimlaneKey?: string,
  ) {
    super(source);
    this.CardId = cardId;
    this.ColumnKey = columnKey;
    this.Record = record;
    this.SwimlaneKey = swimlaneKey;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Chart events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeSeriesToggleEventArgs extends MJCancellableEventArgs {
  public readonly SeriesName: string;
  public readonly NextHidden: boolean;
  constructor(source: unknown, seriesName: string, nextHidden: boolean) {
    super(source);
    this.SeriesName = seriesName;
    this.NextHidden = nextHidden;
  }
}

export class AfterSeriesToggleEventArgs extends MJEventArgs {
  public readonly SeriesName: string;
  public readonly Hidden: boolean;
  public readonly HiddenSeries: readonly string[];
  constructor(source: unknown, seriesName: string, hidden: boolean, hiddenSeries: readonly string[]) {
    super(source);
    this.SeriesName = seriesName;
    this.Hidden = hidden;
    this.HiddenSeries = hiddenSeries;
  }
}

export class BeforeChartPointSelectEventArgs extends MJCancellableEventArgs {
  public readonly Category: string;
  public readonly SeriesName: string;
  public readonly Value: number | null;
  /** Observation index, independent of the display label. */
  public readonly CategoryIndex?: number;
  constructor(source: unknown, category: string, seriesName: string, value: number | null, categoryIndex?: number) {
    super(source);
    this.Category = category;
    this.SeriesName = seriesName;
    this.Value = value;
    this.CategoryIndex = categoryIndex;
  }
}

export class AfterChartPointSelectEventArgs extends MJEventArgs {
  public readonly Category: string;
  public readonly SeriesName: string;
  public readonly Value: number | null;
  /** Observation index, independent of the display label. */
  public readonly CategoryIndex?: number;
  constructor(source: unknown, category: string, seriesName: string, value: number | null, categoryIndex?: number) {
    super(source);
    this.Category = category;
    this.SeriesName = seriesName;
    this.Value = value;
    this.CategoryIndex = categoryIndex;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pivot events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforePivotRowToggleEventArgs extends MJCancellableEventArgs {
  public readonly RowKey: string;
  public readonly Collapsing: boolean;
  constructor(source: unknown, rowKey: string, collapsing: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Collapsing = collapsing;
  }
}

export class AfterPivotRowToggleEventArgs extends MJEventArgs {
  public readonly RowKey: string;
  public readonly Collapsed: boolean;
  constructor(source: unknown, rowKey: string, collapsed: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Collapsed = collapsed;
  }
}

export class BeforePivotCellSelectEventArgs extends MJCancellableEventArgs {
  public readonly RowKey: string;
  public readonly ColumnKey: string;
  public readonly MetricIndex: number;
  public readonly Value: number | null;
  constructor(source: unknown, rowKey: string, columnKey: string, metricIndex: number, value: number | null) {
    super(source);
    this.RowKey = rowKey;
    this.ColumnKey = columnKey;
    this.MetricIndex = metricIndex;
    this.Value = value;
  }
}

export class AfterPivotCellSelectEventArgs extends MJEventArgs {
  public readonly RowKey: string;
  public readonly ColumnKey: string;
  public readonly MetricIndex: number;
  public readonly Value: number | null;
  constructor(source: unknown, rowKey: string, columnKey: string, metricIndex: number, value: number | null) {
    super(source);
    this.RowKey = rowKey;
    this.ColumnKey = columnKey;
    this.MetricIndex = metricIndex;
    this.Value = value;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Timeline events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeTimelineRescheduleEventArgs extends MJCancellableEventArgs {
  public readonly ItemKey: string;
  public readonly PreviousDate: Date;
  public readonly NextDate: Date;
  constructor(source: unknown, itemKey: string, previousDate: Date, nextDate: Date) {
    super(source);
    this.ItemKey = itemKey;
    this.PreviousDate = previousDate;
    this.NextDate = nextDate;
  }
}

export class AfterTimelineRescheduleEventArgs extends MJEventArgs {
  public readonly ItemKey: string;
  public readonly PreviousDate: Date;
  public readonly NextDate: Date;
  constructor(source: unknown, itemKey: string, previousDate: Date, nextDate: Date) {
    super(source);
    this.ItemKey = itemKey;
    this.PreviousDate = previousDate;
    this.NextDate = nextDate;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gantt events (100% MJ-owned pure L0/L1 Gantt)
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeTaskRescheduleEventArgs extends MJCancellableEventArgs {
  public readonly TaskId: string;
  public readonly PreviousStartDate: Date;
  public readonly NextStartDate: Date;
  public readonly DeltaWorkingDays: number;
  constructor(
    source: unknown,
    taskId: string,
    previousStartDate: Date,
    nextStartDate: Date,
    deltaWorkingDays: number,
  ) {
    super(source);
    this.TaskId = taskId;
    this.PreviousStartDate = previousStartDate;
    this.NextStartDate = nextStartDate;
    this.DeltaWorkingDays = deltaWorkingDays;
  }
}

export class AfterTaskRescheduleEventArgs extends MJEventArgs {
  public readonly TaskId: string;
  public readonly PreviousStartDate: Date;
  public readonly NextStartDate: Date;
  public readonly CascadedTaskIds: readonly string[];
  constructor(
    source: unknown,
    taskId: string,
    previousStartDate: Date,
    nextStartDate: Date,
    cascadedTaskIds: readonly string[],
  ) {
    super(source);
    this.TaskId = taskId;
    this.PreviousStartDate = previousStartDate;
    this.NextStartDate = nextStartDate;
    this.CascadedTaskIds = cascadedTaskIds;
  }
}

export class BeforeTaskResizeEventArgs extends MJCancellableEventArgs {
  public readonly TaskId: string;
  public readonly PreviousEndDate: Date;
  public readonly NextEndDate: Date;
  constructor(source: unknown, taskId: string, previousEndDate: Date, nextEndDate: Date) {
    super(source);
    this.TaskId = taskId;
    this.PreviousEndDate = previousEndDate;
    this.NextEndDate = nextEndDate;
  }
}

export class AfterTaskResizeEventArgs extends MJEventArgs {
  public readonly TaskId: string;
  public readonly PreviousEndDate: Date;
  public readonly NextEndDate: Date;
  constructor(source: unknown, taskId: string, previousEndDate: Date, nextEndDate: Date) {
    super(source);
    this.TaskId = taskId;
    this.PreviousEndDate = previousEndDate;
    this.NextEndDate = nextEndDate;
  }
}

export class BeforeLinkCreateEventArgs extends MJCancellableEventArgs {
  public readonly PredecessorId: string;
  public readonly SuccessorId: string;
  public readonly LinkType: GanttDependencyType;
  public readonly LagDays: number;
  constructor(
    source: unknown,
    predecessorId: string,
    successorId: string,
    linkType: GanttDependencyType,
    lagDays: number = 0,
  ) {
    super(source);
    this.PredecessorId = predecessorId;
    this.SuccessorId = successorId;
    this.LinkType = linkType;
    this.LagDays = lagDays;
  }
}

export class AfterLinkCreateEventArgs extends MJEventArgs {
  public readonly LinkId: string;
  public readonly PredecessorId: string;
  public readonly SuccessorId: string;
  public readonly LinkType: GanttDependencyType;
  public readonly LagDays: number;
  constructor(
    source: unknown,
    linkId: string,
    predecessorId: string,
    successorId: string,
    linkType: GanttDependencyType,
    lagDays: number,
  ) {
    super(source);
    this.LinkId = linkId;
    this.PredecessorId = predecessorId;
    this.SuccessorId = successorId;
    this.LinkType = linkType;
    this.LagDays = lagDays;
  }
}

export class BeforeLinkDeleteEventArgs extends MJCancellableEventArgs {
  public readonly LinkId: string;
  constructor(source: unknown, linkId: string) {
    super(source);
    this.LinkId = linkId;
  }
}

export class AfterLinkDeleteEventArgs extends MJEventArgs {
  public readonly LinkId: string;
  constructor(source: unknown, linkId: string) {
    super(source);
    this.LinkId = linkId;
  }
}

export class BeforeTaskProgressChangeEventArgs extends MJCancellableEventArgs {
  public readonly TaskId: string;
  public readonly PreviousProgressPct: number;
  public readonly NextProgressPct: number;
  constructor(source: unknown, taskId: string, previousProgressPct: number, nextProgressPct: number) {
    super(source);
    this.TaskId = taskId;
    this.PreviousProgressPct = previousProgressPct;
    this.NextProgressPct = nextProgressPct;
  }
}

export class AfterTaskProgressChangeEventArgs extends MJEventArgs {
  public readonly TaskId: string;
  public readonly ProgressPct: number;
  constructor(source: unknown, taskId: string, progressPct: number) {
    super(source);
    this.TaskId = taskId;
    this.ProgressPct = progressPct;
  }
}

export class BeforeTaskToggleEventArgs extends MJCancellableEventArgs {
  public readonly TaskId: string;
  public readonly Collapsing: boolean;
  constructor(source: unknown, taskId: string, collapsing: boolean) {
    super(source);
    this.TaskId = taskId;
    this.Collapsing = collapsing;
  }
}

export class AfterTaskToggleEventArgs extends MJEventArgs {
  public readonly TaskId: string;
  public readonly Collapsed: boolean;
  public readonly ZoomLevel: GanttZoomLevel;
  constructor(source: unknown, taskId: string, collapsed: boolean, zoomLevel: GanttZoomLevel) {
    super(source);
    this.TaskId = taskId;
    this.Collapsed = collapsed;
    this.ZoomLevel = zoomLevel;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Calendar events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeEventMoveEventArgs extends MJCancellableEventArgs {
  public readonly EventKey: string;
  public readonly DeltaDays: number;
  public readonly PreviousStart: Date;
  public readonly NextStart: Date;
  constructor(source: unknown, eventKey: string, deltaDays: number, previousStart: Date, nextStart: Date) {
    super(source);
    this.EventKey = eventKey;
    this.DeltaDays = deltaDays;
    this.PreviousStart = previousStart;
    this.NextStart = nextStart;
  }
}

export class BeforeEventResizeEventArgs extends MJCancellableEventArgs {
  public readonly EventKey: string;
  public readonly PreviousEnd: Date;
  public readonly NextEnd: Date;
  constructor(source: unknown, eventKey: string, previousEnd: Date, nextEnd: Date) {
    super(source);
    this.EventKey = eventKey;
    this.PreviousEnd = previousEnd;
    this.NextEnd = nextEnd;
  }
}

export class AfterEventResizeEventArgs extends MJEventArgs {
  public readonly EventKey: string;
  public readonly PreviousEnd: Date;
  public readonly NextEnd: Date;
  constructor(source: unknown, eventKey: string, previousEnd: Date, nextEnd: Date) {
    super(source);
    this.EventKey = eventKey;
    this.PreviousEnd = previousEnd;
    this.NextEnd = nextEnd;
  }
}

export class AfterEventMoveEventArgs extends MJEventArgs {
  public readonly EventKey: string;
  public readonly DeltaDays: number;
  public readonly NextStart: Date;
  constructor(source: unknown, eventKey: string, deltaDays: number, nextStart: Date) {
    super(source);
    this.EventKey = eventKey;
    this.DeltaDays = deltaDays;
    this.NextStart = nextStart;
  }
}

export class BeforeCalendarCreateEventArgs extends MJCancellableEventArgs {
  public readonly Date: Date;
  constructor(source: unknown, date: Date) {
    super(source);
    this.Date = date;
  }
}

export class AfterCalendarCreateEventArgs extends MJEventArgs {
  public readonly Date: Date;
  constructor(source: unknown, date: Date) {
    super(source);
    this.Date = date;
  }
}

export class BeforeCalendarModeChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousMode: CalendarMode;
  public readonly NextMode: CalendarMode;
  constructor(source: unknown, previousMode: CalendarMode, nextMode: CalendarMode) {
    super(source);
    this.PreviousMode = previousMode;
    this.NextMode = nextMode;
  }
}

export class AfterCalendarModeChangeEventArgs extends MJEventArgs {
  public readonly Mode: CalendarMode;
  constructor(source: unknown, mode: CalendarMode) {
    super(source);
    this.Mode = mode;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Map events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeMapBoundsChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousBounds: MapBoundingBoxFilter | null;
  public readonly NextBounds: MapBoundingBoxFilter | null;
  constructor(
    source: unknown,
    previousBounds: MapBoundingBoxFilter | null,
    nextBounds: MapBoundingBoxFilter | null,
  ) {
    super(source);
    this.PreviousBounds = previousBounds;
    this.NextBounds = nextBounds;
  }
}

export class AfterMapBoundsChangeEventArgs extends MJEventArgs {
  public readonly Bounds: MapBoundingBoxFilter | null;
  public readonly VisiblePointCount: number;
  constructor(source: unknown, bounds: MapBoundingBoxFilter | null, visiblePointCount: number) {
    super(source);
    this.Bounds = bounds;
    this.VisiblePointCount = visiblePointCount;
  }
}

export class BeforeMapPinSelectEventArgs extends MJCancellableEventArgs {
  public readonly PinKey: string;
  public readonly Latitude: number;
  public readonly Longitude: number;
  constructor(source: unknown, pinKey: string, latitude: number, longitude: number) {
    super(source);
    this.PinKey = pinKey;
    this.Latitude = latitude;
    this.Longitude = longitude;
  }
}

export class AfterMapPinSelectEventArgs extends MJEventArgs {
  public readonly PinKey: string;
  public readonly Latitude: number;
  public readonly Longitude: number;
  constructor(source: unknown, pinKey: string, latitude: number, longitude: number) {
    super(source);
    this.PinKey = pinKey;
    this.Latitude = latitude;
    this.Longitude = longitude;
  }
}

export class BeforeMapRegionSelectEventArgs extends MJCancellableEventArgs {
  public readonly RegionName: string;
  public readonly GroupBy: string;
  public readonly RecordCount: number;
  public readonly Records: readonly Record<string, unknown>[];
  constructor(
    source: unknown,
    regionName: string,
    groupBy: string,
    recordCount: number,
    records: readonly Record<string, unknown>[],
  ) {
    super(source);
    this.RegionName = regionName;
    this.GroupBy = groupBy;
    this.RecordCount = recordCount;
    this.Records = records;
  }
}

export class AfterMapRegionSelectEventArgs extends MJEventArgs {
  public readonly RegionName: string;
  public readonly GroupBy: string;
  public readonly RecordCount: number;
  public readonly Records: readonly Record<string, unknown>[];
  constructor(
    source: unknown,
    regionName: string,
    groupBy: string,
    recordCount: number,
    records: readonly Record<string, unknown>[],
  ) {
    super(source);
    this.RegionName = regionName;
    this.GroupBy = groupBy;
    this.RecordCount = recordCount;
    this.Records = records;
  }
}

export class BeforeMapModeChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousMode: string;
  public readonly NextMode: string;
  constructor(source: unknown, previousMode: string, nextMode: string) {
    super(source);
    this.PreviousMode = previousMode;
    this.NextMode = nextMode;
  }
}

export class AfterMapModeChangeEventArgs extends MJEventArgs {
  public readonly Mode: string;
  constructor(source: unknown, mode: string) {
    super(source);
    this.Mode = mode;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cluster events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeClusterSelectEventArgs extends MJCancellableEventArgs {
  public readonly ClusterId: number;
  public readonly PointId: string | null;
  constructor(source: unknown, clusterId: number, pointId: string | null) {
    super(source);
    this.ClusterId = clusterId;
    this.PointId = pointId;
  }
}

export class AfterClusterSelectEventArgs extends MJEventArgs {
  public readonly ClusterId: number;
  public readonly PointId: string | null;
  public readonly NeighborIds: readonly string[];
  constructor(source: unknown, clusterId: number, pointId: string | null, neighborIds: readonly string[]) {
    super(source);
    this.ClusterId = clusterId;
    this.PointId = pointId;
    this.NeighborIds = neighborIds;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// WordCloud events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeTagSelectEventArgs extends MJCancellableEventArgs {
  public readonly Tag: string;
  public readonly Weight: number;
  constructor(source: unknown, tag: string, weight: number) {
    super(source);
    this.Tag = tag;
    this.Weight = weight;
  }
}

export class AfterTagSelectEventArgs extends MJEventArgs {
  public readonly Tag: string;
  public readonly Weight: number;
  public readonly MatchCount: number;
  constructor(source: unknown, tag: string, weight: number, matchCount: number) {
    super(source);
    this.Tag = tag;
    this.Weight = weight;
    this.MatchCount = matchCount;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Graph events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeGraphNodeSelectEventArgs extends MJCancellableEventArgs {
  public readonly NodeId: string;
  constructor(source: unknown, nodeId: string) {
    super(source);
    this.NodeId = nodeId;
  }
}

export class AfterGraphNodeSelectEventArgs extends MJEventArgs {
  public readonly NodeId: string;
  constructor(source: unknown, nodeId: string) {
    super(source);
    this.NodeId = nodeId;
  }
}

export class BeforeGraphEdgeSelectEventArgs extends MJCancellableEventArgs {
  public readonly EdgeId: string;
  public readonly SourceId: string;
  public readonly TargetId: string;
  constructor(source: unknown, edgeId: string, sourceId: string, targetId: string) {
    super(source);
    this.EdgeId = edgeId;
    this.SourceId = sourceId;
    this.TargetId = targetId;
  }
}

export class AfterGraphEdgeSelectEventArgs extends MJEventArgs {
  public readonly EdgeId: string;
  public readonly SourceId: string;
  public readonly TargetId: string;
  constructor(source: unknown, edgeId: string, sourceId: string, targetId: string) {
    super(source);
    this.EdgeId = edgeId;
    this.SourceId = sourceId;
    this.TargetId = targetId;
  }
}

export class BeforeGraphFocusChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousFocusNodeId: string | null;
  public readonly NextFocusNodeId: string | null;
  public readonly MaxHops: number;
  constructor(
    source: unknown,
    previousFocusNodeId: string | null,
    nextFocusNodeId: string | null,
    maxHops: number,
  ) {
    super(source);
    this.PreviousFocusNodeId = previousFocusNodeId;
    this.NextFocusNodeId = nextFocusNodeId;
    this.MaxHops = maxHops;
  }
}

export class AfterGraphFocusChangeEventArgs extends MJEventArgs {
  public readonly FocusNodeId: string | null;
  public readonly MaxHops: number;
  public readonly VisibleNodeCount: number;
  constructor(source: unknown, focusNodeId: string | null, maxHops: number, visibleNodeCount: number) {
    super(source);
    this.FocusNodeId = focusNodeId;
    this.MaxHops = maxHops;
    this.VisibleNodeCount = visibleNodeCount;
  }
}

export class BeforeGraphLayoutChangeEventArgs extends MJCancellableEventArgs {
  public readonly PreviousMode: GraphLayoutMode;
  public readonly NextMode: GraphLayoutMode;
  constructor(source: unknown, previousMode: GraphLayoutMode, nextMode: GraphLayoutMode) {
    super(source);
    this.PreviousMode = previousMode;
    this.NextMode = nextMode;
  }
}

export class AfterGraphLayoutChangeEventArgs extends MJEventArgs {
  public readonly Mode: GraphLayoutMode;
  constructor(source: unknown, mode: GraphLayoutMode) {
    super(source);
    this.Mode = mode;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Hierarchy & Tree events
// ─────────────────────────────────────────────────────────────────────────────

export class BeforeNodeReparentEventArgs extends MJCancellableEventArgs {
  public readonly NodeId: string;
  public readonly PreviousParentId: string | null;
  public readonly NextParentId: string | null;
  constructor(
    source: unknown,
    nodeId: string,
    previousParentId: string | null,
    nextParentId: string | null,
  ) {
    super(source);
    this.NodeId = nodeId;
    this.PreviousParentId = previousParentId;
    this.NextParentId = nextParentId;
  }
}

export class AfterNodeReparentEventArgs extends MJEventArgs {
  public readonly NodeId: string;
  public readonly PreviousParentId: string | null;
  public readonly NextParentId: string | null;
  constructor(
    source: unknown,
    nodeId: string,
    previousParentId: string | null,
    nextParentId: string | null,
  ) {
    super(source);
    this.NodeId = nodeId;
    this.PreviousParentId = previousParentId;
    this.NextParentId = nextParentId;
  }
}

export class BeforeNodeToggleEventArgs extends MJCancellableEventArgs {
  public readonly NodeId: string;
  public readonly Collapsing: boolean;
  constructor(source: unknown, nodeId: string, collapsing: boolean) {
    super(source);
    this.NodeId = nodeId;
    this.Collapsing = collapsing;
  }
}

export class AfterNodeToggleEventArgs extends MJEventArgs {
  public readonly NodeId: string;
  public readonly Collapsed: boolean;
  constructor(source: unknown, nodeId: string, collapsed: boolean) {
    super(source);
    this.NodeId = nodeId;
    this.Collapsed = collapsed;
  }
}

export class BeforeNodeSelectEventArgs extends MJCancellableEventArgs {
  public readonly NodeId: string;
  constructor(source: unknown, nodeId: string) {
    super(source);
    this.NodeId = nodeId;
  }
}

export class AfterNodeSelectEventArgs extends MJEventArgs {
  public readonly NodeId: string;
  constructor(source: unknown, nodeId: string) {
    super(source);
    this.NodeId = nodeId;
  }
}

/** Shared common event map inherited by every L1 DOM display controller. */
export interface BaseDisplayEventMap<TState = Record<string, unknown>> {
  BeforeSelectionChange: BeforeSelectionChangeEventArgs;
  AfterSelectionChange: AfterSelectionChangeEventArgs;
  BeforeFilterChange: BeforeFilterChangeEventArgs;
  AfterFilterChange: AfterFilterChangeEventArgs;
  BeforeRefresh: BeforeRefreshEventArgs;
  AfterRefresh: AfterRefreshEventArgs;
  BeforeExport: BeforeExportEventArgs;
  AfterExport: AfterExportEventArgs;
  BeforeStateApply: BeforeStateApplyEventArgs<TState>;
  AfterStateApply: AfterStateApplyEventArgs<TState>;
  BeforeViewportChange: BeforeViewportChangeEventArgs;
  AfterViewportChange: AfterViewportChangeEventArgs;
  BeforeItemActivate: BeforeItemActivateEventArgs;
  AfterItemActivate: AfterItemActivateEventArgs;
}
