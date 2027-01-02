/**
 * Canonical L1R event argument classes extending `@memberjunction/display-core`
 * `MJEventArgs` and `MJCancellableEventArgs` (single shared class identity from L0).
 *
 * Every `OnBefore*` callback receives a mutable `MJCancellableEventArgs` subclass;
 * setting `args.Cancel = true` synchronously cancels the pending operation.
 */

import {
  MJCancellableEventArgs,
  MJEventArgs,
  type DisplayFieldValue,
  type DisplayRecord,
  type GanttDependencyType,
  type GraphLayoutMode,
  type MapBoundingBoxFilter,
  type SortState,
} from '@memberjunction/display-core';

/** Export format supported by {@link DisplayWidgetHandle.Export} and user-facing export menus. */
export type DisplayExportFormat = 'csv' | 'json' | 'tsv' | 'svg' | 'xlsx' | 'png';

// ── Shared lifecycle events ──────────────────────────────────────────────────

export class BeforeSelectionChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly NextKeys: readonly string[];
  public readonly PreviousKeys: readonly string[];
  constructor(source: string, previousKeys: readonly string[], nextKeys: readonly string[]) {
    super(source);
    this.PreviousKeys = previousKeys;
    this.NextKeys = nextKeys;
  }
}

export class AfterSelectionChangeEventArgs extends MJEventArgs<string> {
  public readonly SelectedKeys: readonly string[];
  constructor(source: string, selectedKeys: readonly string[]) {
    super(source);
    this.SelectedKeys = selectedKeys;
  }
}

export class BeforeExportEventArgs extends MJCancellableEventArgs<string> {
  public readonly Format: DisplayExportFormat;
  constructor(source: string, format: DisplayExportFormat) {
    super(source);
    this.Format = format;
  }
}

export class AfterExportEventArgs extends MJEventArgs<string> {
  public readonly Format: DisplayExportFormat;
  public readonly Payload: string;
  constructor(source: string, format: DisplayExportFormat, payload: string) {
    super(source);
    this.Format = format;
    this.Payload = payload;
  }
}

export class DisplayStateChangeEventArgs extends MJEventArgs<string> {
  public readonly State: Record<string, unknown>;
  constructor(source: string, state: Record<string, unknown>) {
    super(source);
    this.State = state;
  }
}

// ── DataGrid events ──────────────────────────────────────────────────────────

export class BeforeRowSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  public readonly Selected: boolean;
  constructor(source: string, rowKey: string, record: DisplayRecord, selected: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
    this.Selected = selected;
  }
}

export class AfterRowSelectEventArgs extends MJEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  public readonly Selected: boolean;
  constructor(source: string, rowKey: string, record: DisplayRecord, selected: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
    this.Selected = selected;
  }
}

export class BeforeRowActivateEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, rowKey: string, record: DisplayRecord) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
  }
}

export class AfterRowActivateEventArgs extends MJEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, rowKey: string, record: DisplayRecord) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
  }
}

export class BeforeRowExpandEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  public readonly Expanding: boolean;
  constructor(source: string, rowKey: string, record: DisplayRecord, expanding: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
    this.Expanding = expanding;
  }
}

export class AfterRowExpandEventArgs extends MJEventArgs<string> {
  public readonly RowKey: string;
  public readonly Record: DisplayRecord;
  public readonly Expanded: boolean;
  constructor(source: string, rowKey: string, record: DisplayRecord, expanded: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Record = record;
    this.Expanded = expanded;
  }
}

export class BeforeCellEditEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly FieldName: string;
  public readonly OldValue: DisplayFieldValue;
  public NewValue: DisplayFieldValue;
  public readonly Record: DisplayRecord;
  constructor(
    source: string,
    rowKey: string,
    fieldName: string,
    oldValue: DisplayFieldValue,
    newValue: DisplayFieldValue,
    record: DisplayRecord,
  ) {
    super(source);
    this.RowKey = rowKey;
    this.FieldName = fieldName;
    this.OldValue = oldValue;
    this.NewValue = newValue;
    this.Record = record;
  }
}

export class AfterCellEditEventArgs extends MJEventArgs<string> {
  public readonly RowKey: string;
  public readonly FieldName: string;
  public readonly OldValue: DisplayFieldValue;
  public readonly NewValue: DisplayFieldValue;
  constructor(
    source: string,
    rowKey: string,
    fieldName: string,
    oldValue: DisplayFieldValue,
    newValue: DisplayFieldValue,
  ) {
    super(source);
    this.RowKey = rowKey;
    this.FieldName = fieldName;
    this.OldValue = oldValue;
    this.NewValue = newValue;
  }
}

export class BeforeSortChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly FieldName: string;
  public readonly NextSort: readonly SortState[];
  constructor(source: string, fieldName: string, nextSort: readonly SortState[]) {
    super(source);
    this.FieldName = fieldName;
    this.NextSort = nextSort;
  }
}

export class AfterSortChangeEventArgs extends MJEventArgs<string> {
  public readonly FieldName: string | null;
  public readonly Direction: 'asc' | 'desc' | null;
  public readonly Sort: readonly SortState[];
  constructor(source: string, fieldName: string | null, direction: 'asc' | 'desc' | null, sort: readonly SortState[]) {
    super(source);
    this.FieldName = fieldName;
    this.Direction = direction;
    this.Sort = sort;
  }
}

export class PageChangeEventArgs extends MJEventArgs<string> {
  public readonly Page: number;
  public readonly PageSize: number;
  constructor(source: string, page: number, pageSize: number) {
    super(source);
    this.Page = page;
    this.PageSize = pageSize;
  }
}

export class BeforeQuickAddEventArgs extends MJCancellableEventArgs<string> {
  public readonly Payload: Record<string, DisplayFieldValue>;
  constructor(source: string, payload: Record<string, DisplayFieldValue>) {
    super(source);
    this.Payload = payload;
  }
}

// ── Cards events ─────────────────────────────────────────────────────────────

export class BeforeCardActivateEventArgs extends MJCancellableEventArgs<string> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, cardKey: string, record: DisplayRecord) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
  }
}

export class AfterCardActivateEventArgs extends MJEventArgs<string> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, cardKey: string, record: DisplayRecord) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
  }
}

export class BeforeCardSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;
  public readonly Selected: boolean;
  constructor(source: string, cardKey: string, record: DisplayRecord, selected: boolean) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
    this.Selected = selected;
  }
}

export class AfterCardSelectEventArgs extends MJEventArgs<string> {
  public readonly CardKey: string;
  public readonly Record: DisplayRecord;
  public readonly Selected: boolean;
  constructor(source: string, cardKey: string, record: DisplayRecord, selected: boolean) {
    super(source);
    this.CardKey = cardKey;
    this.Record = record;
    this.Selected = selected;
  }
}

// ── Kanban events ────────────────────────────────────────────────────────────

export class BeforeCardMoveEventArgs extends MJCancellableEventArgs<string> {
  public readonly CardId: string;
  public readonly FromColumnKey: string;
  public readonly ToColumnKey: string;
  public readonly FromSwimlaneKey?: string;
  public readonly ToSwimlaneKey?: string;
  public readonly FieldPatches: Readonly<Record<string, DisplayFieldValue>>;
  constructor(
    source: string,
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

export class AfterCardMoveEventArgs extends MJEventArgs<string> {
  public readonly CardId: string;
  public readonly FromColumnKey: string;
  public readonly ToColumnKey: string;
  public readonly FromSwimlaneKey?: string;
  public readonly ToSwimlaneKey?: string;
  public readonly FieldPatches: Readonly<Record<string, DisplayFieldValue>>;
  constructor(
    source: string,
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

export class BeforeColumnToggleEventArgs extends MJCancellableEventArgs<string> {
  public readonly ColumnKey: string;
  public readonly Collapsing: boolean;
  constructor(source: string, columnKey: string, collapsing: boolean) {
    super(source);
    this.ColumnKey = columnKey;
    this.Collapsing = collapsing;
  }
}

export class BeforeQuickAddCardEventArgs extends MJCancellableEventArgs<string> {
  public readonly ColumnKey: string;
  public readonly SwimlaneKey?: string;
  public readonly Payload: Record<string, DisplayFieldValue>;
  constructor(
    source: string,
    columnKey: string,
    payload: Record<string, DisplayFieldValue>,
    swimlaneKey?: string,
  ) {
    super(source);
    this.ColumnKey = columnKey;
    this.Payload = payload;
    this.SwimlaneKey = swimlaneKey;
  }
}

// ── Chart events ─────────────────────────────────────────────────────────────

export class BeforeSeriesToggleEventArgs extends MJCancellableEventArgs<string> {
  public readonly SeriesName: string;
  public readonly Hidden: boolean;
  constructor(source: string, seriesName: string, hidden: boolean) {
    super(source);
    this.SeriesName = seriesName;
    this.Hidden = hidden;
  }
}

export class BeforeChartSegmentClickEventArgs extends MJCancellableEventArgs<string> {
  public readonly Category: string;
  public readonly SeriesName: string;
  public readonly Value: number | null;
  constructor(source: string, category: string, seriesName: string, value: number | null) {
    super(source);
    this.Category = category;
    this.SeriesName = seriesName;
    this.Value = value;
  }
}

export class AfterChartSegmentClickEventArgs extends MJEventArgs<string> {
  public readonly Category: string;
  public readonly SeriesName: string;
  public readonly Value: number | null;
  constructor(source: string, category: string, seriesName: string, value: number | null) {
    super(source);
    this.Category = category;
    this.SeriesName = seriesName;
    this.Value = value;
  }
}

// ── Pivot events ─────────────────────────────────────────────────────────────

export class BeforePivotRowToggleEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly Collapsing: boolean;
  constructor(source: string, rowKey: string, collapsing: boolean) {
    super(source);
    this.RowKey = rowKey;
    this.Collapsing = collapsing;
  }
}

export class BeforePivotCellClickEventArgs extends MJCancellableEventArgs<string> {
  public readonly RowKey: string;
  public readonly ColumnKey: string;
  public readonly MetricLabel: string;
  public readonly Value: number | null;
  constructor(source: string, rowKey: string, columnKey: string, metricLabel: string, value: number | null) {
    super(source);
    this.RowKey = rowKey;
    this.ColumnKey = columnKey;
    this.MetricLabel = metricLabel;
    this.Value = value;
  }
}

export class AfterPivotCellClickEventArgs extends MJEventArgs<string> {
  public readonly RowKey: string;
  public readonly ColumnKey: string;
  public readonly MetricLabel: string;
  public readonly Value: number | null;
  constructor(source: string, rowKey: string, columnKey: string, metricLabel: string, value: number | null) {
    super(source);
    this.RowKey = rowKey;
    this.ColumnKey = columnKey;
    this.MetricLabel = metricLabel;
    this.Value = value;
  }
}

// ── Timeline events ──────────────────────────────────────────────────────────

export class BeforeTimelineItemClickEventArgs extends MJCancellableEventArgs<string> {
  public readonly ItemKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, itemKey: string, record: DisplayRecord) {
    super(source);
    this.ItemKey = itemKey;
    this.Record = record;
  }
}

export class AfterTimelineItemClickEventArgs extends MJEventArgs<string> {
  public readonly ItemKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, itemKey: string, record: DisplayRecord) {
    super(source);
    this.ItemKey = itemKey;
    this.Record = record;
  }
}

// ── Gantt events ─────────────────────────────────────────────────────────────

export class BeforeTaskRescheduleEventArgs extends MJCancellableEventArgs<string> {
  public readonly TaskId: string;
  public readonly OldStart: Date;
  public readonly OldEnd: Date;
  public readonly NewStart: Date;
  public readonly NewEnd: Date;
  constructor(source: string, taskId: string, oldStart: Date, oldEnd: Date, newStart: Date, newEnd: Date) {
    super(source);
    this.TaskId = taskId;
    this.OldStart = oldStart;
    this.OldEnd = oldEnd;
    this.NewStart = newStart;
    this.NewEnd = newEnd;
  }
}

export class AfterTaskRescheduleEventArgs extends MJEventArgs<string> {
  public readonly TaskId: string;
  public readonly NewStart: Date;
  public readonly NewEnd: Date;
  public readonly CascadedTaskIds: readonly string[];
  constructor(source: string, taskId: string, newStart: Date, newEnd: Date, cascadedTaskIds: readonly string[]) {
    super(source);
    this.TaskId = taskId;
    this.NewStart = newStart;
    this.NewEnd = newEnd;
    this.CascadedTaskIds = cascadedTaskIds;
  }
}

export class BeforeTaskResizeEventArgs extends MJCancellableEventArgs<string> {
  public readonly TaskId: string;
  public readonly OldStart: Date;
  public readonly OldEnd: Date;
  public readonly NewStart: Date;
  public readonly NewEnd: Date;
  constructor(source: string, taskId: string, oldStart: Date, oldEnd: Date, newStart: Date, newEnd: Date) {
    super(source);
    this.TaskId = taskId;
    this.OldStart = oldStart;
    this.OldEnd = oldEnd;
    this.NewStart = newStart;
    this.NewEnd = newEnd;
  }
}

export class AfterTaskResizeEventArgs extends MJEventArgs<string> {
  public readonly TaskId: string;
  public readonly NewStart: Date;
  public readonly NewEnd: Date;
  constructor(source: string, taskId: string, newStart: Date, newEnd: Date) {
    super(source);
    this.TaskId = taskId;
    this.NewStart = newStart;
    this.NewEnd = newEnd;
  }
}

export class BeforeTaskProgressChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly TaskId: string;
  public readonly OldProgressPct: number;
  public readonly NewProgressPct: number;
  constructor(source: string, taskId: string, oldProgressPct: number, newProgressPct: number) {
    super(source);
    this.TaskId = taskId;
    this.OldProgressPct = oldProgressPct;
    this.NewProgressPct = newProgressPct;
  }
}

export class BeforeLinkCreateEventArgs extends MJCancellableEventArgs<string> {
  public readonly PredecessorID: string;
  public readonly SuccessorID: string;
  public readonly LinkType: GanttDependencyType;
  public readonly LagDays: number;
  constructor(source: string, predecessorId: string, successorId: string, linkType: GanttDependencyType, lagDays: number) {
    super(source);
    this.PredecessorID = predecessorId;
    this.SuccessorID = successorId;
    this.LinkType = linkType;
    this.LagDays = lagDays;
  }
}

export class AfterLinkCreateEventArgs extends MJEventArgs<string> {
  public readonly LinkID: string;
  public readonly PredecessorID: string;
  public readonly SuccessorID: string;
  public readonly LinkType: GanttDependencyType;
  public readonly LagDays: number;
  constructor(source: string, linkId: string, predecessorId: string, successorId: string, linkType: GanttDependencyType, lagDays: number) {
    super(source);
    this.LinkID = linkId;
    this.PredecessorID = predecessorId;
    this.SuccessorID = successorId;
    this.LinkType = linkType;
    this.LagDays = lagDays;
  }
}

export class BeforeLinkDeleteEventArgs extends MJCancellableEventArgs<string> {
  public readonly LinkID: string;
  public readonly PredecessorID: string;
  public readonly SuccessorID: string;
  constructor(source: string, linkId: string, predecessorId: string, successorId: string) {
    super(source);
    this.LinkID = linkId;
    this.PredecessorID = predecessorId;
    this.SuccessorID = successorId;
  }
}

export class AfterLinkDeleteEventArgs extends MJEventArgs<string> {
  public readonly LinkID: string;
  constructor(source: string, linkId: string) {
    super(source);
    this.LinkID = linkId;
  }
}

export class BeforeGanttRowToggleEventArgs extends MJCancellableEventArgs<string> {
  public readonly TaskId: string;
  public readonly Collapsing: boolean;
  constructor(source: string, taskId: string, collapsing: boolean) {
    super(source);
    this.TaskId = taskId;
    this.Collapsing = collapsing;
  }
}

// ── Calendar events ──────────────────────────────────────────────────────────

export class BeforeCalendarEventMoveEventArgs extends MJCancellableEventArgs<string> {
  public readonly EventKey: string;
  public readonly Record: DisplayRecord;
  public readonly TargetDate: Date;
  public readonly FieldPatches: Readonly<Record<string, string>>;
  constructor(source: string, eventKey: string, record: DisplayRecord, targetDate: Date, fieldPatches: Readonly<Record<string, string>>) {
    super(source);
    this.EventKey = eventKey;
    this.Record = record;
    this.TargetDate = targetDate;
    this.FieldPatches = fieldPatches;
  }
}

export class AfterCalendarEventMoveEventArgs extends MJEventArgs<string> {
  public readonly EventKey: string;
  public readonly TargetDate: Date;
  public readonly FieldPatches: Readonly<Record<string, string>>;
  constructor(source: string, eventKey: string, targetDate: Date, fieldPatches: Readonly<Record<string, string>>) {
    super(source);
    this.EventKey = eventKey;
    this.TargetDate = targetDate;
    this.FieldPatches = fieldPatches;
  }
}

export class BeforeCalendarQuickCreateEventArgs extends MJCancellableEventArgs<string> {
  public readonly Date: Date;
  constructor(source: string, date: Date) {
    super(source);
    this.Date = date;
  }
}

export class BeforeCalendarEventClickEventArgs extends MJCancellableEventArgs<string> {
  public readonly EventKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, eventKey: string, record: DisplayRecord) {
    super(source);
    this.EventKey = eventKey;
    this.Record = record;
  }
}

// ── Map events ───────────────────────────────────────────────────────────────

export class BeforeMapPointSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly PointKey: string;
  public readonly Lat: number;
  public readonly Lng: number;
  public readonly Record: DisplayRecord;
  constructor(source: string, pointKey: string, lat: number, lng: number, record: DisplayRecord) {
    super(source);
    this.PointKey = pointKey;
    this.Lat = lat;
    this.Lng = lng;
    this.Record = record;
  }
}

export class AfterMapPointSelectEventArgs extends MJEventArgs<string> {
  public readonly PointKey: string;
  public readonly Record: DisplayRecord;
  constructor(source: string, pointKey: string, record: DisplayRecord) {
    super(source);
    this.PointKey = pointKey;
    this.Record = record;
  }
}

export class BeforeBoundsChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly Bounds: MapBoundingBoxFilter | null;
  constructor(source: string, bounds: MapBoundingBoxFilter | null) {
    super(source);
    this.Bounds = bounds;
  }
}

// ── Cluster events ───────────────────────────────────────────────────────────

export class BeforeClusterPointSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly PointId: string;
  public readonly ClusterId: number;
  public readonly Record: DisplayRecord;
  constructor(source: string, pointId: string, clusterId: number, record: DisplayRecord) {
    super(source);
    this.PointId = pointId;
    this.ClusterId = clusterId;
    this.Record = record;
  }
}

export class AfterClusterPointSelectEventArgs extends MJEventArgs<string> {
  public readonly PointId: string;
  public readonly ClusterId: number;
  public readonly NearestNeighborIds: readonly string[];
  constructor(source: string, pointId: string, clusterId: number, nearestNeighborIds: readonly string[]) {
    super(source);
    this.PointId = pointId;
    this.ClusterId = clusterId;
    this.NearestNeighborIds = nearestNeighborIds;
  }
}

export class BeforeClusterFilterEventArgs extends MJCancellableEventArgs<string> {
  public readonly ClusterId: number | null;
  constructor(source: string, clusterId: number | null) {
    super(source);
    this.ClusterId = clusterId;
  }
}

// ── WordCloud events ─────────────────────────────────────────────────────────

export class BeforeTagSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly Tag: string;
  public readonly Weight: number;
  public readonly RecordCount: number;
  constructor(source: string, tag: string, weight: number, recordCount: number) {
    super(source);
    this.Tag = tag;
    this.Weight = weight;
    this.RecordCount = recordCount;
  }
}

export class AfterTagSelectEventArgs extends MJEventArgs<string> {
  public readonly Tag: string;
  public readonly MatchingRecords: readonly DisplayRecord[];
  constructor(source: string, tag: string, matchingRecords: readonly DisplayRecord[]) {
    super(source);
    this.Tag = tag;
    this.MatchingRecords = matchingRecords;
  }
}

// ── Graph events ─────────────────────────────────────────────────────────────

export class BeforeGraphNodeSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly NodeId: string;
  public readonly Label: string;
  constructor(source: string, nodeId: string, label: string) {
    super(source);
    this.NodeId = nodeId;
    this.Label = label;
  }
}

export class AfterGraphNodeSelectEventArgs extends MJEventArgs<string> {
  public readonly NodeId: string;
  public readonly Label: string;
  constructor(source: string, nodeId: string, label: string) {
    super(source);
    this.NodeId = nodeId;
    this.Label = label;
  }
}

export class BeforeGraphEdgeSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly EdgeId: string;
  public readonly SourceID: string;
  public readonly TargetID: string;
  constructor(source: string, edgeId: string, sourceId: string, targetId: string) {
    super(source);
    this.EdgeId = edgeId;
    this.SourceID = sourceId;
    this.TargetID = targetId;
  }
}

export class BeforeGraphLayoutChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly LayoutMode: GraphLayoutMode;
  constructor(source: string, layoutMode: GraphLayoutMode) {
    super(source);
    this.LayoutMode = layoutMode;
  }
}

export class BeforeGraphHopChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly FocusNodeId: string | null;
  public readonly MaxHops: number;
  constructor(source: string, focusNodeId: string | null, maxHops: number) {
    super(source);
    this.FocusNodeId = focusNodeId;
    this.MaxHops = maxHops;
  }
}

// ── Hierarchy / TreeView events ──────────────────────────────────────────────

export class BeforeNodeToggleEventArgs extends MJCancellableEventArgs<string> {
  public readonly NodeId: string;
  public readonly Expanding: boolean;
  constructor(source: string, nodeId: string, expanding: boolean) {
    super(source);
    this.NodeId = nodeId;
    this.Expanding = expanding;
  }
}

export class AfterNodeToggleEventArgs extends MJEventArgs<string> {
  public readonly NodeId: string;
  public readonly Expanded: boolean;
  constructor(source: string, nodeId: string, expanded: boolean) {
    super(source);
    this.NodeId = nodeId;
    this.Expanded = expanded;
  }
}

export class BeforeNodeSelectEventArgs extends MJCancellableEventArgs<string> {
  public readonly NodeId: string;
  public readonly Name: string;
  constructor(source: string, nodeId: string, name: string) {
    super(source);
    this.NodeId = nodeId;
    this.Name = name;
  }
}

export class AfterNodeSelectEventArgs extends MJEventArgs<string> {
  public readonly NodeId: string;
  public readonly Name: string;
  constructor(source: string, nodeId: string, name: string) {
    super(source);
    this.NodeId = nodeId;
    this.Name = name;
  }
}

export class BeforeNodeReparentEventArgs extends MJCancellableEventArgs<string> {
  public readonly NodeId: string;
  public readonly OldParentId: string | null;
  public readonly NewParentId: string | null;
  constructor(source: string, nodeId: string, oldParentId: string | null, newParentId: string | null) {
    super(source);
    this.NodeId = nodeId;
    this.OldParentId = oldParentId;
    this.NewParentId = newParentId;
  }
}

export class AfterNodeReparentEventArgs extends MJEventArgs<string> {
  public readonly NodeId: string;
  public readonly OldParentId: string | null;
  public readonly NewParentId: string | null;
  constructor(source: string, nodeId: string, oldParentId: string | null, newParentId: string | null) {
    super(source);
    this.NodeId = nodeId;
    this.OldParentId = oldParentId;
    this.NewParentId = newParentId;
  }
}
