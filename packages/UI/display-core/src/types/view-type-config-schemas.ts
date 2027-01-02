/**
 * Machine-readable configuration schemas and strict validator for all 13 built-in display ViewTypes.
 * Pure L0: zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { IDatasetSchema, IDataFieldSchema } from './dataset-schema.js';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  type BuiltInViewTypeDriverClass,
  type BuiltInViewTypeName,
  type CachedClusterLabelEntry,
  type ClusterLabelCache,
  type PivotAggregateOp,
  type PivotCellVisualization,
  type PivotColorScalePreset,
  type PivotColumnFormatRule,
  type PivotFormatApplyTo,
  type PivotIconSetPreset,
  type PivotNumberFormat,
  type PivotRangeBasis,
  type PivotSemanticTone,
  type PivotShowAs,
  type PivotValueRangeRule,
  type PivotViewValueConfigSpec,
} from './display-config.js';

/** Machine-readable property schema entry for AI agents, actions, and config panels. */
export interface ViewConfigPropertyDescriptor {
  Name: string;
  Type: 'string' | 'number' | 'boolean' | 'string[]' | 'number[]' | 'object' | 'object[]';
  Enum?: readonly string[];
  IsFieldReference?: boolean;
  Nullable?: boolean;
  Min?: number;
  Max?: number;
  Integer?: boolean;
  RecordValueEnum?: readonly string[];
  RecordKeyIsFieldReference?: boolean;
  Description: string;
}

/** Schema descriptor for a single built-in ViewType. */
export interface ViewTypeConfigSchemaDescriptor {
  ViewType: BuiltInViewTypeName;
  DriverClass: BuiltInViewTypeDriverClass;
  Summary: string;
  Properties: readonly ViewConfigPropertyDescriptor[];
}

/** Result returned by {@link ValidateTypedDisplayConfig}. */
export interface DisplayConfigValidationResult {
  Valid: boolean;
  ViewType: BuiltInViewTypeName;
  NormalizedConfig: Record<string, unknown>;
  Errors: string[];
  Warnings: string[];
  ReferencedFields: string[];
}

const ISO_CURRENCY_CODE_PATTERN = /^[A-Za-z]{3}$/;
const MAX_PIVOT_DECIMALS = 10; // Intl.NumberFormat / tabular readability upper bound
const VALID_PIVOT_OPS: ReadonlySet<string> = new Set(['sum', 'avg', 'count', 'count_distinct', 'min', 'max']);
const VALID_PIVOT_SHOW_AS: ReadonlySet<string> = new Set(['value', 'percent_of_row', 'percent_of_col', 'percent_of_total']);
const VALID_NUMBER_FORMATS: ReadonlySet<string> = new Set(['number', 'currency', 'percent', 'compact', 'integer']);
const VALID_CONDITIONAL_STYLES: ReadonlySet<string> = new Set(['badge', 'heatmap', 'progress_bar', 'sparkline', 'text_color']);
const VALID_CONDITIONAL_OPS: ReadonlySet<string> = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'between', 'is_blank']);
const VALID_CONDITIONAL_TONES: ReadonlySet<string> = new Set(['brand', 'success', 'warning', 'error', 'info', 'neutral']);
const VALID_PIVOT_SEMANTIC_TONES: ReadonlySet<string> = new Set([
  'brand', 'info', 'success', 'warning', 'danger', 'neutral',
  'accent-1', 'accent-2', 'accent-3', 'accent-4', 'accent-5',
]);
const VALID_PIVOT_COLOR_SCALES: ReadonlySet<string> = new Set([
  'brand', 'traffic-light', 'traffic-light-reverse', 'warm-heat', 'cool-blue', 'diverging', 'distinct-columns',
]);
const VALID_PIVOT_ICON_SETS: ReadonlySet<string> = new Set([
  'none', 'arrows', 'dots', 'stars', 'medals', 'check-warn-x',
]);
const VALID_PIVOT_RANGE_BASES: ReadonlySet<string> = new Set(['value', 'percent']);
const VALID_PIVOT_APPLY_TO: ReadonlySet<string> = new Set(['cell', 'bar', 'both']);

/** Complete catalog of machine-readable configuration schemas for all 13 built-in ViewTypes. */
export const VIEW_TYPE_CONFIG_SCHEMAS: Readonly<Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>> = {
  Grid: {
    ViewType: 'Grid',
    DriverClass: 'GridViewType',
    Summary: 'Tabular grid with column pinning, inline edit, quick-add row, conditional formatting, totals footer, and master-detail row expansion.',
    Properties: [
      { Name: 'density', Type: 'string', Enum: ['compact', 'comfortable', 'spacious'], Description: 'Row height density preset.' },
      { Name: 'showToolbar', Type: 'boolean', Description: 'Show grid action toolbar.' },
      { Name: 'showColumnFilters', Type: 'boolean', Description: 'Show AG Grid per-column header filter controls (default false).' },
      { Name: 'showPager', Type: 'boolean', Description: 'Show grid pagination controls.' },
      { Name: 'pageSize', Type: 'number', Min: 1, Max: 10_000, Integer: true, Description: 'Default page size.' },
      { Name: 'rowHeight', Type: 'number', Min: 16, Max: 500, Integer: true, Description: 'Explicit row height in pixels.' },
      { Name: 'showDensitySelector', Type: 'boolean', Description: 'Show row density toggle.' },
      { Name: 'allowCellFocus', Type: 'boolean', Description: 'Enable spreadsheet-style cell focus navigation.' },
      { Name: 'enableInlineEdit', Type: 'boolean', Description: 'Enable inline cell editing.' },
      { Name: 'enableQuickAddRow', Type: 'boolean', Description: 'Show inline + Quick-add row.' },
      { Name: 'selectionMode', Type: 'string', Enum: ['none', 'single', 'multi', 'checkbox'], Description: 'Row selection interaction mode.' },
      { Name: 'allowMultiSelect', Type: 'boolean', Description: 'Controls whether multi-row selection and the toolbar Select mode toggle are available.' },
      { Name: 'showBulkActionBar', Type: 'boolean', Description: 'Show floating bulk action bar.' },
      { Name: 'showTotalsFooter', Type: 'boolean', Description: 'Show sticky column totals footer.' },
      { Name: 'columnSummaries', Type: 'object', RecordKeyIsFieldReference: true, RecordValueEnum: ['none', 'count', 'sum', 'avg', 'min', 'max'], Description: 'Map of field -> summary operator.' },
      { Name: 'conditionalFormatRules', Type: 'object[]', Description: 'Conditional formatting rules.' },
      { Name: 'pinnedLeftFields', Type: 'string[]', IsFieldReference: true, Description: 'Left-pinned column field names.' },
      { Name: 'pinnedRightFields', Type: 'string[]', IsFieldReference: true, Description: 'Right-pinned column field names.' },
      { Name: 'masterDetail', Type: 'object', Description: 'Master-detail nested row expansion configuration slot.' },
    ],
  },
  Cards: {
    ViewType: 'Cards',
    DriverClass: 'CardsViewType',
    Summary: 'Responsive Magazine, Masonry, or Compact card gallery with role mapping and multi-select batch bar.',
    Properties: [
      { Name: 'layout', Type: 'string', Enum: ['magazine', 'masonry', 'compact'], Description: 'Card layout mode.' },
      { Name: 'coverField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Cover image/icon field.' },
      { Name: 'titleField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Primary card title field.' },
      { Name: 'subtitleField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Secondary subtitle field.' },
      { Name: 'descriptionField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Body summary field.' },
      { Name: 'metricField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'KPI metric field.' },
      { Name: 'metricFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Format for metricField.' },
      { Name: 'badgeField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Status/priority badge field.' },
      { Name: 'footerFields', Type: 'string[]', IsFieldReference: true, Description: 'Additional footer metadata fields.' },
      { Name: 'groupByField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Section grouping field.' },
      { Name: 'showQuickActions', Type: 'boolean', Description: 'Show hover quick-action buttons.' },
      { Name: 'enableMultiSelect', Type: 'boolean', Description: 'Enable multi-select checkboxes.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Kanban: {
    ViewType: 'Kanban',
    DriverClass: 'KanbanViewType',
    Summary: 'Drag-and-drop stage board with horizontal swimlanes, WIP limits, column summaries, collapsible rails, and inline quick-add.',
    Properties: [
      { Name: 'groupByField', Type: 'string', IsFieldReference: true, Description: 'Stage/status column field.' },
      { Name: 'swimlaneField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Horizontal swimlane field.' },
      { Name: 'summaryField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Numeric summary field.' },
      { Name: 'summaryOp', Type: 'string', Enum: ['sum', 'avg', 'min', 'max', 'count'], Description: 'Summary aggregation operator.' },
      { Name: 'summaryFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Summary number format.' },
      { Name: 'titleField', Type: 'string', IsFieldReference: true, Description: 'Card title field.' },
      { Name: 'subtitleField', Type: 'string', IsFieldReference: true, Description: 'Card subtitle field.' },
      { Name: 'badgeField', Type: 'string', IsFieldReference: true, Description: 'Card badge field.' },
      { Name: 'avatarField', Type: 'string', IsFieldReference: true, Description: 'Assignee avatar field.' },
      { Name: 'dueDateField', Type: 'string', IsFieldReference: true, Description: 'Due date field.' },
      { Name: 'priorityField', Type: 'string', IsFieldReference: true, Description: 'Priority field.' },
      { Name: 'progressField', Type: 'string', IsFieldReference: true, Description: 'Progress 0-100 field.' },
      { Name: 'sortByField', Type: 'string', IsFieldReference: true, Description: 'Within-column sort field.' },
      { Name: 'sortDirection', Type: 'string', Enum: ['asc', 'desc'], Description: 'Within-column sort direction.' },
      { Name: 'wipLimits', Type: 'object', Description: 'Map of ColumnKey -> WIP limit.' },
      { Name: 'columnOrder', Type: 'string[]', Description: 'Explicit ordered list of column keys.' },
      { Name: 'collapsedColumns', Type: 'string[]', Description: 'Collapsed column keys.' },
      { Name: 'collapsedSwimlanes', Type: 'string[]', Description: 'Collapsed swimlane keys.' },
      { Name: 'includeUnassignedColumn', Type: 'boolean', Description: 'Show Unassigned column.' },
      { Name: 'unassignedLabel', Type: 'string', Description: 'Display label for Unassigned column.' },
      { Name: 'enableQuickAdd', Type: 'boolean', Description: 'Enable inline + Add card action.' },
      { Name: 'allowCardDrag', Type: 'boolean', Description: 'Enable drag-and-drop card moves.' },
      { Name: 'compactMode', Type: 'boolean', Description: 'Render compact Kanban card density.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Chart: {
    ViewType: 'Chart',
    DriverClass: 'ChartViewType',
    Summary: 'Interactive analytical chart studio (Bar, Stacked Bar, H-Bar, Line, Area, Donut, Pie, Combo Bar+Line, Scatter w/ trendline).',
    Properties: [
      { Name: 'chartType', Type: 'string', Enum: ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'combo'], Description: 'Chart visualization type.' },
      { Name: 'categoryField', Type: 'string', IsFieldReference: true, Description: 'Primary X-axis/category field.' },
      { Name: 'valueField', Type: 'string', IsFieldReference: true, Description: 'Primary Y-axis numeric field.' },
      { Name: 'op', Type: 'string', Enum: ['count', 'sum', 'avg', 'min', 'max'], Description: 'Primary aggregation operator.' },
      { Name: 'secondaryValueField', Type: 'string', IsFieldReference: true, Description: 'Secondary combo line field.' },
      { Name: 'secondaryOp', Type: 'string', Enum: ['count', 'sum', 'avg', 'min', 'max'], Description: 'Secondary combo operator.' },
      { Name: 'secondaryLabel', Type: 'string', Description: 'Legacy secondary series label.' },
      { Name: 'secondarySeriesLabel', Type: 'string', Description: 'Secondary series display label.' },
      { Name: 'seriesField', Type: 'string', IsFieldReference: true, Description: 'Split/stack series field.' },
      { Name: 'dateBucket', Type: 'string', Enum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Temporal bucket granularity.' },
      { Name: 'sortBy', Type: 'string', Enum: ['category', 'value_desc', 'value_asc'], Description: 'Category sort order.' },
      { Name: 'maxCategories', Type: 'number', Nullable: true, Min: 1, Max: 100, Integer: true, Description: 'Max categories before overflow bucket.' },
      { Name: 'topN', Type: 'number', Nullable: true, Min: 1, Max: 100, Integer: true, Description: 'Top-N category limit.' },
      { Name: 'groupOther', Type: 'boolean', Description: 'Roll truncated categories into overflow bucket.' },
      { Name: 'groupOverflowLabel', Type: 'string', Description: 'Label for synthetic overflow bucket.' },
      { Name: 'stacked', Type: 'boolean', Description: 'Stack multi-series bars or areas.' },
      { Name: 'orientation', Type: 'string', Enum: ['vertical', 'horizontal'], Description: 'Bar orientation.' },
      { Name: 'showDataLabels', Type: 'boolean', Description: 'Render value labels on marks.' },
      { Name: 'showTrendline', Type: 'boolean', Description: 'Overlay OLS trendline on scatter plots.' },
      { Name: 'hiddenSeries', Type: 'string[]', Description: 'Series toggled off in legend.' },
      { Name: 'legendPosition', Type: 'string', Enum: ['top', 'right', 'bottom', 'hidden'], Description: 'Legend placement.' },
      { Name: 'valueFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Axis/tooltip number format.' },
      { Name: 'secondaryValueFormat', Type: 'string', Enum: [...VALID_NUMBER_FORMATS], Description: 'Secondary combo axis and tooltip number format.' },
      { Name: 'referenceLine', Type: 'object', Description: 'Combo benchmark with numeric value, optional label and left or right axis.' },
      { Name: 'showReferenceLine', Type: 'boolean', Description: 'Show the combo benchmark, defaulting to the mean primary value.' },
      { Name: 'showPeakCallouts', Type: 'boolean', Description: 'Label combo bar and line peaks when space permits.' },
      { Name: 'hideSummaryVisually', Type: 'boolean', Description: 'Keep the chart summary available to screen readers only.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab ID.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Drill-down split percentage.' },
      { Name: 'compactCardMode', Type: 'boolean', Description: 'Compact chrome layout.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Pivot: {
    ViewType: 'Pivot',
    DriverClass: 'PivotViewType',
    Summary: 'Multi-level cross-tabulation matrix with collapsible hierarchies, subtotals, % of Row/Col/Total, and heatmap/data bars.',
    Properties: [
      { Name: 'rowFields', Type: 'string[]', IsFieldReference: true, Description: 'Ordered row hierarchy dimension fields.' },
      { Name: 'columnFields', Type: 'string[]', IsFieldReference: true, Description: 'Ordered column hierarchy dimension fields.' },
      { Name: 'values', Type: 'object[]', Description: 'Metric specs: [{ field, op, label?, showAs?, format?, currencyCode?, decimals? }].' },
      { Name: 'blankLabel', Type: 'string', Description: 'Label for null/blank dimension values.' },
      { Name: 'showGrandTotals', Type: 'boolean', Description: 'Show Grand Total row and column.' },
      { Name: 'showSubtotals', Type: 'boolean', Description: 'Show parent group subtotal rows.' },
      { Name: 'hideEmptyRows', Type: 'boolean', Description: 'Omit leaf rows without metric values.' },
      { Name: 'hideToolbarTitle', Type: 'boolean', Description: 'Suppress the toolbar title in embedded pivot tables.' },
      { Name: 'cellVisualization', Type: 'string', Enum: ['none', 'heatmap', 'databars'], Description: 'Cell conditional visualization mode.' },
      { Name: 'colorScale', Type: 'string', Enum: ['brand', 'traffic-light', 'traffic-light-reverse', 'warm-heat', 'cool-blue', 'diverging', 'distinct-columns'], Description: 'Semantic color scale preset for heatmap cells and data bars.' },
      { Name: 'colorByColumn', Type: 'boolean', Description: 'Assigns distinct harmonious semantic tones per pivot column group.' },
      { Name: 'iconSet', Type: 'string', Enum: ['none', 'arrows', 'dots', 'stars', 'medals', 'check-warn-x'], Description: 'Built-in semantic icon set rendered alongside cell values.' },
      { Name: 'iconPosition', Type: 'string', Enum: ['start', 'end'], Description: 'Horizontal placement of conditional formatting icons within cells.' },
      { Name: 'valueRanges', Type: 'object[]', Description: 'Declarative value-range rules: [{ min?, max?, basis?, tone, icon?, label?, applyTo? }].' },
      { Name: 'columnRules', Type: 'object[]', Description: 'Per-column or per-measure formatting overrides: [{ columnKey?, metricField?, tone?, colorScale?, iconSet?, valueRanges? }].' },
      { Name: 'dateBuckets', Type: 'object', RecordKeyIsFieldReference: true, RecordValueEnum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Map of date field -> bucket granularity.' },
      { Name: 'collapsedRowKeys', Type: 'string[]', Description: 'Collapsed row keys.' },
      { Name: 'collapsedColumnKeys', Type: 'string[]', Description: 'Collapsed column keys.' },
      { Name: 'sortDirection', Type: 'string', Enum: ['asc', 'desc'], Description: 'Sibling row sort direction.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab ID.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Drill-down split percentage.' },
      { Name: 'compactCardMode', Type: 'boolean', Description: 'Compact chrome layout.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Timeline: {
    ViewType: 'Timeline',
    DriverClass: 'TimelineViewType',
    Summary: 'Chronological activity feed or legacy swimlane timeline schedule.',
    Properties: [
      { Name: 'layoutMode', Type: 'string', Enum: ['feed', 'gantt'], Description: 'Chronological feed vs legacy Gantt mode.' },
      { Name: 'dateFieldName', Type: 'string', IsFieldReference: true, Description: 'Start/event date field.' },
      { Name: 'endDateFieldName', Type: 'string', IsFieldReference: true, Description: 'Optional end date field.' },
      { Name: 'swimlaneField', Type: 'string', IsFieldReference: true, Description: 'Optional swimlane grouping field.' },
      { Name: 'colorByField', Type: 'string', IsFieldReference: true, Description: 'Categorical color field.' },
      { Name: 'progressField', Type: 'string', IsFieldReference: true, Description: 'Completion percentage field.' },
      { Name: 'segmentGrouping', Type: 'string', Enum: ['none', 'day', 'week', 'month', 'quarter', 'year'], Description: 'Feed segment grouping.' },
      { Name: 'zoomLevel', Type: 'string', Enum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Zoom granularity.' },
      { Name: 'orientation', Type: 'string', Enum: ['vertical', 'horizontal'], Description: 'Feed orientation.' },
      { Name: 'sortOrder', Type: 'string', Enum: ['asc', 'desc'], Description: 'Chronological sort order.' },
      { Name: 'allowDragReschedule', Type: 'boolean', Description: 'Allow drag-to-reschedule.' },
      { Name: 'showTodayMarker', Type: 'boolean', Description: 'Show vertical Today marker line.' },
    ],
  },
  Gantt: {
    ViewType: 'Gantt',
    DriverClass: 'GanttViewType',
    Summary: 'Pure MJ-owned deterministic CPM Gantt chart with FS/SS/FF/SF links, cascade auto-scheduling, working calendars, WBS rollups, baseline variance, milestones, and resource load.',
    Properties: [
      { Name: 'startDateField', Type: 'string', IsFieldReference: true, Description: 'Task start date field.' },
      { Name: 'endDateField', Type: 'string', IsFieldReference: true, Description: 'Task end date field.' },
      { Name: 'baselineStartField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Planned baseline start date field.' },
      { Name: 'baselineEndField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Planned baseline end date field.' },
      { Name: 'titleField', Type: 'string', IsFieldReference: true, Description: 'Task title field.' },
      { Name: 'parentField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'WBS parent task key field.' },
      { Name: 'dependencyField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Dependency links field.' },
      { Name: 'swimlaneField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Optional swimlane grouping field.' },
      { Name: 'assigneeField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Assignee field for resource load.' },
      { Name: 'statusField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Status pill field.' },
      { Name: 'progressField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Percent complete field.' },
      { Name: 'effortField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Effort/hours field.' },
      { Name: 'colorByField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Categorical bar color field.' },
      { Name: 'zoomLevel', Type: 'string', Enum: ['hour', 'day', 'week', 'month', 'quarter', 'year', 'fit_all'], Description: 'Gantt viewport zoom granularity.' },
      { Name: 'showCriticalPath', Type: 'boolean', Description: 'Highlight critical path tasks and edges.' },
      { Name: 'showBaselines', Type: 'boolean', Description: 'Render planned baseline ghost bars and variance.' },
      { Name: 'showDependencies', Type: 'boolean', Description: 'Render FS/SS/FF/SF dependency connectors.' },
      { Name: 'showTodayMarker', Type: 'boolean', Description: 'Render live Today marker line.' },
      { Name: 'showResourceLoad', Type: 'boolean', Description: 'Render assignee load/over-allocation strip.' },
      { Name: 'autoSchedule', Type: 'boolean', Description: 'Enable cascade auto-scheduling across dependencies.' },
      { Name: 'allowDragReschedule', Type: 'boolean', Description: 'Enable drag-to-reschedule.' },
      { Name: 'allowDragResize', Type: 'boolean', Description: 'Enable start/end edge drag resize.' },
      { Name: 'allowLinkEditing', Type: 'boolean', Description: 'Enable interactive dependency linking.' },
      { Name: 'splitPaneWidthPx', Type: 'number', Min: 120, Max: 1200, Integer: true, Description: 'Left WBS table pane width in pixels.' },
      { Name: 'workingDays', Type: 'number[]', Description: 'Working weekdays (0=Sun..6=Sat, default Mon-Fri).' },
      { Name: 'holidays', Type: 'string[]', Description: 'ISO YYYY-MM-DD holiday dates excluded from working time.' },
      { Name: 'collapsedTaskIds', Type: 'string[]', Description: 'Collapsed WBS summary task IDs.' },
      { Name: 'leftColumns', Type: 'string[]', IsFieldReference: true, Description: 'Columns displayed in the left WBS pane.' },
    ],
  },
  Calendar: {
    ViewType: 'Calendar',
    DriverClass: 'CalendarViewType',
    Summary: 'Month, Week, Day, and Agenda calendar with multi-day span bars, drag-to-reschedule, and quick-create.',
    Properties: [
      { Name: 'startFieldName', Type: 'string', IsFieldReference: true, Description: 'Start date/datetime field.' },
      { Name: 'endFieldName', Type: 'string', IsFieldReference: true, Description: 'Optional end date/datetime field.' },
      { Name: 'mode', Type: 'string', Enum: ['month', 'week', 'day', 'agenda'], Description: 'Calendar layout mode.' },
      { Name: 'colorByField', Type: 'string', IsFieldReference: true, Description: 'Categorical pill color field.' },
      { Name: 'titleField', Type: 'string', IsFieldReference: true, Description: 'Event pill display label field.' },
      { Name: 'showMiniMonth', Type: 'boolean', Description: 'Show collapsible mini-month navigator.' },
      { Name: 'allowDragReschedule', Type: 'boolean', Description: 'Enable drag-to-reschedule.' },
      { Name: 'enableQuickCreate', Type: 'boolean', Description: 'Allow empty-slot quick-create.' },
      { Name: 'maxEventsPerDayCell', Type: 'number', Min: 1, Max: 50, Integer: true, Description: 'Max visible lanes per month cell.' },
    ],
  },
  Map: {
    ViewType: 'Map',
    DriverClass: 'MapViewType',
    Summary: 'Geospatial map supporting Points, Marker Clusters, Choropleth regions, Heatmap, and spatial bounds filtering.',
    Properties: [
      { Name: 'renderMode', Type: 'string', Enum: ['point', 'cluster', 'choropleth', 'heatmap'], Description: 'Spatial layer mode.' },
      { Name: 'colorByField', Type: 'string', IsFieldReference: true, Description: 'Categorical marker color field.' },
      { Name: 'labelField', Type: 'string', IsFieldReference: true, Description: 'Pin title field.' },
      { Name: 'metricField', Type: 'string', IsFieldReference: true, Description: 'Choropleth/heatmap metric field.' },
      { Name: 'latitudeField', Type: 'string', IsFieldReference: true, Description: 'Latitude field override.' },
      { Name: 'longitudeField', Type: 'string', IsFieldReference: true, Description: 'Longitude field override.' },
      { Name: 'regionField', Type: 'string', IsFieldReference: true, Description: 'Region/country field for choropleth.' },
      { Name: 'clusterEnabled', Type: 'boolean', Description: 'Enable point clustering.' },
      { Name: 'showUnmappedIndicator', Type: 'boolean', Description: 'Show geocoding health pill.' },
      { Name: 'spatialBoundsFilter', Type: 'object', Nullable: true, Description: 'Bounding box filter.' },
      { Name: 'displayState', Type: 'object', Description: 'Viewport and layer display state.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Cluster: {
    ViewType: 'Cluster',
    DriverClass: 'ClusterViewType',
    Summary: 'Semantic embedding scatter with convex hulls, outlier callouts, k-NN similarity, and cached labels.',
    Properties: [
      { Name: 'algorithm', Type: 'string', Enum: ['kmeans', 'dbscan'], Description: 'Clustering algorithm.' },
      { Name: 'k', Type: 'number', Min: 2, Max: 20, Integer: true, Description: 'Cluster count for K-Means.' },
      { Name: 'dimensions', Type: 'number', Min: 2, Max: 3, Integer: true, Description: 'Projection dimensions (2 or 3).' },
      { Name: 'colorBy', Type: 'string', Enum: ['cluster', 'entity'], Description: 'Point color grouping.' },
      { Name: 'maxRecords', Type: 'number', Min: 1, Max: 100_000, Integer: true, Description: 'Max records fetched for clustering.' },
      { Name: 'nameClusters', Type: 'boolean', Description: 'Generate semantic cluster labels.' },
      { Name: 'showConvexHulls', Type: 'boolean', Description: 'Overlay convex hull polygons.' },
      { Name: 'showOutlierCallouts', Type: 'boolean', Description: 'Highlight 2-sigma outliers.' },
      { Name: 'showSemanticLabels', Type: 'boolean', Description: 'Render floating cluster badges.' },
      { Name: 'cachedLabels', Type: 'object', Nullable: true, Description: 'Cached cluster labels keyed by membership fingerprint.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  TagCloud: {
    ViewType: 'TagCloud',
    DriverClass: 'TagCloudViewType',
    Summary: 'Weighted interactive tag/word cloud extracted from delimited fields or tagged-item links.',
    Properties: [
      { Name: 'sourceMode', Type: 'string', Enum: ['field', 'tagged_items'], Description: 'Tag source mode.' },
      { Name: 'fieldName', Type: 'string', IsFieldReference: true, Description: 'Text/enum/tag field to tokenize.' },
      { Name: 'weightField', Type: 'string', IsFieldReference: true, Description: 'Optional numeric weight field.' },
      { Name: 'weightOp', Type: 'string', Enum: ['count', 'sum', 'avg'], Description: 'Tag sizing aggregation.' },
      { Name: 'maxTags', Type: 'number', Min: 1, Max: 500, Integer: true, Description: 'Maximum rendered tags.' },
      { Name: 'minFrequency', Type: 'number', Min: 1, Max: 100_000, Integer: true, Description: 'Minimum frequency threshold.' },
      { Name: 'colorScheme', Type: 'string', Enum: ['brand', 'categorical', 'sequential'], Description: 'Color palette preset.' },
      { Name: 'splitDelimiters', Type: 'string', Description: 'Characters used to split multi-tag strings.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab ID.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Drill-down split percentage.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Graph: {
    ViewType: 'Graph',
    DriverClass: 'GraphViewType',
    Summary: 'Deterministic network graph supporting force-directed, circular, hierarchy, and grid layouts with N-hop neighborhood filtering.',
    Properties: [
      { Name: 'layoutMode', Type: 'string', Enum: ['force', 'circular', 'hierarchy', 'grid'], Description: 'Network layout algorithm.' },
      { Name: 'sourceField', Type: 'string', IsFieldReference: true, Description: 'Edge source node key field.' },
      { Name: 'targetField', Type: 'string', IsFieldReference: true, Description: 'Edge target node key field.' },
      { Name: 'edgeLabelField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Edge relationship label field.' },
      { Name: 'edgeWeightField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Edge weight field.' },
      { Name: 'nodeCategoryField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Node category legend field.' },
      { Name: 'nodeLabelField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Node display label field.' },
      { Name: 'nodeWeightField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Node radius weighting field.' },
      { Name: 'focusNodeId', Type: 'string', Nullable: true, Description: 'Focal center node ID for N-hop filtering.' },
      { Name: 'maxHops', Type: 'number', Min: 1, Max: 10, Integer: true, Description: 'Maximum neighborhood hop radius.' },
      { Name: 'hiddenCategories', Type: 'string[]', Description: 'Categories hidden via legend toggle.' },
      { Name: 'showEdgeLabels', Type: 'boolean', Description: 'Show relationship labels on edges.' },
      { Name: 'directedEdges', Type: 'boolean', Description: 'Render directional arrowheads on edges.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab ID.' },
      { Name: 'drilldownTarget', Type: 'object', Nullable: true, Description: 'Optional target-bound related view or parameterized query rendered inside drill-down tabs.' },
    ],
  },
  Hierarchy: {
    ViewType: 'Hierarchy',
    DriverClass: 'HierarchyViewType',
    Summary: 'Deterministic tree layout supporting top-down org chart, left-to-right taxonomy, compact radial, path search, ancestor expansion, and cycle guards.',
    Properties: [
      { Name: 'parentField', Type: 'string', IsFieldReference: true, Description: 'Self-referencing parent key field.' },
      { Name: 'nameField', Type: 'string', IsFieldReference: true, Description: 'Primary node title field.' },
      { Name: 'subtitleField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Secondary node subtitle field.' },
      { Name: 'iconField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Node icon class field.' },
      { Name: 'colorField', Type: 'string', IsFieldReference: true, Nullable: true, Description: 'Node accent color token field.' },
      { Name: 'orientation', Type: 'string', Enum: ['top-to-bottom', 'left-to-right', 'radial'], Description: 'Tree layout orientation.' },
      { Name: 'nodeStyle', Type: 'string', Enum: ['card', 'compact'], Description: 'Node card density style.' },
      { Name: 'initialExpandDepth', Type: 'number', Min: 0, Max: 20, Integer: true, Description: 'Initial expanded depth (0 = expand all).' },
      { Name: 'focusRecordId', Type: 'string', Nullable: true, Description: 'Subtree focus root node ID.' },
      { Name: 'allowDragDropReparent', Type: 'boolean', Description: 'Enable cancelable drag-to-reparent.' },
      { Name: 'showSearch', Type: 'boolean', Description: 'Show interactive path search bar.' },
      { Name: 'nodeWidth', Type: 'number', Min: 60, Max: 600, Integer: true, Description: 'Node card width in pixels.' },
      { Name: 'nodeHeight', Type: 'number', Min: 28, Max: 300, Integer: true, Description: 'Node card height in pixels.' },
      { Name: 'siblingSpacing', Type: 'number', Min: 4, Max: 240, Integer: true, Description: 'Spacing between sibling nodes in pixels.' },
      { Name: 'levelSpacing', Type: 'number', Min: 16, Max: 360, Integer: true, Description: 'Spacing between depth levels in pixels.' },
      { Name: 'collapsedNodeIds', Type: 'string[]', Description: 'Collapsed node IDs.' },
    ],
  },
};

/** Returns `true` when `code` is a valid 3-letter ISO 4217 currency code accepted by `Intl.NumberFormat`. */
export function IsValidIsoCurrencyCode(code: unknown): code is string {
  if (typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (!ISO_CURRENCY_CODE_PATTERN.test(trimmed)) return false;
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: trimmed.toUpperCase() });
    return true;
  } catch {
    return false;
  }
}

/** Creates a reusable currency formatter falling back to USD or plain localized formatting. */
export function CreateCurrencyFormatter(
  currencyCode?: string | null,
  fallbackLocale: string = 'en-US',
  maximumFractionDigits?: number,
): ((value: number) => string) | undefined {
  const resolvedCode = IsValidIsoCurrencyCode(currencyCode) ? currencyCode.trim().toUpperCase() : 'USD';
  try {
    const options: Intl.NumberFormatOptions = {
      style: 'currency',
      currency: resolvedCode,
      ...(typeof maximumFractionDigits === 'number' && Number.isFinite(maximumFractionDigits)
        ? { maximumFractionDigits: Math.max(0, Math.min(20, Math.floor(maximumFractionDigits))) }
        : {}),
    };
    const formatter = new Intl.NumberFormat(fallbackLocale, options);
    return (value: number) => {
      try {
        return formatter.format(value);
      } catch {
        return value.toLocaleString(fallbackLocale);
      }
    };
  } catch {
    return undefined;
  }
}

/** Safely formats a number as currency, falling back to USD or plain localized formatting. */
export function SafeFormatCurrency(
  value: number,
  currencyCode?: string | null,
  fallbackLocale: string = 'en-US',
  maximumFractionDigits?: number,
): string {
  if (!Number.isFinite(value)) return '—';
  const formatter = CreateCurrencyFormatter(currencyCode, fallbackLocale, maximumFractionDigits);
  return formatter ? formatter(value) : value.toLocaleString(fallbackLocale);
}

/** Normalizes a case-insensitive ViewType name or DriverClass into one of the 13 built-in names. */
export function NormalizeBuiltInViewTypeName(raw: string | null | undefined): BuiltInViewTypeName | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  switch (trimmed) {
    case 'grid':
    case 'gridviewtype':
    case 'table':
      return 'Grid';
    case 'cards':
    case 'card':
    case 'cardsviewtype':
      return 'Cards';
    case 'kanban':
    case 'board':
    case 'kanbanviewtype':
      return 'Kanban';
    case 'chart':
    case 'charts':
    case 'chartviewtype':
      return 'Chart';
    case 'pivot':
    case 'pivottable':
    case 'crosstab':
    case 'pivotviewtype':
      return 'Pivot';
    case 'timeline':
    case 'timelineviewtype':
      return 'Timeline';
    case 'gantt':
    case 'ganttviewtype':
      return 'Gantt';
    case 'calendar':
    case 'calendarviewtype':
      return 'Calendar';
    case 'map':
    case 'geomap':
    case 'mapviewtype':
      return 'Map';
    case 'cluster':
    case 'clusters':
    case 'clustering':
    case 'clusterviewtype':
      return 'Cluster';
    case 'tagcloud':
    case 'wordcloud':
    case 'tags':
    case 'tagcloudviewtype':
      return 'TagCloud';
    case 'graph':
    case 'network':
    case 'graphviewtype':
      return 'Graph';
    case 'hierarchy':
    case 'tree':
    case 'orgchart':
    case 'hierarchyviewtype':
      return 'Hierarchy';
    default:
      return null;
  }
}

/** Normalizes Pivot cell visualization mode, supporting legacy `heatmapMode`. */
export function NormalizePivotCellVisualization(
  config: Record<string, unknown> | null | undefined,
): PivotCellVisualization {
  if (!config || typeof config !== 'object') return 'none';
  const raw = config['cellVisualization'] ?? config['heatmapMode'];
  if (typeof raw !== 'string') return 'none';
  switch (raw.trim().toLowerCase()) {
    case 'heatmap':
      return 'heatmap';
    case 'databars':
    case 'data_bars':
      return 'databars';
    default:
      return 'none';
  }
}

/**
 * Strictly validates a view-type configuration object against {@link VIEW_TYPE_CONFIG_SCHEMAS}
 * for all 13 built-in ViewTypes, checking enum constraints, numeric bounds, and optional schema field references.
 */
export function ValidateTypedDisplayConfig(
  viewTypeInput: BuiltInViewTypeName | string,
  rawConfig: Record<string, unknown> | null | undefined,
  schema?: IDatasetSchema | null,
  deniedFields?: ReadonlySet<string> | null,
): DisplayConfigValidationResult {
  const canonicalType = NormalizeBuiltInViewTypeName(viewTypeInput);
  if (!canonicalType) {
    return {
      Valid: false,
      ViewType: 'Grid',
      NormalizedConfig: {},
      Errors: [`Unsupported view type '${viewTypeInput}'. Valid built-in types: ${BUILT_IN_VIEW_TYPE_NAMES.join(', ')}.`],
      Warnings: [],
      ReferencedFields: [],
    };
  }
  if (rawConfig === null || rawConfig === undefined) {
    return { Valid: true, ViewType: canonicalType, NormalizedConfig: {}, Errors: [], Warnings: [], ReferencedFields: [] };
  }
  if (typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    return {
      Valid: false,
      ViewType: canonicalType,
      NormalizedConfig: {},
      Errors: [`${canonicalType} configuration must be a plain JSON object.`],
      Warnings: [],
      ReferencedFields: [],
    };
  }

  const descriptorMap = new Map(VIEW_TYPE_CONFIG_SCHEMAS[canonicalType].Properties.map((p) => [p.Name.toLowerCase(), p]));
  const fieldLookup = buildFieldLookup(schema);
  const deniedSet = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
  const errors: string[] = [];
  const warnings: string[] = [];
  const referencedFields: string[] = [];
  const normalized: Record<string, unknown> = {};
  const hasExplicitCellViz = Object.keys(rawConfig).some((k) => k.toLowerCase() === 'cellvisualization');

  for (const [rawKey, value] of Object.entries(rawConfig)) {
    if (value === undefined) continue;
    if (canonicalType === 'Pivot' && rawKey.toLowerCase() === 'heatmapmode') {
      validateLegacyHeatmapMode(value, hasExplicitCellViz, normalized, errors, warnings);
      continue;
    }
    if (rawKey.toLowerCase() === 'currencycode') {
      if (!IsValidIsoCurrencyCode(value)) {
        errors.push(`${canonicalType}.currencyCode must be a valid 3-letter ISO 4217 currency code.`);
      } else {
        normalized['currencyCode'] = value.trim().toUpperCase();
      }
      continue;
    }
    const prop = descriptorMap.get(rawKey.toLowerCase());
    if (!prop) {
      normalized[rawKey] = value;
      continue;
    }
    validateProperty(canonicalType, prop, value, fieldLookup, deniedSet, schema, normalized, errors, referencedFields);
  }

  return {
    Valid: errors.length === 0,
    ViewType: canonicalType,
    NormalizedConfig: normalized,
    Errors: errors,
    Warnings: warnings,
    ReferencedFields: Array.from(new Set(referencedFields)),
  };
}

function buildFieldLookup(schema?: IDatasetSchema | null): Map<string, IDataFieldSchema> {
  const map = new Map<string, IDataFieldSchema>();
  for (const field of schema?.Fields ?? []) {
    map.set(field.Name.trim().toLowerCase(), field);
  }
  return map;
}

function validateLegacyHeatmapMode(
  value: unknown,
  hasExplicitCellViz: boolean,
  normalized: Record<string, unknown>,
  errors: string[],
  warnings: string[],
): void {
  if (typeof value !== 'string') {
    errors.push('Pivot.heatmapMode must be a string.');
    return;
  }
  const lowered = value.trim().toLowerCase();
  const mapped: PivotCellVisualization | null =
    lowered === 'none' ? 'none' : lowered === 'heatmap' ? 'heatmap' : lowered === 'data_bars' || lowered === 'databars' ? 'databars' : null;
  if (!mapped) {
    errors.push(`Pivot.heatmapMode received invalid value '${value}'.`);
    return;
  }
  warnings.push(`Pivot.heatmapMode is deprecated; normalized to canonical cellVisualization='${mapped}'.`);
  if (!hasExplicitCellViz) {
    normalized['cellVisualization'] = mapped;
  }
}

function validateProperty(
  viewType: BuiltInViewTypeName,
  prop: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[],
): void {
  const key = prop.Name;
  if (value === null) {
    if (prop.Nullable) normalized[key] = null;
    else errors.push(`${viewType}.${key} cannot be null.`);
    return;
  }
  switch (prop.Type) {
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${viewType}.${key} must be a boolean.`);
      else normalized[key] = value;
      return;
    case 'number':
      validateNumberProp(viewType, prop, value, normalized, errors);
      return;
    case 'string':
      validateStringProp(viewType, prop, value, fieldLookup, deniedSet, schema, normalized, errors, referencedFields);
      return;
    case 'string[]':
      validateStringArrayProp(viewType, prop, value, fieldLookup, deniedSet, schema, normalized, errors, referencedFields);
      return;
    case 'number[]':
      validateNumberArrayProp(viewType, key, value, normalized, errors);
      return;
    case 'object':
      validateObjectProp(viewType, prop, value, fieldLookup, deniedSet, schema, normalized, errors, referencedFields);
      return;
    case 'object[]':
      validateObjectArrayProp(viewType, key, value, fieldLookup, deniedSet, schema, normalized, errors, referencedFields);
      return;
  }
}

function validateNumberProp(
  viewType: BuiltInViewTypeName,
  prop: ViewConfigPropertyDescriptor,
  value: unknown,
  normalized: Record<string, unknown>,
  errors: string[],
): void {
  const key = prop.Name;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${viewType}.${key} must be a finite number.`);
    return;
  }
  if (prop.Integer && !Number.isInteger(value)) {
    errors.push(`${viewType}.${key} must be an integer.`);
    return;
  }
  if (prop.Min !== undefined && value < prop.Min) {
    errors.push(`${viewType}.${key} must be >= ${prop.Min}.`);
    return;
  }
  if (prop.Max !== undefined && value > prop.Max) {
    errors.push(`${viewType}.${key} must be <= ${prop.Max}.`);
    return;
  }
  normalized[key] = value;
}

function validateNumberArrayProp(
  viewType: BuiltInViewTypeName,
  key: string,
  value: unknown,
  normalized: Record<string, unknown>,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${viewType}.${key} must be an array of numbers.`);
    return;
  }
  const clean: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      errors.push(`${viewType}.${key}[${i}] must be a finite number.`);
      continue;
    }
    clean.push(entry);
  }
  normalized[key] = clean;
}

function validateStringProp(
  viewType: BuiltInViewTypeName,
  prop: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[],
): void {
  const key = prop.Name;
  if (typeof value !== 'string') {
    errors.push(`${viewType}.${key} must be a string.`);
    return;
  }
  if (prop.Enum) {
    const matched = prop.Enum.find((e) => e.toLowerCase() === value.trim().toLowerCase());
    if (!matched) {
      errors.push(`${viewType}.${key} received invalid value '${value}'. Expected one of: ${prop.Enum.join(', ')}.`);
      return;
    }
    normalized[key] = matched;
    return;
  }
  if (prop.IsFieldReference) {
    const resolved = validateSingleFieldRef(key, value, viewType, fieldLookup, deniedSet, schema, errors);
    if (resolved) {
      referencedFields.push(resolved);
      normalized[key] = resolved;
    }
    return;
  }
  normalized[key] = value;
}

function validateStringArrayProp(
  viewType: BuiltInViewTypeName,
  prop: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[],
): void {
  const key = prop.Name;
  if (!Array.isArray(value)) {
    errors.push(`${viewType}.${key} must be an array of strings.`);
    return;
  }
  const cleanList: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (typeof entry !== 'string' || !entry.trim()) {
      errors.push(`${viewType}.${key}[${i}] must be a non-empty string.`);
      continue;
    }
    const trimmed = entry.trim();
    if (prop.IsFieldReference) {
      const resolved = validateSingleFieldRef(key, trimmed, viewType, fieldLookup, deniedSet, schema, errors);
      if (resolved) {
        referencedFields.push(resolved);
        cleanList.push(resolved);
      }
    } else {
      cleanList.push(trimmed);
    }
  }
  normalized[key] = cleanList;
}

function validateObjectProp(
  viewType: BuiltInViewTypeName,
  prop: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[],
): void {
  const key = prop.Name;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${viewType}.${key} must be a plain object.`);
    return;
  }
  const recordVal = value as Record<string, unknown>;
  if (viewType === 'Chart' && key === 'referenceLine') {
    const { value: benchmark, label, axis } = recordVal;
    if (typeof benchmark !== 'number' || !Number.isFinite(benchmark) ||
        (label !== undefined && typeof label !== 'string') ||
        (axis !== undefined && axis !== 'left' && axis !== 'right')) {
      errors.push('Chart.referenceLine requires a finite value, optional string label and optional left or right axis.');
    } else {
      normalized[key] = recordVal;
    }
    return;
  }
  if (viewType === 'Kanban' && key === 'wipLimits') {
    const cleanLimits: Record<string, number> = {};
    for (const [colKey, limitVal] of Object.entries(recordVal)) {
      const num = typeof limitVal === 'number' ? limitVal : typeof limitVal === 'string' && limitVal.trim() ? Number(limitVal) : NaN;
      if (!Number.isFinite(num) || num < 0) {
        errors.push(`Kanban.wipLimits['${colKey}'] must be a non-negative number.`);
      } else {
        cleanLimits[colKey] = Math.floor(num);
      }
    }
    normalized[key] = cleanLimits;
    return;
  }
  if (viewType === 'Cluster' && key === 'cachedLabels') {
    const cleanCache = validateClusterLabelCache(recordVal, errors);
    if (cleanCache) normalized[key] = cleanCache;
    return;
  }
  if (prop.RecordKeyIsFieldReference || prop.RecordValueEnum) {
    const cleanMap: Record<string, unknown> = {};
    for (const [entryKey, entryVal] of Object.entries(recordVal)) {
      let resolvedKey = entryKey;
      if (prop.RecordKeyIsFieldReference) {
        const checked = validateSingleFieldRef(`${key}['${entryKey}']`, entryKey, viewType, fieldLookup, deniedSet, schema, errors);
        if (!checked) continue;
        referencedFields.push(checked);
        resolvedKey = checked;
      }
      if (prop.RecordValueEnum) {
        const matched = typeof entryVal === 'string'
          ? prop.RecordValueEnum.find((e) => e.toLowerCase() === entryVal.trim().toLowerCase())
          : undefined;
        if (!matched) {
          errors.push(`${viewType}.${key}['${entryKey}'] must be one of: ${prop.RecordValueEnum.join(', ')}.`);
          continue;
        }
        cleanMap[resolvedKey] = matched;
      } else {
        cleanMap[resolvedKey] = entryVal;
      }
    }
    normalized[key] = cleanMap;
    return;
  }
  normalized[key] = value;
}

function validateObjectArrayProp(
  viewType: BuiltInViewTypeName,
  key: string,
  value: unknown,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${viewType}.${key} must be an array of objects.`);
    return;
  }
  if (viewType === 'Pivot' && key === 'values') {
    normalized[key] = validatePivotValues(value, fieldLookup, deniedSet, schema, errors, referencedFields);
    return;
  }
  if (viewType === 'Pivot' && key === 'valueRanges') {
    normalized[key] = validatePivotValueRanges(value, 'Pivot.valueRanges', errors);
    return;
  }
  if (viewType === 'Pivot' && key === 'columnRules') {
    normalized[key] = validatePivotColumnRules(value, errors);
    return;
  }
  if (viewType === 'Grid' && key === 'conditionalFormatRules') {
    validateConditionalRules(value, fieldLookup, deniedSet, schema, errors, referencedFields);
    normalized[key] = value;
    return;
  }
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${viewType}.${key}[${i}] must be a plain object.`);
    }
  }
  normalized[key] = value;
}

function validateSingleFieldRef(
  propName: string,
  rawFieldName: string,
  viewType: BuiltInViewTypeName,
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  errors: string[],
): string | null {
  const trimmed = rawFieldName.trim();
  if (!trimmed) {
    errors.push(`${viewType}.${propName} must be a non-empty field name.`);
    return null;
  }
  if (trimmed === '*') return '*';
  const lowered = trimmed.toLowerCase();
  if (deniedSet.has(lowered)) {
    errors.push(`${viewType}.${propName} references restricted field '${trimmed}'.`);
    return null;
  }
  if (schema && fieldLookup.size > 0) {
    const matched = fieldLookup.get(lowered);
    if (!matched) {
      errors.push(`${viewType}.${propName} references unknown field '${trimmed}' on dataset '${schema.Name}'.`);
      return null;
    }
    return matched.Name;
  }
  return trimmed;
}

function validatePivotValues(
  rawValues: readonly unknown[],
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  errors: string[],
  referencedFields: string[],
): PivotViewValueConfigSpec[] {
  const out: PivotViewValueConfigSpec[] = [];
  rawValues.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`Pivot.values[${idx}] must be an object with { field, op }.`);
      return;
    }
    const rec = item as Record<string, unknown>;
    const rawOp = typeof rec['op'] === 'string' ? rec['op'].trim().toLowerCase() : 'count';
    if (!VALID_PIVOT_OPS.has(rawOp)) {
      errors.push(`Pivot.values[${idx}].op '${rawOp}' is invalid.`);
      return;
    }
    const rawField = typeof rec['field'] === 'string' ? rec['field'].trim() : '';
    if (!rawField && rawOp !== 'count') {
      errors.push(`Pivot.values[${idx}].field is required for op '${rawOp}'.`);
      return;
    }
    const resolvedField = validateSingleFieldRef(`values[${idx}].field`, rawField || '*', 'Pivot', fieldLookup, deniedSet, schema, errors);
    if (!resolvedField) return;
    if (resolvedField !== '*') referencedFields.push(resolvedField);

    const spec: PivotViewValueConfigSpec = { field: resolvedField, op: rawOp as PivotAggregateOp };
    if (typeof rec['label'] === 'string' && rec['label'].trim()) spec.label = rec['label'].trim();
    if (typeof rec['showAs'] === 'string') {
      const sa = rec['showAs'].trim().toLowerCase();
      if (!VALID_PIVOT_SHOW_AS.has(sa)) {
        errors.push(`Pivot.values[${idx}].showAs '${sa}' is invalid.`);
        return;
      }
      spec.showAs = sa as PivotShowAs;
    }
    if (typeof rec['format'] === 'string') {
      const fmt = rec['format'].trim().toLowerCase();
      if (!VALID_NUMBER_FORMATS.has(fmt)) {
        errors.push(`Pivot.values[${idx}].format '${fmt}' is invalid.`);
        return;
      }
      spec.format = fmt as PivotNumberFormat;
    }
    if (rec['currencyCode'] !== undefined) {
      if (!IsValidIsoCurrencyCode(rec['currencyCode'])) {
        errors.push(`Pivot.values[${idx}].currencyCode must be a valid 3-letter ISO 4217 code.`);
        return;
      }
      spec.currencyCode = rec['currencyCode'].trim().toUpperCase();
    }
    if (rec['decimals'] !== undefined) {
      if (typeof rec['decimals'] !== 'number' || !Number.isInteger(rec['decimals']) || rec['decimals'] < 0 || rec['decimals'] > MAX_PIVOT_DECIMALS) {
        errors.push(`Pivot.values[${idx}].decimals must be an integer between 0 and ${MAX_PIVOT_DECIMALS}.`);
        return;
      }
      spec.decimals = rec['decimals'];
    }
    out.push(spec);
  });
  return out;
}

function validateConditionalRules(
  rawRules: readonly unknown[],
  fieldLookup: ReadonlyMap<string, IDataFieldSchema>,
  deniedSet: ReadonlySet<string>,
  schema: IDatasetSchema | null | undefined,
  errors: string[],
  referencedFields: string[],
): void {
  rawRules.forEach((rule, idx) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      errors.push(`Grid.conditionalFormatRules[${idx}] must be an object.`);
      return;
    }
    const rec = rule as Record<string, unknown>;
    const rawField = typeof rec['field'] === 'string' ? rec['field'] : '';
    const resolved = validateSingleFieldRef(`conditionalFormatRules[${idx}].field`, rawField, 'Grid', fieldLookup, deniedSet, schema, errors);
    if (resolved) referencedFields.push(resolved);
    if (rec['style'] !== undefined && (typeof rec['style'] !== 'string' || !VALID_CONDITIONAL_STYLES.has(rec['style'].trim().toLowerCase()))) {
      errors.push(`Grid.conditionalFormatRules[${idx}].style is invalid.`);
    }
    if (rec['op'] !== undefined && (typeof rec['op'] !== 'string' || !VALID_CONDITIONAL_OPS.has(rec['op'].trim().toLowerCase()))) {
      errors.push(`Grid.conditionalFormatRules[${idx}].op is invalid.`);
    }
    if (rec['tone'] !== undefined && (typeof rec['tone'] !== 'string' || !VALID_CONDITIONAL_TONES.has(rec['tone'].trim().toLowerCase()))) {
      errors.push(`Grid.conditionalFormatRules[${idx}].tone is invalid.`);
    }
  });
}

function validateClusterLabelCache(raw: Record<string, unknown>, errors: string[]): ClusterLabelCache | null {
  const fingerprint = typeof raw['fingerprint'] === 'string' ? raw['fingerprint'].trim() : '';
  const updatedAt = typeof raw['updatedAt'] === 'string' ? raw['updatedAt'].trim() : '';
  if (!fingerprint) {
    errors.push('Cluster.cachedLabels.fingerprint must be a non-empty string.');
    return null;
  }
  if (!updatedAt) {
    errors.push('Cluster.cachedLabels.updatedAt must be a non-empty string.');
    return null;
  }
  if (!Array.isArray(raw['labels'])) {
    errors.push('Cluster.cachedLabels.labels must be an array.');
    return null;
  }
  const labels: CachedClusterLabelEntry[] = [];
  for (let i = 0; i < raw['labels'].length; i++) {
    const entry = raw['labels'][i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`Cluster.cachedLabels.labels[${i}] must be a plain object.`);
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec['clusterId'] !== 'number' || !Number.isInteger(rec['clusterId'])) {
      errors.push(`Cluster.cachedLabels.labels[${i}].clusterId must be an integer.`);
      continue;
    }
    const label = typeof rec['label'] === 'string' ? rec['label'].trim() : '';
    if (!label) {
      errors.push(`Cluster.cachedLabels.labels[${i}].label must be a non-empty string.`);
      continue;
    }
    labels.push({
      clusterId: rec['clusterId'],
      label,
      ...(typeof rec['isUserEdited'] === 'boolean' ? { isUserEdited: rec['isUserEdited'] } : {}),
    });
  }
  return { fingerprint, updatedAt, labels };
}

function validatePivotValueRanges(
  rawRules: readonly unknown[],
  pathPrefix: string,
  errors: string[],
): PivotValueRangeRule[] {
  const out: PivotValueRangeRule[] = [];
  rawRules.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${pathPrefix}[${idx}] must be an object.`);
      return;
    }
    const rec = entry as Record<string, unknown>;
    const rawTone = typeof rec['tone'] === 'string' ? rec['tone'].trim().toLowerCase() : '';
    if (!VALID_PIVOT_SEMANTIC_TONES.has(rawTone)) {
      errors.push(`${pathPrefix}[${idx}].tone '${rawTone}' is invalid.`);
      return;
    }
    const rule: PivotValueRangeRule = { tone: rawTone as PivotSemanticTone };
    if (rec['min'] !== undefined && rec['min'] !== null) {
      if (typeof rec['min'] !== 'number' || !Number.isFinite(rec['min'])) {
        errors.push(`${pathPrefix}[${idx}].min must be a finite number or null.`);
        return;
      }
      rule.min = rec['min'];
    } else if (rec['min'] === null) {
      rule.min = null;
    }
    if (rec['max'] !== undefined && rec['max'] !== null) {
      if (typeof rec['max'] !== 'number' || !Number.isFinite(rec['max'])) {
        errors.push(`${pathPrefix}[${idx}].max must be a finite number or null.`);
        return;
      }
      rule.max = rec['max'];
    } else if (rec['max'] === null) {
      rule.max = null;
    }
    if (rule.min != null && rule.max != null && rule.min > rule.max) {
      errors.push(`${pathPrefix}[${idx}].min (${rule.min}) cannot exceed max (${rule.max}).`);
      return;
    }
    if (rec['basis'] !== undefined) {
      const basis = typeof rec['basis'] === 'string' ? rec['basis'].trim().toLowerCase() : '';
      if (!VALID_PIVOT_RANGE_BASES.has(basis)) {
        errors.push(`${pathPrefix}[${idx}].basis '${basis}' is invalid.`);
        return;
      }
      rule.basis = basis as PivotRangeBasis;
    }
    if (rec['applyTo'] !== undefined) {
      const applyTo = typeof rec['applyTo'] === 'string' ? rec['applyTo'].trim().toLowerCase() : '';
      if (!VALID_PIVOT_APPLY_TO.has(applyTo)) {
        errors.push(`${pathPrefix}[${idx}].applyTo '${applyTo}' is invalid.`);
        return;
      }
      rule.applyTo = applyTo as PivotFormatApplyTo;
    }
    if (typeof rec['icon'] === 'string' && rec['icon'].trim()) {
      rule.icon = rec['icon'].trim();
    }
    if (typeof rec['label'] === 'string' && rec['label'].trim()) {
      rule.label = rec['label'].trim();
    }
    out.push(rule);
  });
  return out;
}

function validatePivotColumnRules(
  rawRules: readonly unknown[],
  errors: string[],
): PivotColumnFormatRule[] {
  const out: PivotColumnFormatRule[] = [];
  rawRules.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`Pivot.columnRules[${idx}] must be an object.`);
      return;
    }
    const rec = entry as Record<string, unknown>;
    const rule: PivotColumnFormatRule = {};
    if (typeof rec['columnKey'] === 'string' && rec['columnKey'].trim()) {
      rule.columnKey = rec['columnKey'].trim();
    }
    if (typeof rec['metricField'] === 'string' && rec['metricField'].trim()) {
      rule.metricField = rec['metricField'].trim();
    }
    if (rec['tone'] !== undefined) {
      const tone = typeof rec['tone'] === 'string' ? rec['tone'].trim().toLowerCase() : '';
      if (!VALID_PIVOT_SEMANTIC_TONES.has(tone)) {
        errors.push(`Pivot.columnRules[${idx}].tone '${tone}' is invalid.`);
        return;
      }
      rule.tone = tone as PivotSemanticTone;
    }
    if (rec['colorScale'] !== undefined) {
      const scale = typeof rec['colorScale'] === 'string' ? rec['colorScale'].trim().toLowerCase() : '';
      if (!VALID_PIVOT_COLOR_SCALES.has(scale)) {
        errors.push(`Pivot.columnRules[${idx}].colorScale '${scale}' is invalid.`);
        return;
      }
      rule.colorScale = scale as PivotColorScalePreset;
    }
    if (rec['iconSet'] !== undefined) {
      const iconSet = typeof rec['iconSet'] === 'string' ? rec['iconSet'].trim().toLowerCase() : '';
      if (!VALID_PIVOT_ICON_SETS.has(iconSet)) {
        errors.push(`Pivot.columnRules[${idx}].iconSet '${iconSet}' is invalid.`);
        return;
      }
      rule.iconSet = iconSet as PivotIconSetPreset;
    }
    if (rec['valueRanges'] !== undefined) {
      if (!Array.isArray(rec['valueRanges'])) {
        errors.push(`Pivot.columnRules[${idx}].valueRanges must be an array.`);
        return;
      }
      rule.valueRanges = validatePivotValueRanges(
        rec['valueRanges'],
        `Pivot.columnRules[${idx}].valueRanges`,
        errors,
      );
    }
    out.push(rule);
  });
  return out;
}
