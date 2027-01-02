/**
 * Authoritative L1R catalog descriptors for Gate G3 Parity testing against
 * `@memberjunction/display-core`'s `DISPLAY_MODALITY_DESCRIPTORS` and `VIEW_TYPE_CONFIG_SCHEMAS`.
 */

import type {
  BuiltInViewTypeDriverClass,
  BuiltInViewTypeName,
  CalendarViewConfigSpec,
  CardsViewConfigSpec,
  ChartViewConfigSpec,
  ClusterViewConfigSpec,
  GanttViewConfigSpec,
  GraphViewConfigSpec,
  GridViewConfigSpec,
  HierarchyViewConfigSpec,
  KanbanViewConfigSpec,
  MapViewConfigSpec,
  PivotViewConfigSpec,
  TagCloudViewConfigSpec,
  TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import { DISPLAY_WIDGET_HANDLE_METHODS } from './handle.js';

/** Parity descriptor describing one L1R React display widget. */
export interface DisplayReactWidgetDescriptor {
  Name: BuiltInViewTypeName;
  ComponentName: string;
  DriverClass: BuiltInViewTypeDriverClass;
  SupportsDrillDown: boolean;
  ConfigKeys: readonly string[];
  DefaultConfig: Readonly<Record<string, unknown>>;
  EventNames: readonly string[];
  HandleMethods: readonly string[];
}

const COMMON_EVENTS = [
  'OnBeforeSelectionChange',
  'OnAfterSelectionChange',
  'OnBeforeExport',
  'OnAfterExport',
  'OnStateChange',
  'OnAnnouncement',
] as const;

/** Default Grid configuration aligned with `GridViewConfigSpec`. */
export const DEFAULT_GRID_CONFIG: Readonly<GridViewConfigSpec> = {
  density: 'comfortable',
  showToolbar: true,
  showColumnFilters: false,
  showPager: true,
  pageSize: 50,
  rowHeight: 40,
  showDensitySelector: true,
  allowCellFocus: true,
  enableInlineEdit: false,
  enableQuickAddRow: false,
  selectionMode: 'multi',
  allowMultiSelect: true,
  showBulkActionBar: false,
  showTotalsFooter: false,
  columnSummaries: {},
  conditionalFormatRules: [],
  pinnedLeftFields: [],
  pinnedRightFields: [],
  masterDetail: { enabled: false, allowMultipleExpanded: true, defaultExpandedKeys: [] },
};

/** Default Cards configuration aligned with `CardsViewConfigSpec`. */
export const DEFAULT_CARDS_CONFIG: Readonly<CardsViewConfigSpec> = {
  layout: 'magazine',
  coverField: null,
  titleField: null,
  subtitleField: null,
  descriptionField: null,
  metricField: null,
  metricFormat: 'number',
  badgeField: null,
  footerFields: [],
  groupByField: null,
  showQuickActions: true,
  enableMultiSelect: false,
  drilldownTarget: null,
};

/** Default Kanban configuration aligned with `KanbanViewConfigSpec`. */
export const DEFAULT_KANBAN_CONFIG: Readonly<KanbanViewConfigSpec> = {
  groupByField: '',
  swimlaneField: null,
  summaryField: null,
  summaryOp: 'count',
  summaryFormat: 'number',
  titleField: '',
  subtitleField: '',
  badgeField: '',
  avatarField: '',
  dueDateField: '',
  priorityField: '',
  progressField: '',
  sortByField: '',
  sortDirection: 'asc',
  includeUnassignedColumn: true,
  unassignedLabel: 'Unassigned',
  wipLimits: {},
  columnOrder: [],
  collapsedColumns: [],
  collapsedSwimlanes: [],
  enableQuickAdd: false,
  allowCardDrag: true,
  compactMode: false,
  drilldownTarget: null,
};

/** Default Chart configuration aligned with `ChartViewConfigSpec`. */
export const DEFAULT_CHART_CONFIG: Readonly<ChartViewConfigSpec> = {
  chartType: 'bar',
  categoryField: '',
  valueField: '',
  secondaryValueField: '',
  secondaryOp: 'avg',
  secondaryLabel: '',
  secondarySeriesLabel: '',
  seriesField: '',
  op: 'count',
  dateBucket: 'month',
  sortBy: 'category',
  maxCategories: null,
  topN: null,
  groupOther: true,
  groupOverflowLabel: 'Other',
  legendPosition: 'bottom',
  stacked: false,
  orientation: 'vertical',
  showDataLabels: false,
  showTrendline: false,
  hiddenSeries: [],
  // Leave number formats and the reference unset so schema inference and opt-in benchmarks work.
  valueFormat: undefined,
  secondaryValueFormat: undefined,
  referenceLine: undefined,
  showReferenceLine: undefined,
  showPeakCallouts: true,
  hideSummaryVisually: false,
  drilldownTabs: [],
  activeDrilldownTabId: null,
  drilldownSplitSize: 40,
  compactCardMode: false,
  drilldownTarget: null,
};

/** Default Pivot configuration aligned with `PivotViewConfigSpec`. */
export const DEFAULT_PIVOT_CONFIG: Readonly<PivotViewConfigSpec> = {
  rowFields: [],
  columnFields: [],
  values: [],
  blankLabel: '(Blank)',
  showGrandTotals: true,
  showSubtotals: true,
  hideEmptyRows: false,
  hideToolbarTitle: false,
  cellVisualization: 'none',
  colorScale: 'brand',
  colorByColumn: false,
  iconSet: 'none',
  iconPosition: 'start',
  valueRanges: [],
  columnRules: [],
  collapsedRowKeys: [],
  collapsedColumnKeys: [],
  dateBuckets: {},
  sortDirection: 'asc',
  drilldownTabs: [],
  activeDrilldownTabId: null,
  drilldownSplitSize: 40,
  compactCardMode: false,
  drilldownTarget: null,
};

/** Default Timeline configuration aligned with `TimelineViewConfigSpec`. */
export const DEFAULT_TIMELINE_CONFIG: Readonly<TimelineViewConfigSpec> = {
  layoutMode: 'feed',
  dateFieldName: '',
  endDateFieldName: '',
  swimlaneField: '',
  colorByField: '',
  progressField: '',
  orientation: 'vertical',
  sortOrder: 'desc',
  segmentGrouping: 'month',
  zoomLevel: 'month',
  allowDragReschedule: false,
  showTodayMarker: true,
};

/** Default Gantt configuration aligned with `GanttViewConfigSpec`. */
export const DEFAULT_GANTT_CONFIG: Readonly<GanttViewConfigSpec> = {
  startDateField: 'StartDate',
  endDateField: 'EndDate',
  baselineStartField: null,
  baselineEndField: null,
  titleField: 'Name',
  parentField: null,
  dependencyField: null,
  swimlaneField: null,
  assigneeField: null,
  statusField: null,
  progressField: null,
  effortField: null,
  colorByField: null,
  zoomLevel: 'week',
  showCriticalPath: true,
  showBaselines: true,
  showDependencies: true,
  showTodayMarker: true,
  showResourceLoad: false,
  autoSchedule: true,
  allowDragReschedule: true,
  allowDragResize: true,
  allowLinkEditing: true,
  splitPaneWidthPx: 280,
  workingDays: [1, 2, 3, 4, 5],
  holidays: [],
  collapsedTaskIds: [],
  leftColumns: ['Name', 'Duration', 'Progress'],
};

/** Default Calendar configuration aligned with `CalendarViewConfigSpec`. */
export const DEFAULT_CALENDAR_CONFIG: Readonly<CalendarViewConfigSpec> = {
  startFieldName: '',
  endFieldName: '',
  mode: 'month',
  colorByField: '',
  titleField: '',
  showMiniMonth: false,
  allowDragReschedule: true,
  enableQuickCreate: false,
  maxEventsPerDayCell: 3,
};

/** Default Map configuration aligned with `MapViewConfigSpec`. */
export const DEFAULT_MAP_CONFIG: Readonly<MapViewConfigSpec> = {
  renderMode: 'point',
  colorByField: '',
  labelField: '',
  metricField: '',
  latitudeField: '',
  longitudeField: '',
  regionField: '',
  clusterEnabled: false,
  showUnmappedIndicator: true,
  spatialBoundsFilter: null,
  displayState: {},
  drilldownTarget: null,
};

/** Default Cluster configuration aligned with `ClusterViewConfigSpec`. */
export const DEFAULT_CLUSTER_CONFIG: Readonly<ClusterViewConfigSpec> = {
  algorithm: 'kmeans',
  k: 3,
  dimensions: 2,
  colorBy: 'cluster',
  maxRecords: 1000,
  nameClusters: true,
  showConvexHulls: true,
  showOutlierCallouts: true,
  showSemanticLabels: true,
  cachedLabels: null,
  drilldownTarget: null,
};

/** Default TagCloud configuration aligned with `TagCloudViewConfigSpec`. */
export const DEFAULT_TAG_CLOUD_CONFIG: Readonly<TagCloudViewConfigSpec> = {
  sourceMode: 'field',
  fieldName: '',
  weightField: '',
  weightOp: 'count',
  maxTags: 60,
  minFrequency: 1,
  colorScheme: 'brand',
  splitDelimiters: ',;|',
  drilldownTabs: [],
  activeDrilldownTabId: null,
  drilldownSplitSize: 40,
  drilldownTarget: null,
};

/** Default Graph configuration aligned with `GraphViewConfigSpec`. */
export const DEFAULT_GRAPH_CONFIG: Readonly<GraphViewConfigSpec> = {
  layoutMode: 'force',
  sourceField: '',
  targetField: '',
  edgeLabelField: null,
  edgeWeightField: null,
  nodeCategoryField: null,
  nodeLabelField: null,
  nodeWeightField: null,
  focusNodeId: null,
  maxHops: 2,
  hiddenCategories: [],
  showEdgeLabels: true,
  directedEdges: true,
  drilldownTabs: [],
  activeDrilldownTabId: null,
  drilldownTarget: null,
};

/** Default Hierarchy configuration aligned with `HierarchyViewConfigSpec`. */
export const DEFAULT_HIERARCHY_CONFIG: Readonly<HierarchyViewConfigSpec> = {
  parentField: 'ParentID',
  nameField: 'Name',
  subtitleField: null,
  iconField: null,
  colorField: null,
  orientation: 'top-to-bottom',
  nodeStyle: 'card',
  initialExpandDepth: 0,
  focusRecordId: null,
  allowDragDropReparent: true,
  showSearch: true,
  nodeWidth: 220,
  nodeHeight: 84,
  siblingSpacing: 32,
  levelSpacing: 68,
  collapsedNodeIds: [],
};

function keysOf(obj: Readonly<Record<string, unknown>>): readonly string[] {
  return Object.keys(obj).sort((a, b) => a.localeCompare(b));
}

/** Authoritative parity registry covering all 13 built-in modalities in `@memberjunction/display-react`. */
export const DISPLAY_REACT_CATALOG: readonly DisplayReactWidgetDescriptor[] = [
  {
    Name: 'Calendar',
    ComponentName: 'CalendarDisplay',
    DriverClass: 'CalendarViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_CALENDAR_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_CALENDAR_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeCalendarEventMove',
      'OnAfterCalendarEventMove',
      'OnBeforeCalendarQuickCreate',
      'OnBeforeCalendarEventClick',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Cards',
    ComponentName: 'CardGallery',
    DriverClass: 'CardsViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_CARDS_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_CARDS_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeCardActivate',
      'OnAfterCardActivate',
      'OnBeforeCardSelect',
      'OnAfterCardSelect',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Chart',
    ComponentName: 'ChartDisplay',
    DriverClass: 'ChartViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_CHART_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_CHART_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeSeriesToggle',
      'OnBeforeChartSegmentClick',
      'OnAfterChartSegmentClick',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Cluster',
    ComponentName: 'ClusterScatter',
    DriverClass: 'ClusterViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_CLUSTER_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_CLUSTER_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeClusterPointSelect',
      'OnAfterClusterPointSelect',
      'OnBeforeClusterFilter',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Gantt',
    ComponentName: 'GanttChart',
    DriverClass: 'GanttViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_GANTT_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_GANTT_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeTaskReschedule',
      'OnAfterTaskReschedule',
      'OnBeforeTaskResize',
      'OnAfterTaskResize',
      'OnBeforeTaskProgressChange',
      'OnBeforeLinkCreate',
      'OnAfterLinkCreate',
      'OnBeforeLinkDelete',
      'OnAfterLinkDelete',
      'OnBeforeGanttRowToggle',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Graph',
    ComponentName: 'GraphDisplay',
    DriverClass: 'GraphViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_GRAPH_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_GRAPH_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeGraphNodeSelect',
      'OnAfterGraphNodeSelect',
      'OnBeforeGraphEdgeSelect',
      'OnBeforeGraphLayoutChange',
      'OnBeforeGraphHopChange',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Grid',
    ComponentName: 'DataGrid',
    DriverClass: 'GridViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_GRID_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_GRID_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeRowSelect',
      'OnAfterRowSelect',
      'OnBeforeRowActivate',
      'OnAfterRowActivate',
      'OnBeforeRowExpand',
      'OnAfterRowExpand',
      'OnBeforeCellEdit',
      'OnAfterCellEdit',
      'OnBeforeSortChange',
      'OnBeforeQuickAdd',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Hierarchy',
    ComponentName: 'HierarchyTree',
    DriverClass: 'HierarchyViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_HIERARCHY_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_HIERARCHY_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeNodeToggle',
      'OnAfterNodeToggle',
      'OnBeforeNodeSelect',
      'OnAfterNodeSelect',
      'OnBeforeNodeReparent',
      'OnAfterNodeReparent',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Kanban',
    ComponentName: 'KanbanBoard',
    DriverClass: 'KanbanViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_KANBAN_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_KANBAN_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeCardActivate',
      'OnAfterCardActivate',
      'OnBeforeCardMove',
      'OnAfterCardMove',
      'OnBeforeColumnToggle',
      'OnBeforeQuickAddCard',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Map',
    ComponentName: 'MapDisplay',
    DriverClass: 'MapViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_MAP_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_MAP_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeMapPointSelect',
      'OnAfterMapPointSelect',
      'OnBeforeBoundsChange',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Pivot',
    ComponentName: 'PivotTable',
    DriverClass: 'PivotViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_PIVOT_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_PIVOT_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforePivotRowToggle',
      'OnBeforePivotCellClick',
      'OnAfterPivotCellClick',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'TagCloud',
    ComponentName: 'WordCloud',
    DriverClass: 'TagCloudViewType',
    SupportsDrillDown: true,
    ConfigKeys: keysOf(DEFAULT_TAG_CLOUD_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_TAG_CLOUD_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeTagSelect',
      'OnAfterTagSelect',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
  {
    Name: 'Timeline',
    ComponentName: 'TimelineFeed',
    DriverClass: 'TimelineViewType',
    SupportsDrillDown: false,
    ConfigKeys: keysOf(DEFAULT_TIMELINE_CONFIG as Readonly<Record<string, unknown>>),
    DefaultConfig: DEFAULT_TIMELINE_CONFIG as Readonly<Record<string, unknown>>,
    EventNames: [
      ...COMMON_EVENTS,
      'OnBeforeTimelineItemClick',
      'OnAfterTimelineItemClick',
    ],
    HandleMethods: DISPLAY_WIDGET_HANDLE_METHODS,
  },
];
