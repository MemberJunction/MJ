import type { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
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
  secondarySeriesLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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

/** Canonical conditional cell visualization mode in Pivot tables. */
export type PivotCellVisualization = 'none' | 'heatmap' | 'databars';

/**
 * Legacy conditional cell shading mode in Pivot tables.
 * @deprecated Use {@link PivotCellVisualization} (`cellVisualization: 'none' | 'heatmap' | 'databars'`).
 */
export type PivotHeatmapMode = 'none' | 'heatmap' | 'data_bars';

/** Persisted configuration for `PivotViewType`. */
export interface PivotViewConfigSpec {
  rowFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  values?: PivotViewValueConfigSpec[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  blankLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showGrandTotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showSubtotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  cellVisualization?: PivotCellVisualization; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** @deprecated Use `cellVisualization` (`'none' | 'heatmap' | 'databars'`). */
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

/** Persisted semantic label for a single cluster ID. */
export interface CachedClusterLabelEntry {
  clusterId: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  label: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  isUserEdited?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Persisted cluster-label cache keyed by a deterministic clustering membership fingerprint. */
export interface ClusterLabelCache {
  fingerprint: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  updatedAt: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  labels: CachedClusterLabelEntry[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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
  cachedLabels?: ClusterLabelCache | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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
  /** True only when `null` is an explicitly permitted value for this property (default `false`). */
  Nullable?: boolean;
  /** Optional inclusive lower bound for `'number'` properties. */
  Min?: number;
  /** Optional inclusive upper bound for `'number'` properties. */
  Max?: number;
  /** When `true` on `'number'` properties, requires a finite integer value. */
  Integer?: boolean;
  /** Optional enum restricting values of a `Record<string, string>` `'object'` property. */
  RecordValueEnum?: readonly string[];
  /** When `true` on an `'object'` property, validates keys as entity field references. */
  RecordKeyIsEntityFieldReference?: boolean;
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
      { Name: 'showToolbar', Type: 'boolean', Description: 'Show grid action toolbar.' },
      { Name: 'showPager', Type: 'boolean', Description: 'Show grid pagination controls.' },
      { Name: 'pageSize', Type: 'number', Min: 1, Max: 10_000, Integer: true, Description: 'Default page size for grid pagination.' },
      { Name: 'rowHeight', Type: 'number', Min: 16, Max: 500, Integer: true, Description: 'Explicit row height in pixels.' },
      { Name: 'showDensitySelector', Type: 'boolean', Description: 'Show row density toggle in toolbar.' },
      { Name: 'allowCellFocus', Type: 'boolean', Description: 'Enable spreadsheet-style cell focus navigation.' },
      { Name: 'enableInlineEdit', Type: 'boolean', Description: 'Enable FLS-guarded inline cell editing.' },
      { Name: 'enableQuickAddRow', Type: 'boolean', Description: 'Show inline + Quick-add row at bottom of grid.' },
      { Name: 'showBulkActionBar', Type: 'boolean', Description: 'Show floating bulk action bar when rows are selected.' },
      { Name: 'showTotalsFooter', Type: 'boolean', Description: 'Show sticky column totals footer bar.' },
      { Name: 'columnSummaries', Type: 'object', RecordKeyIsEntityFieldReference: true, RecordValueEnum: ['none', 'count', 'sum', 'avg', 'min', 'max'], Description: 'Map of FieldName -> count|sum|avg|min|max.' },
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
      { Name: 'coverField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Image or icon field rendered in card hero header.' },
      { Name: 'titleField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Primary card title field.' },
      { Name: 'subtitleField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Secondary subtitle field.' },
      { Name: 'metricField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Prominent KPI metric field.' },
      { Name: 'metricFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Formatting for metricField.' },
      { Name: 'badgeField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Status/priority pill badge field.' },
      { Name: 'descriptionField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Short body summary field.' },
      { Name: 'footerFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Additional metadata fields rendered in card footer.' },
      { Name: 'groupByField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Optional section grouping field.' },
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
      { Name: 'swimlaneField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Optional horizontal swimlane grouping field.' },
      { Name: 'summaryField', Type: 'string', IsEntityFieldReference: true, Nullable: true, Description: 'Optional numeric field aggregated per column header.' },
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
      { Name: 'columnOrder', Type: 'string[]', Description: 'Explicit ordered list of column keys.' },
      { Name: 'collapsedColumns', Type: 'string[]', Description: 'Column keys collapsed into 44px vertical rails.' },
      { Name: 'collapsedSwimlanes', Type: 'string[]', Description: 'Swimlane keys collapsed in the board.' },
      { Name: 'includeUnassignedColumn', Type: 'boolean', Description: 'Show Unassigned column for null/blank values.' },
      { Name: 'unassignedLabel', Type: 'string', Description: 'Display label for the unassigned column.' },
      { Name: 'enableQuickAdd', Type: 'boolean', Description: 'Show inline + Add card action at bottom of columns.' },
      { Name: 'allowCardDrag', Type: 'boolean', Description: 'Enable drag-and-drop card moves across columns and swimlanes.' },
      { Name: 'compactMode', Type: 'boolean', Description: 'Render compact Kanban card density.' },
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
      { Name: 'secondaryLabel', Type: 'string', Description: 'Legacy display label for the secondary combo line series.' },
      { Name: 'secondarySeriesLabel', Type: 'string', Description: 'Display label for the secondary combo line series.' },
      { Name: 'seriesField', Type: 'string', IsEntityFieldReference: true, Description: 'Optional split/stack series grouping field.' },
      { Name: 'dateBucket', Type: 'string', Enum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Date bucketing granularity for date categoryField.' },
      { Name: 'sortBy', Type: 'string', Enum: ['category', 'value_desc', 'value_asc'], Description: 'Category sort order.' },
      { Name: 'maxCategories', Type: 'number', Nullable: true, Min: 1, Max: 100, Integer: true, Description: 'Maximum top categories before collapsing remaining into overflow bucket.' },
      { Name: 'topN', Type: 'number', Nullable: true, Min: 1, Max: 100, Integer: true, Description: 'Maximum top categories before collapsing remaining into Other.' },
      { Name: 'groupOther', Type: 'boolean', Description: 'Roll truncated tail categories into Other bucket.' },
      { Name: 'groupOverflowLabel', Type: 'string', Description: 'Display label for the synthetic overflow category bucket (default "Other").' },
      { Name: 'stacked', Type: 'boolean', Description: 'Stack multi-series bars or areas.' },
      { Name: 'orientation', Type: 'string', Enum: ['vertical', 'horizontal'], Description: 'Bar orientation.' },
      { Name: 'showDataLabels', Type: 'boolean', Description: 'Render value labels directly on bars/points.' },
      { Name: 'showTrendline', Type: 'boolean', Description: 'Overlay OLS regression trendline on scatter plots.' },
      { Name: 'hiddenSeries', Type: 'string[]', Description: 'Series names toggled off via interactive legend clicks.' },
      { Name: 'legendPosition', Type: 'string', Enum: ['right', 'bottom', 'hidden'], Description: 'Legend placement.' },
      { Name: 'valueFormat', Type: 'string', Enum: ['number', 'currency', 'percent', 'compact', 'integer'], Description: 'Number format for axis and tooltip values.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted interactive drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab identifier.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Split pane percentage height for drill-down drawer.' },
      { Name: 'compactCardMode', Type: 'boolean', Description: 'Compact chrome layout for dashboard cards and embeds.' },
    ],
  },
  Pivot: {
    ViewType: 'Pivot',
    DriverClass: 'PivotViewType',
    Summary: 'Multi-level cross-tabulation matrix with collapsible hierarchies, subtotals, % of Row/Col/Total, Heatmap/Data Bars, Excel export, and cell drill-down.',
    Properties: [
      { Name: 'rowFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Ordered row hierarchy dimension fields.' },
      { Name: 'columnFields', Type: 'string[]', IsEntityFieldReference: true, Description: 'Ordered column hierarchy dimension fields.' },
      { Name: 'values', Type: 'object[]', Description: 'Metric specs: [{ field, op, label?, showAs?, format?, currencyCode?, decimals? }].' },
      { Name: 'blankLabel', Type: 'string', Description: 'Display label for null or blank dimension values.' },
      { Name: 'showGrandTotals', Type: 'boolean', Description: 'Show sticky Grand Total row and column.' },
      { Name: 'showSubtotals', Type: 'boolean', Description: 'Show parent group subtotal rows for multi-level hierarchies.' },
      { Name: 'cellVisualization', Type: 'string', Enum: ['none', 'heatmap', 'databars'], Description: 'Conditional formatting overlay on pivot cells.' },
      { Name: 'dateBuckets', Type: 'object', RecordKeyIsEntityFieldReference: true, RecordValueEnum: ['day', 'week', 'month', 'quarter', 'year'], Description: 'Optional map of DateFieldName -> day|week|month|quarter|year.' },
      { Name: 'collapsedRowKeys', Type: 'string[]', Description: 'Collapsed hierarchy parent row keys.' },
      { Name: 'collapsedColumnKeys', Type: 'string[]', Description: 'Collapsed hierarchy parent column keys.' },
      { Name: 'sortDirection', Type: 'string', Enum: ['asc', 'desc'], Description: 'Sort direction across sibling pivot rows.' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted interactive drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab identifier.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Split pane percentage height for drill-down drawer.' },
      { Name: 'compactCardMode', Type: 'boolean', Description: 'Compact chrome layout for dashboard cards and embeds.' },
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
      { Name: 'segmentGrouping', Type: 'string', Enum: ['none', 'day', 'week', 'month', 'quarter', 'year'], Description: 'Time-segment grouping granularity for feed mode.' },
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
      { Name: 'clusterEnabled', Type: 'boolean', Description: 'Enable marker clustering on point layers.' },
      { Name: 'showUnmappedIndicator', Type: 'boolean', Description: 'Display geocoded vs unmapped record health pill.' },
      { Name: 'spatialBoundsFilter', Type: 'object', Nullable: true, Description: 'Persisted geographic bounding box filter.' },
      { Name: 'displayState', Type: 'object', Description: 'Map viewport and layer display state.' },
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
      { Name: 'maxEventsPerDayCell', Type: 'number', Min: 1, Max: 50, Integer: true, Description: 'Maximum visible stacked event lanes per month cell before "+N more".' },
    ],
  },
  Cluster: {
    ViewType: 'Cluster',
    DriverClass: 'ClusterViewType',
    Summary: 'Semantic embedding scatter with convex hull overlays, LLM cluster names, outlier callouts, drill-down tabs, and Save Cluster as List.',
    Properties: [
      { Name: 'algorithm', Type: 'string', Enum: ['kmeans', 'dbscan'], Description: 'Clustering algorithm.' },
      { Name: 'k', Type: 'number', Min: 2, Max: 20, Integer: true, Description: 'Number of clusters for K-Means (2-20).' },
      { Name: 'dimensions', Type: 'number', Min: 2, Max: 3, Integer: true, Description: 'Projection dimensions (2 or 3).' },
      { Name: 'colorBy', Type: 'string', Enum: ['cluster', 'entity'], Description: 'Point color grouping.' },
      { Name: 'maxRecords', Type: 'number', Min: 1, Max: 100_000, Integer: true, Description: 'Maximum records fetched for clustering.' },
      { Name: 'nameClusters', Type: 'boolean', Description: 'Generate semantic LLM labels for clusters.' },
      { Name: 'showConvexHulls', Type: 'boolean', Description: 'Overlay convex hull polygons around each cluster.' },
      { Name: 'showOutlierCallouts', Type: 'boolean', Description: 'Highlight statistical outlier points.' },
      { Name: 'showSemanticLabels', Type: 'boolean', Description: 'Render floating cluster name badges.' },
      { Name: 'cachedLabels', Type: 'object', Nullable: true, Description: 'Cached semantic cluster labels keyed by deterministic cluster membership fingerprint.' },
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
      { Name: 'maxTags', Type: 'number', Min: 1, Max: 500, Integer: true, Description: 'Maximum number of top tags rendered (default 60).' },
      { Name: 'minFrequency', Type: 'number', Min: 1, Max: 100_000, Integer: true, Description: 'Minimum occurrences required to render a tag.' },
      { Name: 'colorScheme', Type: 'string', Enum: ['brand', 'categorical', 'sequential'], Description: 'Semantic token palette applied to tags.' },
      { Name: 'splitDelimiters', Type: 'string', Description: 'Characters used to split multi-tag strings (default ",;|").' },
      { Name: 'drilldownTabs', Type: 'object[]', Description: 'Persisted interactive drill-down tabs.' },
      { Name: 'activeDrilldownTabId', Type: 'string', Nullable: true, Description: 'Active drill-down tab identifier.' },
      { Name: 'drilldownSplitSize', Type: 'number', Min: 10, Max: 90, Description: 'Split pane percentage height for drill-down drawer.' },
    ],
  },
};

/** Canonical persisted entry inside `DisplayState.viewTypeConfigs`. */
export interface NormalizedViewTypeConfigEntry {
  viewTypeId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState.viewTypeConfigs JSON entry shape
  config: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState.viewTypeConfigs JSON entry shape
}

/** ISO 4217 three-letter currency code pattern. */
const ISO_CURRENCY_CODE_PATTERN = /^[A-Za-z]{3}$/;

/**
 * Returns `true` when `code` is a valid 3-letter ISO 4217 currency code accepted by `Intl.NumberFormat`.
 */
export function IsValidIsoCurrencyCode(code: unknown): code is string {
  if (typeof code !== 'string') {
    return false;
  }
  const trimmed = code.trim();
  if (!ISO_CURRENCY_CODE_PATTERN.test(trimmed)) {
    return false;
  }
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: trimmed.toUpperCase() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats a numeric value as currency while safely falling back to `'USD'` (or plain localized
 * number formatting) if an invalid currency code ever reaches a renderer at runtime.
 */
export function SafeFormatCurrency(
  value: number,
  currencyCode?: string | null,
  fallbackLocale: string = 'en-US',
  maximumFractionDigits?: number
): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const formatter = CreateCurrencyFormatter(currencyCode, fallbackLocale, maximumFractionDigits);
  return formatter ? formatter(value) : value.toLocaleString(fallbackLocale);
}

/** Prepare a single currency formatter for a column. An unavailable formatter
 * signals the same plain localized number fallback as SafeFormatCurrency. */
export function CreateCurrencyFormatter(
  currencyCode?: string | null,
  fallbackLocale: string = 'en-US',
  maximumFractionDigits?: number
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
    return value => {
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

/**
 * Normalizes a Pivot configuration's cell visualization mode, supporting both canonical
 * `cellVisualization: 'none' | 'heatmap' | 'databars'` and legacy `heatmapMode: 'none' | 'heatmap' | 'data_bars'`.
 */
export function NormalizePivotCellVisualization(
  config: Record<string, unknown> | null | undefined
): PivotCellVisualization {
  if (!config || typeof config !== 'object') {
    return 'none';
  }
  const raw = config['cellVisualization'] ?? config['heatmapMode'];
  if (typeof raw !== 'string') {
    return 'none';
  }
  switch (raw.trim().toLowerCase()) {
    case 'heatmap':
      return 'heatmap';
    case 'databars':
    case 'data_bars':
      return 'databars';
    case 'none':
    default:
      return 'none';
  }
}

/**
 * Alias-to-canonical-ID mapping descriptor for collapsing legacy name-keyed entries
 * (e.g. `'Chart'`, `'chart'`, `'ChartViewType'`) and canonical UUID entries into a single entry.
 */
export interface ViewTypeAliasResolution {
  /** Canonical persisted `viewTypeId` (typically the `MJ: View Types.ID` UUID). */
  CanonicalId: string;
  /** Case-insensitive aliases that map to `CanonicalId` (e.g. `['Chart', 'ChartViewType']`). */
  Aliases: readonly string[];
}

/** Input form accepted for ViewType alias-to-canonical-ID deduplication. */
export type ViewTypeAliasMapInput =
  | readonly ViewTypeAliasResolution[]
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>;

interface RawViewTypeConfigItem {
  RawId: string;
  Config: Record<string, unknown>;
}

function extractRawViewTypeConfigItems(raw: unknown): RawViewTypeConfigItem[] {
  if (!raw || typeof raw !== 'object') {
    return [];
  }
  const items: RawViewTypeConfigItem[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawId = typeof rec['viewTypeId'] === 'string' ? rec['viewTypeId'].trim() : '';
      if (!rawId) {
        continue;
      }
      const rawCfg =
        rec['config'] && typeof rec['config'] === 'object' && !Array.isArray(rec['config'])
          ? (rec['config'] as Record<string, unknown>)
          : {};
      items.push({ RawId: rawId, Config: rawCfg });
    }
    return items;
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    items.push({ RawId: trimmedKey, Config: value as Record<string, unknown> });
  }
  return items;
}

function expandViewTypeAliases(aliases: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const alias of aliases) {
    const trimmed = alias.trim();
    if (!trimmed) continue;
    expanded.add(trimmed.toLowerCase());
    const builtIn = NormalizeBuiltInViewTypeName(trimmed);
    if (builtIn) {
      expanded.add(builtIn.toLowerCase());
      expanded.add(VIEW_TYPE_DRIVER_BY_NAME[builtIn].toLowerCase());
    }
  }
  return Array.from(expanded);
}

function buildCanonicalAliasLookup(aliasInput?: ViewTypeAliasMapInput): Map<string, string> {
  const lookup = new Map<string, string>();
  if (!aliasInput) {
    return lookup;
  }
  const register = (alias: string, canonicalId: string): void => {
    const canon = canonicalId.trim();
    const key = alias.trim().toLowerCase();
    if (canon && key) {
      lookup.set(key, canon);
    }
  };
  if (Array.isArray(aliasInput)) {
    for (const entry of aliasInput) {
      const canon = entry.CanonicalId.trim();
      if (!canon) continue;
      register(canon, canon);
      for (const alias of expandViewTypeAliases(entry.Aliases)) {
        register(alias, canon);
      }
    }
    return lookup;
  }
  if (aliasInput instanceof Map) {
    for (const [alias, canonicalId] of aliasInput.entries()) {
      register(canonicalId, canonicalId);
      for (const expanded of expandViewTypeAliases([alias])) {
        register(expanded, canonicalId);
      }
    }
    return lookup;
  }
  for (const [alias, canonicalId] of Object.entries(aliasInput as Readonly<Record<string, string>>)) {
    register(canonicalId, canonicalId);
    for (const expanded of expandViewTypeAliases([alias])) {
      register(expanded, canonicalId);
    }
  }
  return lookup;
}

/**
 * Canonicalizes `DisplayState.viewTypeConfigs` from either canonical array form
 * (`Array<{ viewTypeId, config }>`) or legacy keyed-object map form (`Record<string, Record<string, unknown>>`)
 * into a deduplicated array without dropping existing entries.
 *
 * When `aliasResolutions` is provided, legacy name-alias entries (e.g. `'Chart'`, `'chart'`, `'ChartViewType'`)
 * and canonical UUID entries for the same ViewType are merged into ONE canonical entry, with direct
 * canonical-ID properties taking precedence over legacy alias properties regardless of input order.
 */
export function NormalizeViewTypeConfigs(
  raw: unknown,
  aliasResolutions?: ViewTypeAliasMapInput
): NormalizedViewTypeConfigEntry[] {
  const rawItems = extractRawViewTypeConfigItems(raw);
  if (rawItems.length === 0) {
    return [];
  }

  const aliasLookup = buildCanonicalAliasLookup(aliasResolutions);

  interface EntryBucket {
    CanonicalId: string;
    AliasConfigs: Record<string, unknown>[];
    DirectConfigs: Record<string, unknown>[];
  }

  const buckets: EntryBucket[] = [];
  const findBucket = (canonicalId: string): EntryBucket | undefined =>
    buckets.find(
      (b) =>
        UUIDsEqual(b.CanonicalId, canonicalId) ||
        b.CanonicalId.trim().toLowerCase() === canonicalId.toLowerCase()
    );

  for (const item of rawItems) {
    const resolvedId = aliasLookup.get(item.RawId.toLowerCase()) ?? item.RawId;
    const isDirectCanonical =
      UUIDsEqual(item.RawId, resolvedId) || item.RawId.toLowerCase() === resolvedId.toLowerCase();

    let bucket = findBucket(resolvedId);
    if (!bucket) {
      bucket = {
        CanonicalId: resolvedId,
        AliasConfigs: [],
        DirectConfigs: [],
      };
      buckets.push(bucket);
    }
    if (isDirectCanonical) {
      bucket.DirectConfigs.push(item.Config);
    } else {
      bucket.AliasConfigs.push(item.Config);
    }
  }

  return buckets.map((bucket) => {
    const merged: Record<string, unknown> = {};
    for (const cfg of bucket.AliasConfigs) {
      Object.assign(merged, cfg);
    }
    for (const cfg of bucket.DirectConfigs) {
      Object.assign(merged, cfg);
    }
    return {
      viewTypeId: bucket.CanonicalId,
      config: merged,
    };
  });
}

/**
 * Alias for {@link NormalizeViewTypeConfigs} that canonicalizes and deduplicates ViewType configs
 * using an optional canonical ID / alias map.
 */
export function CanonicalizeViewTypeConfigs(
  raw: unknown,
  aliasResolutions?: ViewTypeAliasMapInput
): NormalizedViewTypeConfigEntry[] {
  return NormalizeViewTypeConfigs(raw, aliasResolutions);
}

/**
 * Finds the single deduplicated configuration entry matching `viewTypeId` or any of `aliases`,
 * ensuring canonical UUID properties override any stale legacy alias sibling.
 */
export function FindViewTypeConfigEntry(
  raw: unknown,
  viewTypeId: string,
  aliases?: readonly string[]
): NormalizedViewTypeConfigEntry | undefined {
  const targetId = viewTypeId.trim();
  if (!targetId) {
    return undefined;
  }
  const canonicalized = NormalizeViewTypeConfigs(raw, [
    { CanonicalId: targetId, Aliases: aliases ?? [] },
  ]);
  return canonicalized.find(
    (entry) =>
      UUIDsEqual(entry.viewTypeId, targetId) ||
      entry.viewTypeId.trim().toLowerCase() === targetId.toLowerCase()
  );
}

/**
 * Upserts a single ViewType's configuration into `existing` (accepting both canonical array and
 * legacy keyed-object `DisplayState.viewTypeConfigs` shapes) without losing other ViewTypes' configs.
 *
 * Deduplicates ALL matching canonical UUID and name-alias siblings (`alternateKeys`, e.g. `['Chart']`)
 * into ONE canonical entry keyed by `viewTypeId` so stale shadow duplicates can never survive updates.
 */
export function UpsertViewTypeConfig(
  existing: unknown,
  viewTypeId: string,
  patch: Record<string, unknown>,
  mergeMode: 'replace' | 'merge' = 'merge',
  alternateKeys?: readonly string[]
): NormalizedViewTypeConfigEntry[] {
  const targetId = viewTypeId.trim();
  if (!targetId) {
    return NormalizeViewTypeConfigs(existing);
  }

  const entries = NormalizeViewTypeConfigs(existing, [
    { CanonicalId: targetId, Aliases: alternateKeys ?? [] },
  ]);

  const matchIdx = entries.findIndex(
    (entry) =>
      UUIDsEqual(entry.viewTypeId, targetId) ||
      entry.viewTypeId.trim().toLowerCase() === targetId.toLowerCase()
  );

  if (matchIdx >= 0) {
    entries[matchIdx] = {
      viewTypeId: targetId,
      config:
        mergeMode === 'replace'
          ? { ...patch }
          : {
              ...entries[matchIdx].config,
              ...patch,
            },
    };
  } else {
    entries.push({
      viewTypeId: targetId,
      config: { ...patch },
    });
  }

  return entries;
}

/**
 * Alias for {@link UpsertViewTypeConfig} that upserts and deduplicates a ViewType config entry
 * across canonical UUID and name-alias siblings.
 */
export function UpsertViewTypeConfigEntry(
  existing: unknown,
  viewTypeId: string,
  patch: Record<string, unknown>,
  mergeMode: 'replace' | 'merge' = 'merge',
  aliases?: readonly string[]
): NormalizedViewTypeConfigEntry[] {
  return UpsertViewTypeConfig(existing, viewTypeId, patch, mergeMode, aliases);
}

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

  if (rawConfig === null || rawConfig === undefined) {
    return {
      Valid: true,
      ViewType: canonicalType,
      NormalizedConfig: {},
      Errors: [],
      Warnings: [],
      ReferencedFields: [],
    };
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

  const deniedSet = resolveDeniedFieldSet(entityInfo, userOrDenied);
  const fieldLookup = buildFieldLookup(entityInfo);
  const propMap = new Map(schema.Properties.map((p) => [p.Name.toLowerCase(), p]));
  const hasExplicitCellViz = Object.keys(rawConfig).some((k) => k.toLowerCase() === 'cellvisualization');

  for (const [rawKey, value] of Object.entries(rawConfig)) {
    if (value === undefined) continue;

    // Backward-compatible support for legacy Pivot.heatmapMode -> canonical Pivot.cellVisualization
    if (canonicalType === 'Pivot' && rawKey.toLowerCase() === 'heatmapmode') {
      validateLegacyPivotHeatmapMode(value, hasExplicitCellViz, normalized, errors, warnings);
      continue;
    }

    // Validate top-level currencyCode anywhere it is supplied
    if (rawKey.toLowerCase() === 'currencycode') {
      if (!IsValidIsoCurrencyCode(value)) {
        errors.push(`${canonicalType}.currencyCode must be a valid 3-letter ISO 4217 currency code (e.g. 'USD', 'EUR').`);
      } else {
        normalized['currencyCode'] = value.trim().toUpperCase();
      }
      continue;
    }

    const descriptor = propMap.get(rawKey.toLowerCase());
    if (!descriptor) {
      // Preserve unknown keys for forward compatibility (e.g., drilldownTabs, legacy keys)
      normalized[rawKey] = value;
      continue;
    }

    validateSchemaProperty(
      canonicalType,
      descriptor,
      value,
      fieldLookup,
      deniedSet,
      entityInfo,
      normalized,
      errors,
      referencedFields
    );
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

function validateLegacyPivotHeatmapMode(
  value: unknown,
  hasExplicitCellViz: boolean,
  normalized: Record<string, unknown>,
  errors: string[],
  warnings: string[]
): void {
  if (value === null) {
    errors.push(`Pivot.heatmapMode cannot be null.`);
    return;
  }
  if (typeof value !== 'string') {
    errors.push(`Pivot.heatmapMode must be a string.`);
    return;
  }
  const lowered = value.trim().toLowerCase();
  const mapped: PivotCellVisualization | null =
    lowered === 'none'
      ? 'none'
      : lowered === 'heatmap'
        ? 'heatmap'
        : lowered === 'data_bars' || lowered === 'databars'
          ? 'databars'
          : null;
  if (!mapped) {
    errors.push(
      `Pivot.heatmapMode received invalid value '${value}'. Expected one of: none, heatmap, data_bars (or use cellVisualization: none, heatmap, databars).`
    );
    return;
  }
  warnings.push(`Pivot.heatmapMode is deprecated; normalized to canonical cellVisualization='${mapped}'.`);
  if (!hasExplicitCellViz) {
    normalized['cellVisualization'] = mapped;
  }
}

function validateSchemaProperty(
  canonicalType: BuiltInViewTypeName,
  descriptor: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[]
): void {
  const key = descriptor.Name;

  if (value === null) {
    if (descriptor.Nullable) {
      normalized[key] = null;
    } else {
      errors.push(`${canonicalType}.${key} cannot be null.`);
    }
    return;
  }

  switch (descriptor.Type) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        errors.push(`${canonicalType}.${key} must be a boolean.`);
        return;
      }
      normalized[key] = value;
      return;

    case 'number':
      validateNumberProperty(canonicalType, descriptor, value, normalized, errors);
      return;

    case 'string':
      validateStringProperty(canonicalType, descriptor, value, fieldLookup, deniedSet, entityInfo, normalized, errors, referencedFields);
      return;

    case 'string[]':
      validateStringArrayProperty(canonicalType, descriptor, value, fieldLookup, deniedSet, entityInfo, normalized, errors, referencedFields);
      return;

    case 'object':
      validateObjectProperty(canonicalType, descriptor, value, fieldLookup, deniedSet, entityInfo, normalized, errors, referencedFields);
      return;

    case 'object[]':
      validateObjectArrayProperty(canonicalType, key, value, fieldLookup, deniedSet, entityInfo, normalized, errors, referencedFields);
      return;
  }
}

function validateNumberProperty(
  canonicalType: BuiltInViewTypeName,
  descriptor: ViewConfigPropertyDescriptor,
  value: unknown,
  normalized: Record<string, unknown>,
  errors: string[]
): void {
  const key = descriptor.Name;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${canonicalType}.${key} must be a finite number.`);
    return;
  }
  if (descriptor.Integer && !Number.isInteger(value)) {
    errors.push(`${canonicalType}.${key} must be an integer.`);
    return;
  }
  if (descriptor.Min !== undefined && value < descriptor.Min) {
    errors.push(`${canonicalType}.${key} must be >= ${descriptor.Min}.`);
    return;
  }
  if (descriptor.Max !== undefined && value > descriptor.Max) {
    errors.push(`${canonicalType}.${key} must be <= ${descriptor.Max}.`);
    return;
  }
  normalized[key] = value;
}

function validateStringProperty(
  canonicalType: BuiltInViewTypeName,
  descriptor: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[]
): void {
  const key = descriptor.Name;
  if (typeof value !== 'string') {
    errors.push(`${canonicalType}.${key} must be a string.`);
    return;
  }
  if (descriptor.Enum) {
    const lowered = value.trim().toLowerCase();
    const matchedEnum = descriptor.Enum.find((e) => e.toLowerCase() === lowered);
    if (!matchedEnum) {
      errors.push(
        `${canonicalType}.${key} received invalid value '${value}'. Expected one of: ${descriptor.Enum.join(', ')}.`
      );
      return;
    }
    normalized[key] = matchedEnum;
    return;
  }
  if (descriptor.IsEntityFieldReference) {
    if (!value.trim()) {
      errors.push(`${canonicalType}.${key} must be a non-empty field name.`);
      return;
    }
    const resolved = validateSingleFieldRef(key, value, canonicalType, fieldLookup, deniedSet, entityInfo, errors);
    if (resolved) {
      referencedFields.push(resolved);
      normalized[key] = resolved;
    }
    return;
  }
  normalized[key] = value;
}

function validateStringArrayProperty(
  canonicalType: BuiltInViewTypeName,
  descriptor: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[]
): void {
  const key = descriptor.Name;
  if (!Array.isArray(value)) {
    errors.push(`${canonicalType}.${key} must be an array of strings.`);
    return;
  }
  const cleanList: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (typeof entry !== 'string') {
      errors.push(`${canonicalType}.${key}[${i}] must be a string.`);
      continue;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      errors.push(`${canonicalType}.${key}[${i}] must be a non-empty string.`);
      continue;
    }
    if (descriptor.IsEntityFieldReference) {
      const resolved = validateSingleFieldRef(key, trimmed, canonicalType, fieldLookup, deniedSet, entityInfo, errors);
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

function validateObjectProperty(
  canonicalType: BuiltInViewTypeName,
  descriptor: ViewConfigPropertyDescriptor,
  value: unknown,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[]
): void {
  const key = descriptor.Name;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${canonicalType}.${key} must be a plain object.`);
    return;
  }

  const recordVal = value as Record<string, unknown>;
  if (canonicalType === 'Kanban' && key === 'wipLimits') {
    const cleanLimits: Record<string, number> = {};
    for (const [colKey, limitVal] of Object.entries(recordVal)) {
      if (limitVal === null || typeof limitVal === 'boolean' || (typeof limitVal === 'string' && !limitVal.trim())) {
        errors.push(`Kanban.wipLimits['${colKey}'] must be a non-negative number.`);
        continue;
      }
      const num = typeof limitVal === 'number' ? limitVal : Number(limitVal);
      if (!Number.isFinite(num) || num < 0) {
        errors.push(`Kanban.wipLimits['${colKey}'] must be a non-negative number.`);
      } else {
        cleanLimits[colKey] = Math.floor(num);
      }
    }
    normalized[key] = cleanLimits;
    return;
  }

  if (canonicalType === 'Cluster' && key === 'cachedLabels') {
    const cleanCache = validateClusterLabelCache(recordVal, errors);
    if (cleanCache) {
      normalized[key] = cleanCache;
    }
    return;
  }

  if (descriptor.RecordKeyIsEntityFieldReference || descriptor.RecordValueEnum) {
    const cleanMap: Record<string, unknown> = {};
    for (const [entryKey, entryVal] of Object.entries(recordVal)) {
      let resolvedKey = entryKey;
      if (descriptor.RecordKeyIsEntityFieldReference) {
        const checkedKey = validateSingleFieldRef(
          `${key}['${entryKey}']`,
          entryKey,
          canonicalType,
          fieldLookup,
          deniedSet,
          entityInfo,
          errors
        );
        if (!checkedKey) continue;
        referencedFields.push(checkedKey);
        resolvedKey = checkedKey;
      }
      if (descriptor.RecordValueEnum) {
        if (typeof entryVal !== 'string') {
          errors.push(
            `${canonicalType}.${key}['${entryKey}'] must be a string (${descriptor.RecordValueEnum.join(', ')}).`
          );
          continue;
        }
        const matched = descriptor.RecordValueEnum.find((e) => e.toLowerCase() === entryVal.trim().toLowerCase());
        if (!matched) {
          errors.push(
            `${canonicalType}.${key}['${entryKey}'] received invalid value '${entryVal}'. Expected one of: ${descriptor.RecordValueEnum.join(', ')}.`
          );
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

function validateObjectArrayProperty(
  canonicalType: BuiltInViewTypeName,
  key: string,
  value: unknown,
  fieldLookup: ReadonlyMap<string, EntityFieldInfo>,
  deniedSet: ReadonlySet<string>,
  entityInfo: EntityInfo | null | undefined,
  normalized: Record<string, unknown>,
  errors: string[],
  referencedFields: string[]
): void {
  if (!Array.isArray(value)) {
    errors.push(`${canonicalType}.${key} must be an array of objects.`);
    return;
  }

  if (canonicalType === 'Pivot' && key === 'values') {
    normalized[key] = validatePivotValues(value, fieldLookup, deniedSet, entityInfo, errors, referencedFields);
    return;
  }

  if (canonicalType === 'Grid' && key === 'conditionalFormatRules') {
    validateConditionalRules(value, fieldLookup, deniedSet, entityInfo, errors, referencedFields);
    normalized[key] = value;
    return;
  }

  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${canonicalType}.${key}[${i}] must be a plain object.`);
    }
  }
  normalized[key] = value;
}

function resolveDeniedFieldSet(
  entityInfo: EntityInfo | null | undefined,
  userOrDenied: UserInfo | ReadonlySet<string> | null | undefined
): ReadonlySet<string> {
  if (!userOrDenied) return new Set<string>();
  if (userOrDenied instanceof Set) {
    return new Set(Array.from(userOrDenied).map((s) => s.trim().toLowerCase()));
  }
  if (entityInfo && typeof entityInfo.GetEffectiveDeniedReadFields === 'function') {
    return new Set(Array.from(entityInfo.GetEffectiveDeniedReadFields(userOrDenied as UserInfo)).map((s) => s.trim().toLowerCase()));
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
const VALID_NUMBER_FORMATS: ReadonlySet<string> = new Set(['number', 'currency', 'percent', 'compact', 'integer']);
const VALID_CONDITIONAL_STYLES: ReadonlySet<string> = new Set(['badge', 'heatmap', 'progress_bar', 'sparkline', 'text_color']);
const VALID_CONDITIONAL_OPS: ReadonlySet<string> = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'between', 'is_blank']);
const VALID_CONDITIONAL_TONES: ReadonlySet<string> = new Set(['brand', 'success', 'warning', 'error', 'info', 'neutral']);
/** Maximum decimal precision accepted on Pivot value specs. */
const MAX_PIVOT_DECIMALS = 10; // Intl.NumberFormat / tabular readability upper bound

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
    const rawFieldCandidate = rec['field'] !== undefined ? rec['field'] : rec['Field'];
    const rawOpCandidate = rec['op'] !== undefined ? rec['op'] : rec['Op'];

    if (rawOpCandidate !== undefined && typeof rawOpCandidate !== 'string') {
      errors.push(`Pivot.values[${idx}].op must be a string.`);
      return;
    }
    const rawOp = typeof rawOpCandidate === 'string' ? rawOpCandidate : 'count';
    const opLower = rawOp.trim().toLowerCase();
    if (!VALID_PIVOT_OPS.has(opLower)) {
      errors.push(`Pivot.values[${idx}].op '${rawOp}' is invalid. Use one of: sum, avg, count, count_distinct, min, max.`);
      return;
    }

    if (rawFieldCandidate !== undefined && typeof rawFieldCandidate !== 'string') {
      errors.push(`Pivot.values[${idx}].field must be a string.`);
      return;
    }
    const rawField = typeof rawFieldCandidate === 'string' ? rawFieldCandidate.trim() : '';
    if (!rawField && opLower !== 'count') {
      errors.push(`Pivot.values[${idx}].field is required for op '${opLower}'.`);
      return;
    }
    const resolvedField = validateSingleFieldRef(
      `values[${idx}].field`,
      rawField || '*',
      'Pivot',
      fieldLookup,
      deniedSet,
      entityInfo,
      errors
    );
    if (!resolvedField) return;
    if (resolvedField !== '*') referencedFields.push(resolvedField);

    let normalizedShowAs: PivotShowAs | undefined;
    if (rec['showAs'] !== undefined) {
      if (typeof rec['showAs'] !== 'string') {
        errors.push(`Pivot.values[${idx}].showAs must be a string.`);
        return;
      }
      const rawShowAs = rec['showAs'].trim().toLowerCase();
      if (!VALID_PIVOT_SHOW_AS.has(rawShowAs)) {
        errors.push(`Pivot.values[${idx}].showAs '${rawShowAs}' is invalid. Use value, percent_of_row, percent_of_col, or percent_of_total.`);
        return;
      }
      normalizedShowAs = rawShowAs as PivotShowAs;
    }

    let normalizedFormat: PivotNumberFormat | undefined;
    if (rec['format'] !== undefined) {
      if (typeof rec['format'] !== 'string') {
        errors.push(`Pivot.values[${idx}].format must be a string.`);
        return;
      }
      const rawFmt = rec['format'].trim().toLowerCase();
      if (!VALID_NUMBER_FORMATS.has(rawFmt)) {
        errors.push(`Pivot.values[${idx}].format '${rec['format']}' is invalid. Use number, currency, percent, compact, or integer.`);
        return;
      }
      normalizedFormat = rawFmt as PivotNumberFormat;
    }

    let normalizedCurrency: string | undefined;
    if (rec['currencyCode'] !== undefined) {
      if (!IsValidIsoCurrencyCode(rec['currencyCode'])) {
        errors.push(`Pivot.values[${idx}].currencyCode must be a valid 3-letter ISO 4217 currency code (e.g. 'USD', 'EUR').`);
        return;
      }
      normalizedCurrency = rec['currencyCode'].trim().toUpperCase();
    }

    let normalizedDecimals: number | undefined;
    if (rec['decimals'] !== undefined) {
      if (
        typeof rec['decimals'] !== 'number' ||
        !Number.isInteger(rec['decimals']) ||
        rec['decimals'] < 0 ||
        rec['decimals'] > MAX_PIVOT_DECIMALS
      ) {
        errors.push(`Pivot.values[${idx}].decimals must be an integer between 0 and ${MAX_PIVOT_DECIMALS}.`);
        return;
      }
      normalizedDecimals = rec['decimals'];
    }

    let normalizedLabel: string | undefined;
    if (rec['label'] !== undefined) {
      if (typeof rec['label'] !== 'string') {
        errors.push(`Pivot.values[${idx}].label must be a string.`);
        return;
      }
      if (rec['label'].trim()) {
        normalizedLabel = rec['label'].trim();
      }
    }

    out.push({
      field: resolvedField,
      op: opLower as PivotAggregateOp,
      ...(normalizedLabel ? { label: normalizedLabel } : {}),
      ...(normalizedShowAs ? { showAs: normalizedShowAs } : {}),
      ...(normalizedFormat ? { format: normalizedFormat } : {}),
      ...(normalizedCurrency ? { currencyCode: normalizedCurrency } : {}),
      ...(normalizedDecimals !== undefined ? { decimals: normalizedDecimals } : {}),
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

    if (rec['style'] !== undefined) {
      if (typeof rec['style'] !== 'string' || !VALID_CONDITIONAL_STYLES.has(rec['style'].trim().toLowerCase())) {
        errors.push(`Grid.conditionalFormatRules[${idx}].style is invalid.`);
      }
    }
    if (rec['op'] !== undefined) {
      if (typeof rec['op'] !== 'string' || !VALID_CONDITIONAL_OPS.has(rec['op'].trim().toLowerCase())) {
        errors.push(`Grid.conditionalFormatRules[${idx}].op is invalid.`);
      }
    }
    if (rec['tone'] !== undefined) {
      if (typeof rec['tone'] !== 'string' || !VALID_CONDITIONAL_TONES.has(rec['tone'].trim().toLowerCase())) {
        errors.push(`Grid.conditionalFormatRules[${idx}].tone is invalid.`);
      }
    }
  });
}

function validateClusterLabelCache(
  raw: Record<string, unknown>,
  errors: string[]
): ClusterLabelCache | null {
  const fingerprint = typeof raw['fingerprint'] === 'string' ? raw['fingerprint'].trim() : '';
  if (!fingerprint) {
    errors.push('Cluster.cachedLabels.fingerprint must be a non-empty string.');
    return null;
  }
  const updatedAt = typeof raw['updatedAt'] === 'string' ? raw['updatedAt'].trim() : '';
  if (!updatedAt) {
    errors.push('Cluster.cachedLabels.updatedAt must be a non-empty string.');
    return null;
  }
  if (!Array.isArray(raw['labels'])) {
    errors.push('Cluster.cachedLabels.labels must be an array.');
    return null;
  }
  const cleanLabels: CachedClusterLabelEntry[] = [];
  for (let i = 0; i < raw['labels'].length; i++) {
    const item = raw['labels'][i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`Cluster.cachedLabels.labels[${i}] must be a plain object.`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec['clusterId'] !== 'number' || !Number.isInteger(rec['clusterId'])) {
      errors.push(`Cluster.cachedLabels.labels[${i}].clusterId must be an integer.`);
      continue;
    }
    const label = typeof rec['label'] === 'string' ? rec['label'].trim() : '';
    if (!label) {
      errors.push(`Cluster.cachedLabels.labels[${i}].label must be a non-empty string.`);
      continue;
    }
    if (rec['isUserEdited'] !== undefined && typeof rec['isUserEdited'] !== 'boolean') {
      errors.push(`Cluster.cachedLabels.labels[${i}].isUserEdited must be a boolean.`);
      continue;
    }
    cleanLabels.push({
      clusterId: rec['clusterId'],
      label,
      ...(typeof rec['isUserEdited'] === 'boolean' ? { isUserEdited: rec['isUserEdited'] } : {}),
    });
  }
  return {
    fingerprint,
    updatedAt,
    labels: cleanLabels,
  };
}
