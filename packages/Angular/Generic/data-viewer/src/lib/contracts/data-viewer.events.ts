import type { PlatformSQL } from '@memberjunction/core';
import {
  MJCancellableEventArgs,
  MJEventArgs,
  type BuiltInViewTypeName,
  type CompositeFilterDescriptor,
  type DisplayFieldValue,
  type DisplayRecord,
  type SortState,
} from '@memberjunction/display-core';

/** Request payload emitted when a renderer or viewer asks the host to re-query data. */
export interface DataViewerDataRequest {
  Sort?: readonly SortState[];
  Page?: number;
  PageSize?: number;
  LoadAll?: boolean;
}

/** Drill-down request payload emitted by analytical renderers (Chart, Pivot, Map, Cluster, TagCloud, Graph). */
export interface DataViewerDrilldownRequest {
  Label: string;
  AccentColor?: string;
  Filters: Array<{
    Field: string;
    FieldLabel?: string;
    Value: string | null;
    IsBlank?: boolean;
    ExcludeValues?: string[];
    StartDate?: string;
    EndExclusiveDate?: string;
  }>;
  DateRanges?: Array<{
    Field: string;
    StartDate: string;
    EndExclusiveDate: string;
    Negate?: boolean;
  }>;
  /** Optional pre-matched records (e.g. Map choropleth region click) for instant inline tab hydration. */
  Records?: DisplayRecord[];
}

/** Cancelable event fired synchronously before switching the active ViewType. */
export class BeforeViewTypeSwitchEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly FromViewType: BuiltInViewTypeName | string,
    public readonly ToViewType: BuiltInViewTypeName | string,
    public readonly DelegatedFromTimelineGantt: boolean = false,
  ) {
    super(source);
  }
}

/** Event fired after a non-canceled ViewType switch completes. */
export class AfterViewTypeSwitchEventArgs extends MJEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly FromViewType: BuiltInViewTypeName | string,
    public readonly ToViewType: BuiltInViewTypeName | string,
    public readonly DelegatedFromTimelineGantt: boolean = false,
  ) {
    super(source);
  }
}

/** Cancelable row-level event (`BeforeRowSelect`, `AfterRowSelect`, `BeforeRowOpen`, `AfterRowOpen`). */
export class DataViewerRowEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly Row: DisplayRecord,
    public readonly RowKey: string,
    public readonly RowIndex: number = -1,
    public readonly IsAdditive: boolean = false,
    public readonly SelectedKeys: readonly string[] = [],
  ) {
    super(source);
  }
}

/** Cancelable master-detail row expansion/collapse event. */
export class DataViewerRowExpandEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly Row: DisplayRecord,
    public readonly RowKey: string,
    public readonly Expanded: boolean,
  ) {
    super(source);
  }
}

/** Cancelable inline cell edit event carrying FLS denial awareness. */
export class DataViewerCellEditEventArgs extends MJCancellableEventArgs<unknown> {
  public ModifiedValue?: DisplayFieldValue;

  constructor(
    source: unknown,
    public readonly Row: DisplayRecord,
    public readonly RowKey: string,
    public readonly FieldName: string,
    public readonly OldValue: DisplayFieldValue,
    public readonly NewValue: DisplayFieldValue,
  ) {
    super(source);
  }
}

/** Cancelable Gantt task reschedule event propagated from `<mj-gantt-chart>`. */
export class DataViewerTaskRescheduleEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly TaskID: string,
    public readonly PreviousStartDate: Date,
    public readonly PreviousEndDate: Date,
    public readonly NewStartDate: Date,
    public readonly NewEndDate: Date,
    public readonly DeltaDays: number,
  ) {
    super(source);
  }
}

/** Cancelable Gantt task resize event propagated from `<mj-gantt-chart>`. */
export class DataViewerTaskResizeEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly TaskID: string,
    public readonly Edge: 'start' | 'end',
    public readonly PreviousStartDate: Date,
    public readonly PreviousEndDate: Date,
    public readonly NewStartDate: Date,
    public readonly NewEndDate: Date,
    public readonly NewDuration: number,
  ) {
    super(source);
  }
}

/** Cancelable Gantt task progress change event propagated from `<mj-gantt-chart>`. */
export class DataViewerProgressChangeEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly TaskID: string,
    public readonly ProgressField: string,
    public readonly PreviousProgressPct: number,
    public NewProgressPct: number,
    public readonly InputMethod: 'pointer' | 'keyboard' | 'api' = 'pointer',
  ) {
    super(source);
  }
}

/** Cancelable quick-add / quick-create event propagated from Gantt, Kanban, or Calendar renderers. */
export class DataViewerQuickCreateEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly Origin: 'gantt' | 'kanban' | 'calendar',
    public Title: string,
    public readonly Defaults: Readonly<Record<string, unknown>> = {},
    public readonly ColumnKey?: string,
    public readonly SwimlaneKey?: string,
    public readonly ParentID?: string | null,
    public readonly StartDate?: Date,
    public readonly EndDate?: Date,
  ) {
    super(source);
  }
}

/** Cancelable Gantt dependency link create/delete event. */
export class DataViewerLinkEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly Operation: 'create' | 'delete',
    public readonly SourceTaskID: string,
    public readonly TargetTaskID: string,
    public readonly LinkID?: string,
    public readonly LinkType?: string,
  ) {
    super(source);
  }
}

/** Cancelable Kanban card move event propagated from `<mj-kanban-board>`. */
export class DataViewerKanbanMoveEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly CardID: string,
    public readonly GroupByField: string,
    public readonly FromColumn: string,
    public readonly ToColumn: string,
    public readonly FromSwimlane?: string,
    public readonly ToSwimlane?: string,
  ) {
    super(source);
  }
}

/** Cancelable Hierarchy node reparent event propagated from `<mj-hierarchy-canvas>`. */
export class DataViewerNodeReparentEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly NodeID: string,
    public readonly ParentField: string,
    public readonly PreviousParentID: string | null,
    public readonly NewParentID: string | null,
  ) {
    super(source);
  }
}

/** Cancelable Calendar event move propagated from `<mj-calendar>`. */
export class DataViewerEventMoveEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly EventKey: string,
    public readonly TargetDay: Date,
    public readonly DeltaDays: number,
    public readonly Patch: Readonly<Record<string, string>>,
  ) {
    super(source);
  }
}

/** Cancelable Calendar event resize propagated from `<mj-calendar>`. */
export class DataViewerEventResizeEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly EventKey: string,
    public readonly Edge: 'start' | 'end',
    public readonly DeltaDays: number,
    public readonly Patch: Readonly<Record<string, string>>,
  ) {
    super(source);
  }
}

/** Cancelable FK / polymorphic FK related-record navigation event. */
export class DataViewerRelatedRecordEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly TargetEntityName: string,
    public readonly RecordKey: string,
    public readonly FieldName: string,
    public readonly IsPolymorphic: boolean = false,
  ) {
    super(source);
  }
}

/** Cancelable universal filter change event (`searchText` / `clientFilter`). */
export class DataViewerUniversalFilterEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly SearchText: string,
    public readonly ClientFilter: CompositeFilterDescriptor | null,
  ) {
    super(source);
  }
}

/** Cancelable universal sort change event. */
export class DataViewerUniversalSortEventArgs extends MJCancellableEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly Sort: readonly SortState[],
  ) {
    super(source);
  }
}

/** Event emitted when the user clicks "Open Full View", "Open Query", or "Open Full Dashboard" from a detail panel or drilldown tab. */
export class DataViewerDrilldownNavigateEventArgs extends MJEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly TargetKind: 'view' | 'query' | 'dashboard',
    public readonly Options: {
      readonly EntityName?: string;
      readonly SavedViewID?: string;
      readonly QueryID?: string;
      readonly QueryName?: string;
      readonly DashboardID?: string;
      readonly DashboardName?: string;
      readonly BoundEntityName?: string;
      readonly BoundRecordKey?: string;
      readonly ExtraFilter?: string | PlatformSQL;
      readonly Parameters?: Record<string, unknown>;
      readonly Label?: string;
    },
  ) {
    super(source);
  }
}

/** Event emitted when the user clicks the 1-click "Connect a Detail View or Query ->" CTA on an unconfigured drilldown tab. */
export class DataViewerConfigureDrilldownEventArgs extends MJEventArgs<unknown> {
  constructor(
    source: unknown,
    public readonly ViewType: BuiltInViewTypeName | string,
    public readonly ContextRow?: DisplayRecord,
  ) {
    super(source);
  }
}
