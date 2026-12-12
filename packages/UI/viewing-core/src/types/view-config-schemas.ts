import type { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import type { ChartAggregateOp, ChartCategorySort, ChartDateBucket, ChartType } from '../projections/chart-series.engine.js';
import type { PivotAggregateOp, PivotNumberFormat, PivotShowAs } from '../projections/pivot-aggregator.engine.js';
import type { CalendarMode } from '../projections/calendar-placement.js';

/**
 * Canonical built-in `MJ: View Types.Name` values shipped with MemberJunction.
 */
export type BuiltInViewTypeName =
  | 'Grid'
  | 'Cards'
  | 'Kanban'
  | 'Chart'
  | 'Pivot'
  | 'Timeline'
  | 'Map'
  | 'Calendar'
  | 'Cluster'
  | 'TagCloud';

/**
 * Canonical built-in `MJ: View Types.DriverClass` values registered in ClassFactory.
 */
export type BuiltInViewTypeDriverClass =
  | 'GridViewType'
  | 'CardsViewType'
  | 'KanbanViewType'
  | 'ChartViewType'
  | 'PivotViewType'
  | 'TimelineViewType'
  | 'MapViewType'
  | 'CalendarViewType'
  | 'ClusterViewType'
  | 'TagCloudViewType';

/** Ordered list of all 10 built-in ViewType names. */
export const BUILT_IN_VIEW_TYPE_NAMES: readonly BuiltInViewTypeName[] = [
  'Grid',
  'Cards',
  'Kanban',
  'Chart',
  'Pivot',
  'Timeline',
  'Map',
  'Calendar',
  'Cluster',
  'TagCloud',
];

/** Map from canonical `MJ: View Types.Name` to `DriverClass`. */
export const VIEW_TYPE_DRIVER_BY_NAME: Readonly<Record<BuiltInViewTypeName, BuiltInViewTypeDriverClass>> = {
  Grid: 'GridViewType',
  Cards: 'CardsViewType',
  Kanban: 'KanbanViewType',
  Chart: 'ChartViewType',
  Pivot: 'PivotViewType',
  Timeline: 'TimelineViewType',
  Map: 'MapViewType',
  Calendar: 'CalendarViewType',
  Cluster: 'ClusterViewType',
  TagCloud: 'TagCloudViewType',
};

/** Map from `DriverClass` back to canonical `MJ: View Types.Name`. */
export const VIEW_TYPE_NAME_BY_DRIVER: Readonly<Record<BuiltInViewTypeDriverClass, BuiltInViewTypeName>> = {
  GridViewType: 'Grid',
  CardsViewType: 'Cards',
  KanbanViewType: 'Kanban',
  ChartViewType: 'Chart',
  PivotViewType: 'Pivot',
  TimelineViewType: 'Timeline',
  MapViewType: 'Map',
  CalendarViewType: 'Calendar',
  ClusterViewType: 'Cluster',
  TagCloudViewType: 'TagCloud',
};

/** Serializable drill-down tab descriptor shared by Chart, Pivot, Map, Cluster, and TagCloud views. */
export interface SerializableDrilldownTab {
  Id: string;
  Label: string;
  Subtitle?: string;
  ColorToken?: string;
  Filters: Array<{
    Field: string;
    Value: string | null;
    IsBlank?: boolean;
    ExcludeValues?: string[];
  }>;
}

/** Conditional formatting operator for Grid cells. */
export type GridConditionalFormatOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'between' | 'is_blank';

/** Visual presentation style for a Grid conditional formatting rule. */
export type GridConditionalFormatStyle = 'badge' | 'heatmap' | 'progress_bar' | 'sparkline' | 'text_color';

/** Semantic tone token applied by a Grid conditional format rule. */
export type GridConditionalFormatTone = 'brand' | 'success' | 'warning' | 'error' | 'info' | 'neutral';

/** Serializable conditional formatting rule persisted inside {@link GridViewConfigSpec}. */
export interface GridConditionalFormatRule {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  field: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  style: GridConditionalFormatStyle; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  op?: GridConditionalFormatOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  value?: string | number | boolean | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxValue?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  tone?: GridConditionalFormatTone; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Summary aggregation shown per column in the Grid sticky totals footer. */
export type GridColumnSummaryOp = 'none' | 'count' | 'sum' | 'avg' | 'min' | 'max';

/** Persisted configuration for `GridViewType`. */
export interface GridViewConfigSpec {
  density?: 'compact' | 'comfortable' | 'spacious'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showToolbar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showPager?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pageSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  rowHeight?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showDensitySelector?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowCellFocus?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableInlineEdit?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableQuickAddRow?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showBulkActionBar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showTotalsFooter?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnSummaries?: Record<string, GridColumnSummaryOp>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  conditionalFormatRules?: GridConditionalFormatRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pinnedLeftFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pinnedRightFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Layout variant supported by `CardsViewType`. */
export type CardsLayoutMode = 'magazine' | 'masonry' | 'compact';

/** Persisted configuration for `CardsViewType`. */
export interface CardsViewConfigSpec {
  layout?: CardsLayoutMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  coverField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  titleField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  subtitleField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  descriptionField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  metricField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  metricFormat?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  badgeField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  footerFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  groupByField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showQuickActions?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableMultiSelect?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Numeric aggregation shown in Kanban column & swimlane summary chips. */
export type KanbanSummaryOp = 'sum' | 'avg' | 'min' | 'max' | 'count';

/** Persisted configuration for `KanbanViewType`. */
export interface KanbanViewConfigSpec {
  groupByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  swimlaneField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  summaryField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  summaryOp?: KanbanSummaryOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  summaryFormat?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  titleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  subtitleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  badgeField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  avatarField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dueDateField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  priorityField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  progressField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortDirection?: 'asc' | 'desc'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  includeUnassignedColumn?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  unassignedLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  wipLimits?: Record<string, number>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnOrder?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedColumns?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedSwimlanes?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableQuickAdd?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowCardDrag?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  compactMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Legend placement options for Chart view types. */
export type ChartViewLegendPosition = 'right' | 'bottom' | 'hidden';

/** Persisted configuration for `ChartViewType`. */
export interface ChartViewConfigSpec {
  chartType?: ChartType; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  categoryField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  valueField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  secondaryValueField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  secondaryOp?: ChartAggregateOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  secondaryLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  seriesField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  op?: ChartAggregateOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateBucket?: ChartDateBucket; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortBy?: ChartCategorySort; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxCategories?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  topN?: number | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  groupOther?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  groupOverflowLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  legendPosition?: ChartViewLegendPosition; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  stacked?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  orientation?: 'vertical' | 'horizontal'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showDataLabels?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showTrendline?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hiddenSeries?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  valueFormat?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  compactCardMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Serializable value metric entry inside {@link PivotViewConfigSpec}. */
export interface PivotViewValueConfigSpec {
  field: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  op: PivotAggregateOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  label?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showAs?: PivotShowAs; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  format?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  currencyCode?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  decimals?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Conditional cell shading mode in Pivot tables. */
export type PivotHeatmapMode = 'none' | 'heatmap' | 'data_bars';

/** Persisted configuration for `PivotViewType`. */
export interface PivotViewConfigSpec {
  rowFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  values?: PivotViewValueConfigSpec[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  blankLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showGrandTotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showSubtotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  heatmapMode?: PivotHeatmapMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedRowKeys?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedColumnKeys?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateBuckets?: Record<string, ChartDateBucket>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortDirection?: 'asc' | 'desc'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  compactCardMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Timeline zoom granularity for Gantt mode. */
export type TimelineZoomLevel = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Persisted configuration for `TimelineViewType`. */
export interface TimelineViewConfigSpec {
  layoutMode?: 'feed' | 'gantt'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateFieldName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  endDateFieldName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  swimlaneField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  progressField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  orientation?: 'vertical' | 'horizontal'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortOrder?: 'asc' | 'desc'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  segmentGrouping?: 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  zoomLevel?: TimelineZoomLevel; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowDragReschedule?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showTodayMarker?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Map visualization render mode. */
export type MapViewRenderMode = 'point' | 'cluster' | 'choropleth' | 'heatmap';

/** Spatial bounding box filter persisted on Map views. */
export interface MapBoundingBoxFilter {
  North: number;
  South: number;
  East: number;
  West: number;
}

/** Persisted configuration for `MapViewType`. */
export interface MapViewConfigSpec {
  renderMode?: MapViewRenderMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  labelField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  metricField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  latitudeField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  longitudeField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  regionField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  clusterEnabled?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showUnmappedIndicator?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  spatialBoundsFilter?: MapBoundingBoxFilter | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayState?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Persisted configuration for `CalendarViewType`. */
export interface CalendarViewConfigSpec {
  startFieldName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  endFieldName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  mode?: CalendarMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  titleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showMiniMonth?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowDragReschedule?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableQuickCreate?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxEventsPerDayCell?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Persisted configuration for `ClusterViewType`. */
export interface ClusterViewConfigSpec {
  algorithm?: 'kmeans' | 'dbscan'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  k?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dimensions?: 2 | 3; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorBy?: 'cluster' | 'entity'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxRecords?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nameClusters?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showConvexHulls?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showOutlierCallouts?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showSemanticLabels?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Weight aggregation mode for Tag Cloud sizing. */
export type TagCloudWeightOp = 'count' | 'sum' | 'avg';

/** Color scheme applied to Tag Cloud words. */
export type TagCloudColorScheme = 'brand' | 'categorical' | 'sequential';

/** Persisted configuration for `TagCloudViewType`. */
export interface TagCloudViewConfigSpec {
  sourceMode?: 'field' | 'tagged_items'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  fieldName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  weightField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  weightOp?: TagCloudWeightOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxTags?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  minFrequency?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorScheme?: TagCloudColorScheme; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  splitDelimiters?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/**
 * Discriminated union tying each built-in ViewType name to its exact strongly-typed configuration.
 */
export type TypedViewTypeConfig =
  | { ViewType: 'Grid'; Config: GridViewConfigSpec }
  | { ViewType: 'Cards'; Config: CardsViewConfigSpec }
  | { ViewType: 'Kanban'; Config: KanbanViewConfigSpec }
  | { ViewType: 'Chart'; Config: ChartViewConfigSpec }
  | { ViewType: 'Pivot'; Config: PivotViewConfigSpec }
  | { ViewType: 'Timeline'; Config: TimelineViewConfigSpec }
  | { ViewType: 'Map'; Config: MapViewConfigSpec }
  | { ViewType: 'Calendar'; Config: CalendarViewConfigSpec }
  | { ViewType: 'Cluster'; Config: ClusterViewConfigSpec }
  | { ViewType: 'TagCloud'; Config: TagCloudViewConfigSpec };

/**
 * Universal cross-surface embed contract shared by MJ Docs, MJ Sheets, MJ Slides,
 * and `ComponentSpec` TSX/JSX consumers.
 */
export type EmbedSourceKind = 'user_view' | 'saved_query' | 'artifact' | 'component_spec' | 'entity_records';

/** Visual rendering mode for embedded views and artifacts. */
export type EmbedDisplayMode = 'live' | 'card' | 'snapshot';

/** Serializable embed node contract carried in Docs blocks, Sheet overlays, and Slide regions. */
export interface EmbedContractSpec {
  SourceKind: EmbedSourceKind;
  TargetId: string;
  VersionId?: string | null;
  DisplayMode: EmbedDisplayMode;
  ViewTypeOverride?: BuiltInViewTypeName | null;
  TitleOverride?: string | null;
  HeightPx?: number;
  RefreshPolicy?: 'manual' | 'on_open' | 'pinned';
  /** Maximum nested embed depth allowed before cycle-guard stops recursion (default 3). */
  MaxDepth?: number;
}

/** Machine-readable property schema entry for AI agents, actions, and form builders. */
export interface ViewConfigPropertyDescriptor {
  Name: string;
  Type: 'string' | 'number' | 'boolean' | 'string[]' | 'object' | 'object[]';
  Enum?: readonly string[];
  IsEntityFieldReference?: boolean;
  Description: string;
}

/** Schema descriptor for a single built-in ViewType. */
export interface ViewTypeConfigSchemaDescriptor {
  ViewType: BuiltInViewTypeName;
  DriverClass: BuiltInViewTypeDriverClass;
  Summary: string;
  Properties: readonly ViewConfigPropertyDescriptor[];
}

/**
 * Complete catalog of machine-readable configuration schemas for all 10 built-in ViewTypes.
 * Used by CoreActions (`Create User View` / `Update User View`), Just Ask (`PreviewSmartFilter`),
 * Query Builder agent prompts, and `ComponentSpec` tooling.
 */
export const VIEW_TYPE_CONFIG_SCHEMAS: Readonly<Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>> = {
  Grid: {
    ViewType: 'Grid',
    DriverClass: 'GridViewType',
    Summary: 'Tabular AG Grid with column pinning, inline edit, quick-add row, conditional formatting, and sticky totals footer.',
    Properties: [
      { Name: 'density', Type: 'string', Enum: ['compact', 'comfortable', 'spacious'], Description: 'Row height density preset.' },
      { Name: 'enableInlineEdit', Type: 'boolean', Description: 'Enable FLS-guarded inline cell editing.' },
      { Name: 'enableQuickAddRow', Type: 'boolean', Description: 'Show inline + Quick-add row at bottom of grid.' },
      { Name: 'showTotalsFooter', Type: 'boolean', Description: 'Show sticky column totals footer bar.' },
      { Name: 'columnSummaries', Type: 'object', Description: 'Map of FieldName -> count|sum|avg|min|max.' },
      { Name: 'conditionalFormatRules', Type: 'object[]', Description: 'Conditional formatting rules (badge, heatmap, progress_bar, sparkline).' },
      { Name: 'pinnedLeftFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Column field names pinned to the left edge.' },
      { Name: 'pinnedRightFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Column field names pinned to the right edge.' },
    ],
  },
  Cards: {
    ViewType: 'Cards',
    DriverClass: 'CardsViewType',
    Summary: 'Responsive Magazine, Masonry, or Compact card gallery with explicit field-role mapping and multi-select batch bar.',
    Properties: [
      { Name: 'layout', Type: 'string', Enum: ['magazine', 'masonry', 'compact'], Description: 'Card gallery layout mode.' },
      { Name: 'coverField', Type: 'string', IsEntityFieldReference: true, Description: 'Image or icon field rendered in card hero header.' },
      { Name: 'titleField', Type: 'string', IsEntityFieldReference: true, Description: 'Primary card title field.' },
      { Name: 'subtitleField', Type: 'string', IsEntityFieldReference: true, Description: 'Secondary subtitle field.' },
      { Name: 'metricField', Type: 'string', IsEntityFieldReference: true, Description: 'Prominent KPI metric field.' },
      { Name: 'metricFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Formatting for metricField.' },
      { Name: 'badgeField', Type: 'string', IsEntityFieldReference: true, Description: 'Status/priority pill badge field.' },
      { Name: 'descriptionField', Type: 'string', IsEntityFieldReference: true, Description: 'Short body summary field.' },
      { Name: 'footerFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Additional metadata fields rendered in card footer.' },
      { Name: 'groupByField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional section grouping field.' },
      { Name: 'showQuickActions', Type: 'boolean', Description: 'Show hover quick-action buttons on cards.' },
      { Name: 'enableMultiSelect', Type: 'boolean', Description: 'Enable multi-select checkboxes and floating batch action bar.' },
    ],
  },
  Kanban: {
    ViewType: 'Kanban',
    DriverClass: 'KanbanViewType',
    Summary: 'Drag-and-drop stage board with horizontal swimlanes, WIP limits, column summaries, collapsible rails, and inline quick-add.',
    Properties: [
      { Name: 'groupByField', Type: 'string', IsEntityFieldReference: true, Description: 'Stage/status field bucketing records into columns.' },
      { Name: 'swimlaneField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional horizontal swimlane grouping field.' },
      { Name: 'summaryField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional numeric field aggregated per column header.' },
      { Name: 'summaryOp', Type: 'string', Enum: ['sum', 'avg', 'min', 'max', 'count'], Description: 'Aggregation operator for summaryField.' },
      { Name: 'summaryFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Number format for column summaries.' },
      { Name: 'titleField', Type: 'string', IsEntityFieldReference: true, Description: 'Card title field.' },
      { Name: 'subtitleField', Type: 'string', IsEntityFieldReference: true, Description: 'Card subtitle field.' },
      { Name: 'badgeField', Type: 'string', IsEntityFieldReference: true, Description: 'Card badge pill field.' },
      { Name: 'avatarField', Type: 'string', IsEntityFieldReference: true, Description: 'Owner/assignee field displayed as avatar initials.' },
      { Name: 'dueDateField', Type: 'string', IsEntityFieldReference: true, Description: 'Due date field with overdue highlighting.' },
      { Name: 'priorityField', Type: 'string', IsEntityFieldReference: true, Description: 'Priority indicator field.' },
      { Name: 'progressField', Type: 'string', IsEntityFieldReference: true, Description: 'Numeric 0-100 progress bar field.' },
      { Name: 'sortByField', Type: 'string', IsEntityFieldReference: true, Description: 'Within-column card sort field.' },
      { Name: 'sortDirection', Type: 'string', Enum: ['asc', 'desc'], Description: 'Within-column sort direction.' },
      { Name: 'wipLimits', Type: 'object', Description: 'Map of ColumnKey -> positive integer WIP limit.' },
      { Name: 'collapsedColumns', Type: 'string[]', Description: 'Column keys collapsed into 44px vertical rails.' },
      { Name: 'includeUnassignedColumn', Type: 'boolean', Description: 'Show Unassigned column for null/blank values.' },
      { Name: 'enableQuickAdd', Type: 'boolean', Description: 'Show inline + Add card action at bottom of columns.' },
    ],
  },
  Chart: {
    ViewType: 'Chart',
    DriverClass: 'ChartViewType',
    Summary: 'Interactive analytical chart studio (Bar, Stacked, H-Bar, Line, Area, Donut, Pie, Combo Bar+Line, Scatter w/ trendline) with multi-tab drill-down.',
    Properties: [
      { Name: 'chartType', Type: 'string', Enum: ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'combo'], Description: 'Chart visualization type.' },
      { Name: 'categoryField', Type: 'string', IsEntityFieldReference: true, Description: 'Primary X-axis / category / slice field.' },
      { Name: 'valueField', Type: 'string', IsEntityFieldReference: true, Description: 'Primary Y-axis numeric measure field.' },
      { Name: 'op', Type: 'string', Enum: ['count', 'sum', 'avg', 'min', 'max'], Description: 'Primary aggregation operator.' },
      { Name: 'secondaryValueField', Type: 'string', IsEntityFieldReference: true, Description: 'Secondary line-axis numeric field for combo charts.' },
      { Name: 'secondaryOp', Type: 'string', Enum: ['count', 'sum', 'avg', 'min', 'max'], Description: 'Secondary aggregation operator for combo charts.' },
      { Name: 'seriesField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional split/stack series grouping field.' },
      { Name: 'dateBucket', Type: 'string', Enum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Date bucketing granularity for date categoryField.' },
      { Name: 'sortBy', Type: 'string', Enum: ['category', 'value_desc', 'value_asc'], Description: 'Category sort order.' },
      { Name: 'topN', Type: 'number', Description: 'Maximum top categories before collapsing remaining into Other.' },
      { Name: 'groupOther', Type: 'boolean', Description: 'Roll truncated tail categories into Other bucket.' },
      { Name: 'stacked', Type: 'boolean', Description: 'Stack multi-series bars or areas.' },
      { Name: 'orientation', Type: 'string', Enum: ['vertical', 'horizontal'], Description: 'Bar orientation.' },
      { Name: 'showDataLabels', Type: 'boolean', Description: 'Render value labels directly on bars/points.' },
      { Name: 'showTrendline', Type: 'boolean', Description: 'Overlay OLS regression trendline on scatter plots.' },
      { Name: 'legendPosition', Type: 'string', Enum: ['right', 'bottom', 'hidden'], Description: 'Legend placement.' },
      { Name: 'valueFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Number format for axis and tooltip values.' },
    ],
  },
  Pivot: {
    ViewType: 'Pivot',
    DriverClass: 'PivotViewType',
    Summary: 'Multi-level cross-tabulation matrix with collapsible hierarchies, subtotals, % of Row/Col/Total, Heatmap/Data Bars, Excel export, and cell drill-down.',
    Properties: [
      { Name: 'rowFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Ordered row hierarchy dimension fields.' },
      { Name: 'columnFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Ordered column hierarchy dimension fields.' },
      { Name: 'values', Type: 'object[]', Description: 'Metric specs: [{ field, op, label?, showAs?, format? }].' },
      { Name: 'showGrandTotals', Type: 'boolean', Description: 'Show sticky Grand Total row and column.' },
      { Name: 'showSubtotals', Type: 'boolean', Description: 'Show parent group subtotal rows for multi-level hierarchies.' },
      { Name: 'heatmapMode', Type: 'string', Enum: ['none', 'heatmap', 'data_bars'], Description: 'Conditional formatting overlay on pivot cells.' },
      { Name: 'dateBuckets', Type: 'object', Description: 'Optional map of DateFieldName -> day|week|month|quarter|year.' },
      { Name: 'collapsedRowKeys', Type: 'string[]', Description: 'Collapsed hierarchy parent keys.' },
    ],
  },
  Timeline: {
    ViewType: 'Timeline',
    DriverClass: 'TimelineViewType',
    Summary: 'Chronological activity feed or zoomable Gantt swimlanes with duration bars, Today marker, and drag-to-reschedule.',
    Properties: [
      { Name: 'layoutMode', Type: 'string', Enum: ['feed', 'gantt'], Description: 'Chronological feed vs zoomable Gantt swimlane schedule.' },
      { Name: 'dateFieldName', Type: 'string', IsEntityFieldReference: true, Description: 'Start/event date field.' },
      { Name: 'endDateFieldName', Type: 'string', IsEntityFieldReference: true, Description: 'Optional end date field for Gantt duration bars.' },
      { Name: 'swimlaneField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional horizontal swimlane grouping field for Gantt.' },
      { Name: 'colorByField', Type: 'string', IsEntityFieldReference: true, Description: 'Categorical color-coding field.' },
      { Name: 'progressField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional numeric 0-100 completion field.' },
      { Name: 'zoomLevel', Type: 'string', Enum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Gantt timeline zoom granularity.' },
      { Name: 'orientation', Type: 'string', Enum: ['vertical', 'horizontal'], Description: 'Feed orientation.' },
      { Name: 'sortOrder', Type: 'string', Enum: ['asc', 'desc'], Description: 'Chronological sort order.' },
      { Name: 'allowDragReschedule', Type: 'boolean', Description: 'Enable FLS-guarded drag-to-reschedule and resize.' },
      { Name: 'showTodayMarker', Type: 'boolean', Description: 'Render vertical Today marker line in Gantt mode.' },
    ],
  },
  Map: {
    ViewType: 'Map',
    DriverClass: 'MapViewType',
    Summary: 'Geospatial visualization supporting Points, Marker Clusters, Choropleth regions, Heatmap, spatial lasso drill-down, and color-by legends.',
    Properties: [
      { Name: 'renderMode', Type: 'string', Enum: ['point', 'cluster', 'choropleth', 'heatmap'], Description: 'Spatial rendering layer mode.' },
      { Name: 'colorByField', Type: 'string', IsEntityFieldReference: true, Description: 'Categorical field coloring markers and legend.' },
      { Name: 'labelField', Type: 'string', IsEntityFieldReference: true, Description: 'Field displayed as pin title.' },
      { Name: 'metricField', Type: 'string', IsEntityFieldReference: true, Description: 'Numeric metric aggregated for choropleth/heatmap weight.' },
      { Name: 'latitudeField', Type: 'string', IsEntityFieldReference: true, Description: 'Explicit latitude coordinate field override.' },
      { Name: 'longitudeField', Type: 'string', IsEntityFieldReference: true, Description: 'Explicit longitude coordinate field override.' },
      { Name: 'regionField', Type: 'string', IsEntityFieldReference: true, Description: 'State/Country region field for choropleth mode.' },
      { Name: 'showUnmappedIndicator', Type: 'boolean', Description: 'Display geocoded vs unmapped record health pill.' },
    ],
  },
  Calendar: {
    ViewType: 'Calendar',
    DriverClass: 'CalendarViewType',
    Summary: 'Month, Week, Day, and Agenda calendar with continuous multi-day spanning bars, color-by pills, drag-to-reschedule, and quick-create.',
    Properties: [
      { Name: 'startFieldName', Type: 'string', IsEntityFieldReference: true, Description: 'Start date/datetime field.' },
      { Name: 'endFieldName', Type: 'string', IsEntityFieldReference: true, Description: 'Optional end date/datetime field for spanning bars.' },
      { Name: 'mode', Type: 'string', Enum: ['month', 'week', 'day', 'agenda'], Description: 'Calendar layout mode.' },
      { Name: 'colorByField', Type: 'string', IsEntityFieldReference: true, Description: 'Categorical pill color-coding field.' },
      { Name: 'titleField', Type: 'string', IsEntityFieldReference: true, Description: 'Event pill display label field.' },
      { Name: 'showMiniMonth', Type: 'boolean', Description: 'Display collapsible mini-month jump navigator.' },
      { Name: 'allowDragReschedule', Type: 'boolean', Description: 'Enable FLS-guarded drag-to-reschedule across day cells.' },
      { Name: 'enableQuickCreate', Type: 'boolean', Description: 'Allow clicking empty day slots to quick-create records.' },
    ],
  },
  Cluster: {
    ViewType: 'Cluster',
    DriverClass: 'ClusterViewType',
    Summary: 'Semantic embedding scatter with convex hull overlays, LLM cluster names, outlier callouts, drill-down tabs, and Save Cluster as List.',
    Properties: [
      { Name: 'algorithm', Type: 'string', Enum: ['kmeans', 'dbscan'], Description: 'Clustering algorithm.' },
      { Name: 'k', Type: 'number', Description: 'Number of clusters for K-Means (2-20).' },
      { Name: 'dimensions', Type: 'number', Description: 'Projection dimensions (2 or 3).' },
      { Name: 'colorBy', Type: 'string', Enum: ['cluster', 'entity'], Description: 'Point color grouping.' },
      { Name: 'maxRecords', Type: 'number', Description: 'Maximum records fetched for clustering.' },
      { Name: 'nameClusters', Type: 'boolean', Description: 'Generate semantic LLM labels for clusters.' },
      { Name: 'showConvexHulls', Type: 'boolean', Description: 'Overlay convex hull polygons around each cluster.' },
      { Name: 'showOutlierCallouts', Type: 'boolean', Description: 'Highlight statistical outlier points.' },
      { Name: 'showSemanticLabels', Type: 'boolean', Description: 'Render floating cluster name badges.' },
    ],
  },
  TagCloud: {
    ViewType: 'TagCloud',
    DriverClass: 'TagCloudViewType',
    Summary: 'Weighted interactive word/tag cloud built from MJ: Tagged Items or any categorical/delimited field, with click-to-drill-down.',
    Properties: [
      { Name: 'sourceMode', Type: 'string', Enum: ['field', 'tagged_items'], Description: 'Extract tags from an entity field or MJ: Tagged Items.' },
      { Name: 'fieldName', Type: 'string', IsEntityFieldReference: true, Description: 'Entity text/enum/tag field to tokenize and weight.' },
      { Name: 'weightField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional numeric measure field weighting each tag.' },
      { Name: 'weightOp', Type: 'string', Enum: ['count', 'sum', 'avg'], Description: 'Aggregation operator for tag sizing.' },
      { Name: 'maxTags', Type: 'number', Description: 'Maximum number of top tags rendered (default 60).' },
      { Name: 'minFrequency', Type: 'number', Description: 'Minimum occurrences required to render a tag.' },
      { Name: 'colorScheme', Type: 'string', Enum: ['brand', 'categorical', 'sequential'], Description: 'Semantic token palette applied to tags.' },
      { Name: 'splitDelimiters', Type: 'string', Description: 'Characters used to split multi-tag strings (default ",;|").' },
    ],
  },
};

/** Result of {@link ValidateTypedViewConfig}. */
export interface ViewConfigValidationResult {
  Valid: boolean;
  ViewType: BuiltInViewTypeName;
  NormalizedConfig: Record<string, unknown>;
  Errors: string[];
  Warnings: string[];
  ReferencedFields: string[];
}

/**
 * Resolves a case-insensitive ViewType name or DriverClass string to a canonical {@link BuiltInViewTypeName}.
 */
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
    case 'graph':
    case 'chartviewtype':
      return 'Chart';
    case 'pivot':
    case 'pivottable':
    case 'crosstab':
    case 'pivotviewtype':
      return 'Pivot';
    case 'timeline':
    case 'gantt':
    case 'timelineviewtype':
      return 'Timeline';
    case 'map':
    case 'geomap':
    case 'mapviewtype':
      return 'Map';
    case 'calendar':
    case 'calendarviewtype':
      return 'Calendar';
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
    default:
      return null;
  }
}

/**
 * Validates and normalizes a view-type configuration object against {@link VIEW_TYPE_CONFIG_SCHEMAS},
 * checking enum constraints, numeric bounds, entity field existence, and optional FLS read-denials.
 */
export function ValidateTypedViewConfig(
  viewTypeInput: BuiltInViewTypeName | string,
  rawConfig: Record<string, unknown> | null | undefined,
  entityInfo?: EntityInfo | null,
  userOrDenied?: UserInfo | ReadonlySet<string> | null
): ViewConfigValidationResult {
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

  const schema = VIEW_TYPE_CONFIG_SCHEMAS[canonicalType];
  const errors: string[] = [];
  const warnings: string[] = [];
  const referencedFields: string[] = [];
  const normalized: Record<string, unknown> = {};

  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    return {
      Valid: true,
      ViewType: canonicalType,
      NormalizedConfig: {},
      Errors: [],
      Warnings: [],
      ReferencedFields: [],
    };
  }

  const deniedSet = resolveDeniedFieldSet(entityInfo, userOrDenied);
  const fieldLookup = buildFieldLookup(entityInfo);
  const propMap = new Map(schema.Properties.map((p) => [p.Name.toLowerCase(), p]));

  for (const [rawKey, value] of Object.entries(rawConfig)) {
    if (value === undefined) continue;
    const descriptor = propMap.get(rawKey.toLowerCase());
    if (!descriptor) {
      // Preserve unknown keys for forward compatibility (e.g., drilldownTabs, legacy keys)
      normalized[rawKey] = value;
      continue;
    }

    const key = descriptor.Name;
    if (value === null) {
      normalized[key] = null;
      continue;
    }

    if (descriptor.Enum && typeof value === 'string') {
      const lowered = value.trim().toLowerCase();
      const matchedEnum = descriptor.Enum.find((e) => e.toLowerCase() === lowered);
      if (!matchedEnum) {
        errors.push(
          `${canonicalType}.${key} received invalid value '${value}'. Expected one of: ${descriptor.Enum.join(', ')}.`
        );
        continue;
      }
      normalized[key] = matchedEnum;
      continue;
    }

    if (descriptor.IsEntityFieldReference) {
      if (descriptor.Type === 'string' && typeof value === 'string') {
        const resolved = validateSingleFieldRef(key, value, canonicalType, fieldLookup, deniedSet, entityInfo, errors);
        if (resolved) {
          referencedFields.push(resolved);
          normalized[key] = resolved;
        }
        continue;
      }
      if (descriptor.Type === 'string[]' && Array.isArray(value)) {
        const cleanList: string[] = [];
        for (const entry of value) {
          if (typeof entry !== 'string' || !entry.trim()) continue;
          const resolved = validateSingleFieldRef(key, entry, canonicalType, fieldLookup, deniedSet, entityInfo, errors);
          if (resolved) {
            referencedFields.push(resolved);
            cleanList.push(resolved);
          }
        }
        normalized[key] = cleanList;
        continue;
      }
    }

    // Special nested field checks for Pivot.values and Grid.conditionalFormatRules
    if (canonicalType === 'Pivot' && key === 'values' && Array.isArray(value)) {
      const cleanValues = validatePivotValues(value, fieldLookup, deniedSet, entityInfo, errors, referencedFields);
      normalized[key] = cleanValues;
      continue;
    }

    if (canonicalType === 'Grid' && key === 'conditionalFormatRules' && Array.isArray(value)) {
      validateConditionalRules(value, fieldLookup, deniedSet, entityInfo, errors, referencedFields);
      normalized[key] = value;
      continue;
    }

    if (canonicalType === 'Kanban' && key === 'wipLimits' && typeof value === 'object' && !Array.isArray(value)) {
      const cleanLimits: Record<string, number> = {};
      for (const [colKey, limitVal] of Object.entries(value as Record<string, unknown>)) {
        const num = typeof limitVal === 'number' ? limitVal : Number(limitVal);
        if (!Number.isFinite(num) || num < 0) {
          errors.push(`Kanban.wipLimits['${colKey}'] must be a non-negative number.`);
        } else {
          cleanLimits[colKey] = Math.floor(num);
        }
      }
      normalized[key] = cleanLimits;
      continue;
    }

    normalized[key] = value;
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

function resolveDeniedFieldSet(
  entityInfo: EntityInfo | null | undefined,
  userOrDenied: UserInfo | ReadonlySet<string> | null | undefined
): ReadonlySet<string> {
  if (!userOrDenied) return new Set<string>();
  if (userOrDenied instanceof Set) {
    return new Set(Array.from(userOrDenied).map((s) => s.trim().toLowerCase()));
  }
  if (entityInfo && typeof entityInfo.GetDeniedReadFields === 'function') {
    return new Set(Array.from(entityInfo.GetDeniedReadFields(userOrDenied as UserInfo)).map((s) => s.trim().toLowerCase()));
  }
  return new Set<string>();
}

function buildFieldLookup(entityInfo: EntityInfo | null | undefined): Map<string, EntityFieldInfo> {
  const map = new Map<string, EntityFieldInfo>();
  if (!entityInfo?.Fields) return map;
  for (const field of entityInfo.Fields) {
    map.set(field.Name.trim().toLowerCase(), field);
  }
  return map;
}

function validateSingleFieldRef(
  propName: string,
  rawFieldName: string,
  viewType: BuiltInViewTypeName,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  errors: string[]
): string | null {
  const trimmed = rawFieldName.trim();
  if (!trimmed) return null;
  if (trimmed === '*') return '*';

  const lowered = trimmed.toLowerCase();
  if (deniedSet.has(lowered)) {
    errors.push(`${viewType}.${propName} references FLS-restricted field '${trimmed}'.`);
    return null;
  }
  if (entityInfo && fieldLookup.size > 0) {
    const matched = fieldLookup.get(lowered);
    if (!matched) {
      errors.push(`${viewType}.${propName} references unknown field '${trimmed}' on entity '${entityInfo.Name}'.`);
      return null;
    }
    return matched.Name;
  }
  return trimmed;
}

const VALID_PIVOT_OPS: ReadonlySet<string> = new Set(['sum', 'avg', 'count', 'count_distinct', 'min', 'max']);
const VALID_PIVOT_SHOW_AS: ReadonlySet<string> = new Set(['value', 'percent_of_row', 'percent_of_col', 'percent_of_total']);

function validatePivotValues(
  rawValues: readonly unknown[],
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  errors: string[],
  referencedFields: string[]
): PivotViewValueConfigSpec[] {
  const out: PivotViewValueConfigSpec[] = [];
  rawValues.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`Pivot.values[${idx}] must be an object with { field, op }.`);
      return;
    }
    const rec = item as Record<string, unknown>;
    const rawField = typeof rec['field'] === 'string' ? rec['field'] : typeof rec['Field'] === 'string' ? rec['Field'] : '';
    const rawOp = typeof rec['op'] === 'string' ? rec['op'] : typeof rec['Op'] === 'string' ? rec['Op'] : 'count';
    const opLower = rawOp.trim().toLowerCase();
    if (!VALID_PIVOT_OPS.has(opLower)) {
      errors.push(`Pivot.values[${idx}].op '${rawOp}' is invalid. Use one of: sum, avg, count, count_distinct, min, max.`);
      return;
    }
    const resolvedField = validateSingleFieldRef(`values[${idx}].field`, rawField || '*', 'Pivot', fieldLookup, deniedSet, entityInfo, errors);
    if (!resolvedField) return;
    if (resolvedField !== '*') referencedFields.push(resolvedField);

    const rawShowAs = typeof rec['showAs'] === 'string' ? rec['showAs'].trim().toLowerCase() : undefined;
    if (rawShowAs && !VALID_PIVOT_SHOW_AS.has(rawShowAs)) {
      errors.push(`Pivot.values[${idx}].showAs '${rawShowAs}' is invalid. Use value, percent_of_row, percent_of_col, or percent_of_total.`);
      return;
    }

    out.push({
      field: resolvedField,
      op: opLower as PivotAggregateOp,
      ...(typeof rec['label'] === 'string' && rec['label'].trim() ? { label: rec['label'].trim() } : {}),
      ...(rawShowAs ? { showAs: rawShowAs as PivotShowAs } : {}),
      ...(typeof rec['format'] === 'string' ? { format: rec['format'] as PivotNumberFormat } : {}),
      ...(typeof rec['currencyCode'] === 'string' ? { currencyCode: rec['currencyCode'] } : {}),
      ...(typeof rec['decimals'] === 'number' ? { decimals: rec['decimals'] } : {}),
    });
  });
  return out;
}

function validateConditionalRules(
  rawRules: readonly unknown[],
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  errors: string[],
  referencedFields: string[]
): void {
  rawRules.forEach((rule, idx) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      errors.push(`Grid.conditionalFormatRules[${idx}] must be an object.`);
      return;
    }
    const rec = rule as Record<string, unknown>;
    const rawField = typeof rec['field'] === 'string' ? rec['field'] : '';
    if (!rawField.trim()) {
      errors.push(`Grid.conditionalFormatRules[${idx}].field is required.`);
      return;
    }
    const resolved = validateSingleFieldRef(
      `conditionalFormatRules[${idx}].field`,
      rawField,
      'Grid',
      fieldLookup,
      deniedSet,
      entityInfo,
      errors
    );
    if (resolved) referencedFields.push(resolved);
  });
}
