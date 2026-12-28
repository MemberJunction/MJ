/**
 * Canonical persisted display configuration types and all 13 built-in ViewType specs.
 *
 * Persisted JSON keys inside `IDisplayConfiguration`, `IUniversalDisplaySettings`,
 * `IFieldDisplayOverride`, `IViewTypeConfigEntry`, and every `*ViewConfigSpec` are kept
 * strictly **camelCase** verbatim to maintain 100% compatibility with live DB
 * `UserView.DisplayState` and `Query.DisplayState` rows (zero runtime key-rewriting).
 */

import type { CompositeFilterDescriptor, DataFieldSemanticRole, IDataFieldFormat, SortState } from './dataset-schema.js';

/** Canonical built-in `MJ: View Types.Name` values across all 13 display modalities. */
export type BuiltInViewTypeName =
  | 'Grid'
  | 'Cards'
  | 'Kanban'
  | 'Chart'
  | 'Pivot'
  | 'Timeline'
  | 'Gantt'
  | 'Calendar'
  | 'Map'
  | 'Cluster'
  | 'TagCloud'
  | 'Graph'
  | 'Hierarchy';

/** Canonical built-in `MJ: View Types.DriverClass` values across all 13 display modalities. */
export type BuiltInViewTypeDriverClass =
  | 'GridViewType'
  | 'CardsViewType'
  | 'KanbanViewType'
  | 'ChartViewType'
  | 'PivotViewType'
  | 'TimelineViewType'
  | 'GanttViewType'
  | 'CalendarViewType'
  | 'MapViewType'
  | 'ClusterViewType'
  | 'TagCloudViewType'
  | 'GraphViewType'
  | 'HierarchyViewType';

/** Ordered list of all 13 built-in ViewType names. */
export const BUILT_IN_VIEW_TYPE_NAMES: readonly BuiltInViewTypeName[] = [
  'Grid',
  'Cards',
  'Kanban',
  'Chart',
  'Pivot',
  'Timeline',
  'Gantt',
  'Calendar',
  'Map',
  'Cluster',
  'TagCloud',
  'Graph',
  'Hierarchy',
];

/** Map from canonical `MJ: View Types.Name` to `DriverClass`. */
export const VIEW_TYPE_DRIVER_BY_NAME: Readonly<Record<BuiltInViewTypeName, BuiltInViewTypeDriverClass>> = {
  Grid: 'GridViewType',
  Cards: 'CardsViewType',
  Kanban: 'KanbanViewType',
  Chart: 'ChartViewType',
  Pivot: 'PivotViewType',
  Timeline: 'TimelineViewType',
  Gantt: 'GanttViewType',
  Calendar: 'CalendarViewType',
  Map: 'MapViewType',
  Cluster: 'ClusterViewType',
  TagCloud: 'TagCloudViewType',
  Graph: 'GraphViewType',
  Hierarchy: 'HierarchyViewType',
};

/** Map from `DriverClass` back to canonical `MJ: View Types.Name`. */
export const VIEW_TYPE_NAME_BY_DRIVER: Readonly<Record<BuiltInViewTypeDriverClass, BuiltInViewTypeName>> = {
  GridViewType: 'Grid',
  CardsViewType: 'Cards',
  KanbanViewType: 'Kanban',
  ChartViewType: 'Chart',
  PivotViewType: 'Pivot',
  TimelineViewType: 'Timeline',
  GanttViewType: 'Gantt',
  CalendarViewType: 'Calendar',
  MapViewType: 'Map',
  ClusterViewType: 'Cluster',
  TagCloudViewType: 'TagCloud',
  GraphViewType: 'Graph',
  HierarchyViewType: 'Hierarchy',
};

/** Supported chart visualizations (9 variants across 7 base types + stacked/horizontal bar). */
export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'combo';

/** Aggregation functions supported by Chart series buckets. */
export type ChartAggregateOp = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** Temporal bucketing granularities shared by Chart and Pivot. */
export type ChartDateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Category ordering modes for Chart output. */
export type ChartCategorySort = 'category' | 'value_desc' | 'value_asc';

/** Aggregation functions supported by Pivot cross-tabulations. */
export type PivotAggregateOp = 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';

/** Display transformation applied to computed Pivot cells. */
export type PivotShowAs = 'value' | 'percent_of_row' | 'percent_of_col' | 'percent_of_total';

/** Number formatting preset for analytical cells and KPI readouts. */
export type PivotNumberFormat = 'number' | 'currency' | 'percent' | 'compact' | 'integer';

/** Calendar layout mode. */
export type CalendarMode = 'day' | 'week' | 'month' | 'agenda';

/** Serializable drill-down tab descriptor shared by Chart, Pivot, Map, Cluster, TagCloud, and Graph. */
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
export type GridConditionalFormatOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'between'
  | 'is_blank';

/** Visual presentation style for a Grid conditional formatting rule. */
export type GridConditionalFormatStyle = 'badge' | 'heatmap' | 'progress_bar' | 'sparkline' | 'text_color';

/** Semantic tone token applied by a Grid conditional format rule. */
export type GridConditionalFormatTone = 'brand' | 'success' | 'warning' | 'error' | 'info' | 'neutral';

/** Serializable conditional formatting rule persisted inside `GridViewConfigSpec` or `IUniversalDisplaySettings`. */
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

/** Layout arrangement for multiple declarative panels inside an expanded Grid detail row. */
export type GridDetailPanelLayout = 'stacked' | 'tabbed';

/**
 * Display modality supported inside a nested `related-view` detail panel.
 * Supports all 13 canonical `BuiltInViewTypeName` modalities plus `inherit`
 * (adopting a linked saved view's configured `ViewTypeID`).
 */
export type GridDetailNestedViewType = BuiltInViewTypeName | 'inherit';

/** Join strategy used by a `related-view` detail panel to filter child records. */
export type GridDetailRelationshipKind = 'one-to-many' | 'many-to-many' | 'polymorphic';

/** Single column mapping in a composite-key parent-to-child join binding. */
export interface GridDetailKeyBinding {
  childField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Source of a registered form contribution mounted in a master-detail row. */
export type GridDetailFormContributionSource = 'class' | 'metadata';

/** Presentation mode for a `record-overview` detail panel. */
export type GridDetailRecordOverviewMode = 'summary' | 'form-section';

/** Deterministic scalar/array transform applied when binding a parent row or parameter value to a target query parameter. */
export type RowBindingTransform =
  | 'identity'
  | 'date-bucket-start'
  | 'date-bucket-end-exclusive'
  | 'date-bucket-end-inclusive'
  | 'as-array'
  | 'as-string'
  | 'as-number'
  | 'as-year';

/** Value origin for a declarative drilldown parameter or filter binding. */
export type RowBindingValueSource = 'row-field' | 'parent-param' | 'static';

/** Scalar or scalar-array value accepted by declarative static bindings. */
export type RowBindingScalarValue = string | number | boolean | readonly (string | number)[] | null;

/** Provenance grade classifying how tightly a drilldown filter maps from parent row to target dataset. */
export type RowBindingProvenance = 'exact-key' | 'exact-attribute' | 'date-bucket-range' | 'computed-explicit';

/** Declarative parameter binding feeding a target saved query from a parent row, parent query parameter, or static literal. */
export interface GridDetailQueryParamBinding {
  parameterName: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  source: RowBindingValueSource; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentParam?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  staticValue?: RowBindingScalarValue; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  transform?: RowBindingTransform; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateGranularity?: ChartDateBucket; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  required?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Predicate operator supported by generalized row-to-view filter bindings. */
export type RowFilterBindingOp = 'eq' | 'date-bucket' | 'in' | 'gte' | 'lte' | 'contains';

/** Generalized predicate binding compiling a parent row/parameter value into a dialect-safe target view filter. */
export interface GridDetailRowFilterBinding {
  targetField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  op: RowFilterBindingOp; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  source: RowBindingValueSource; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentParam?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  staticValue?: RowBindingScalarValue; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateGranularity?: ChartDateBucket; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  matchNullAsIsNull?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  provenance?: RowBindingProvenance; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Named entity anchor mapping a Query row column onto a canonical MJ entity primary key. */
export interface GridDetailEntityAnchorConfig {
  entityName: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  keyField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative panel displaying a curated record summary or form-section overview. */
export interface GridDetailRecordOverviewPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'record-overview'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  fields?: readonly string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columns?: 2 | 3 | 4; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showOpenRecordButton?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  mode?: GridDetailRecordOverviewMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  entityAnchor?: GridDetailEntityAnchorConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative panel embedding a live nested viewer filtered to a related entity. */
export interface GridDetailRelatedViewPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'related-view'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  relatedEntityName: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  foreignKeyField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  foreignKeyFields?: readonly string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentKeyField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  relationshipKind?: GridDetailRelationshipKind; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  joinView?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  joinEntityJoinField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  joinEntityInverseJoinField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  entityIdField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentEntityId?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  keyBindings?: readonly GridDetailKeyBinding[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  savedViewId?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  viewType?: GridDetailNestedViewType; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayConfig?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  filterBindings?: readonly GridDetailRowFilterBinding[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxRows?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  masterDetail?: GridMasterDetailSlotConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showOpenFullButton?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative panel embedding a live parameterized saved query inside an expanded row or drilldown tab. */
export interface GridDetailRelatedQueryPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'related-query'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  queryId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  queryName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parameterBindings: readonly GridDetailQueryParamBinding[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  staticParameters?: Record<string, RowBindingScalarValue>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  viewType?: GridDetailNestedViewType; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayConfig?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxRows?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  masterDetail?: GridMasterDetailSlotConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showOpenFullButton?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Target-bound drilldown panel supported across Chart, Pivot, Map, Kanban, Cards, TagCloud, Cluster, and Graph modalities. */
export type DrilldownTargetPanelConfig =
  | GridDetailRelatedViewPanelConfig
  | GridDetailRelatedQueryPanelConfig;

/** Declarative panel recursively expanding child rows of a self-referencing entity. */
export interface GridDetailSelfHierarchyPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'self-hierarchy'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentKeyField: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  keyField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showEmptyChildrenState?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxRows?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative placeholder panel delegating to a programmatic host slot (`TemplateRef` / React portal / DOM callback). */
export interface GridDetailCustomSlotPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'custom-slot'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative panel mounting a registered form contribution (`BaseFormPanel` or metadata contribution) inside a Grid detail row. */
export interface GridDetailFormContributionPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'form-contribution'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  contributionKey?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  registrationKey?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  rowId?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  source?: GridDetailFormContributionSource; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showChrome?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  entityAnchor?: GridDetailEntityAnchorConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Declarative panel embedding an entity-bound MJ Dashboard (`BoundEntityName`) inside an expanded Grid detail row. */
export interface GridDetailDashboardPanelConfig {
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  type: 'dashboard'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Optional discriminant alias (`kind: 'dashboard'`) for ergonomics across callers. */
  kind?: 'dashboard'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  title?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dashboardId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dashboardName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  boundEntityName: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /**
   * Optional FK field name on the parent row when binding via an outbound FK instead of parent PK
   * (e.g. `'BillToPersonID'`). Omit to bind the parent row's own primary key (`CompositeKey`).
   */
  sourceForeignKeyField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Optional extra dashboard property overrides mapped from parent row fields (`{ DashboardProp: 'ParentField' }`). */
  propertyBindings?: Record<string, string>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Optional entity anchor when mounted on a Query-backed grid whose row exposes an entity key column. */
  entityAnchor?: GridDetailEntityAnchorConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Show the "Open Full Dashboard" button in the detail panel header (default true). */
  showOpenFullButton?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Discriminated union of all declarative master-detail row panel configurations. */
export type GridDetailPanelConfig =
  | GridDetailRecordOverviewPanelConfig
  | GridDetailRelatedViewPanelConfig
  | GridDetailRelatedQueryPanelConfig
  | GridDetailSelfHierarchyPanelConfig
  | GridDetailCustomSlotPanelConfig
  | GridDetailFormContributionPanelConfig
  | GridDetailDashboardPanelConfig;

/** Canonical alias for {@link GridDetailPanelConfig} matching the master-detail panel specification contract. */
export type GridMasterDetailPanelSpec = GridDetailPanelConfig;

/** Persisted configuration slot for Grid master-detail nested row expansion. */
export interface GridMasterDetailSlotConfig {
  enabled?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  layout?: GridDetailPanelLayout; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  defaultExpandedDepth?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxDepth?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  panels?: readonly GridDetailPanelConfig[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  defaultExpandedKeys?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  detailViewType?: BuiltInViewTypeName | 'form'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  detailHeightPx?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  detailHeight?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowMultipleExpanded?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** 1. Persisted configuration for `GridViewType`. */
export interface GridViewConfigSpec {
  density?: 'compact' | 'comfortable' | 'spacious'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showToolbar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showColumnFilters?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showPager?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pageSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  rowHeight?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showDensitySelector?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowCellFocus?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableInlineEdit?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  enableQuickAddRow?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  selectionMode?: 'none' | 'single' | 'multi' | 'checkbox'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /**
   * Controls whether multi-row selection (and the toolbar "Select" mode toggle) is available.
   * Defaults to `true` on top-level grids (`Depth === 0`) and `false` on nested Master-Detail sub-grids (`Depth > 0`).
   * Row checkboxes stay hidden at rest even when enabled until the user enters selection mode.
   */
  allowMultiSelect?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showBulkActionBar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showTotalsFooter?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnSummaries?: Record<string, GridColumnSummaryOp>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  conditionalFormatRules?: GridConditionalFormatRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pinnedLeftFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  pinnedRightFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  masterDetail?: GridMasterDetailSlotConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Layout variant supported by `CardsViewType`. */
export type CardsLayoutMode = 'magazine' | 'masonry' | 'compact';

/** 2. Persisted configuration for `CardsViewType`. */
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
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Numeric aggregation shown in Kanban column & swimlane summary chips. */
export type KanbanSummaryOp = 'sum' | 'avg' | 'min' | 'max' | 'count';

/** 3. Persisted configuration for `KanbanViewType`. */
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
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Legend placement options for Chart view types. */
export type ChartViewLegendPosition = 'top' | 'right' | 'bottom' | 'hidden';

/** 4. Persisted configuration for `ChartViewType`. */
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
  maxCategories?: number | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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
  secondaryValueFormat?: PivotNumberFormat; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  referenceLine?: { // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    value: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    label?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    axis?: 'left' | 'right'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  };
  /** With no explicit reference, show the mean of the visible primary values. */
  showReferenceLine?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showPeakCallouts?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hideSummaryVisually?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  compactCardMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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

/** Semantic color tone token for Pivot conditional formatting (mapped to `--mj-*` tokens in L1 CSS). */
export type PivotSemanticTone =
  | 'brand'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger'
  | 'neutral'
  | 'accent-1'
  | 'accent-2'
  | 'accent-3'
  | 'accent-4'
  | 'accent-5';

/** Built-in semantic color scale preset for Pivot heatmaps and data bars. */
export type PivotColorScalePreset =
  | 'brand'
  | 'traffic-light'
  | 'traffic-light-reverse'
  | 'warm-heat'
  | 'cool-blue'
  | 'diverging'
  | 'distinct-columns';

/** Built-in icon set preset rendered alongside Pivot cell values. */
export type PivotIconSetPreset = 'none' | 'arrows' | 'dots' | 'stars' | 'medals' | 'check-warn-x';

/** Horizontal placement of conditional formatting icons within a Pivot cell. */
export type PivotIconPosition = 'start' | 'end';

/** Evaluation basis for numeric Pivot value-range rules. */
export type PivotRangeBasis = 'value' | 'percent';

/** Visual target for a Pivot value-range rule. */
export type PivotFormatApplyTo = 'cell' | 'bar' | 'both';

/** Declarative value-range rule applied to Pivot heatmap cells, data bars, and icons. */
export interface PivotValueRangeRule {
  min?: number | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  max?: number | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  basis?: PivotRangeBasis; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  tone: PivotSemanticTone; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  icon?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  label?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  applyTo?: PivotFormatApplyTo; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Per-column or per-measure conditional formatting override in a Pivot table. */
export interface PivotColumnFormatRule {
  columnKey?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  metricField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  tone?: PivotSemanticTone; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorScale?: PivotColorScalePreset; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  iconSet?: PivotIconSetPreset; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  valueRanges?: readonly PivotValueRangeRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/**
 * Legacy conditional cell shading mode in Pivot tables.
 * @deprecated Use {@link PivotCellVisualization} (`cellVisualization: 'none' | 'heatmap' | 'databars'`).
 */
export type PivotHeatmapMode = 'none' | 'heatmap' | 'data_bars';

/** 5. Persisted configuration for `PivotViewType`. */
export interface PivotViewConfigSpec {
  rowFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnFields?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  values?: PivotViewValueConfigSpec[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  blankLabel?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showGrandTotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showSubtotals?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hideEmptyRows?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hideToolbarTitle?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  cellVisualization?: PivotCellVisualization; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** @deprecated Use `cellVisualization` (`'none' | 'heatmap' | 'databars'`). */
  heatmapMode?: PivotHeatmapMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorScale?: PivotColorScalePreset; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  iconSet?: PivotIconSetPreset; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  iconPosition?: PivotIconPosition; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  valueRanges?: readonly PivotValueRangeRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  columnRules?: readonly PivotColumnFormatRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorByColumn?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedRowKeys?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedColumnKeys?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateBuckets?: Record<string, ChartDateBucket>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortDirection?: 'asc' | 'desc'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  compactCardMode?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Timeline zoom granularity. */
export type TimelineZoomLevel = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** 6. Persisted configuration for `TimelineViewType`. */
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

/** Gantt viewport zoom granularity. */
export type GanttZoomLevel = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year' | 'fit_all';

/** 7. Persisted configuration for `GanttViewType` (100% MJ-owned pure L0/L1 Gantt). */
export interface GanttViewConfigSpec {
  startDateField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  endDateField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  baselineStartField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  baselineEndField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  titleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  parentField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dependencyField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  swimlaneField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  assigneeField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  statusField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  progressField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  effortField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorByField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  zoomLevel?: GanttZoomLevel; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showCriticalPath?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showBaselines?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showDependencies?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showTodayMarker?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showResourceLoad?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  autoSchedule?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowDragReschedule?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowDragResize?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowLinkEditing?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  splitPaneWidthPx?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  workingDays?: number[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  holidays?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedTaskIds?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  leftColumns?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** 8. Persisted configuration for `CalendarViewType`. */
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

/** Map visualization render mode. */
export type MapViewRenderMode = 'point' | 'cluster' | 'choropleth' | 'heatmap';

/** Spatial bounding box filter persisted on Map views. */
export interface MapBoundingBoxFilter {
  North: number;
  South: number;
  East: number;
  West: number;
}

/** 9. Persisted configuration for `MapViewType`. */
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
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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

/** 10. Persisted configuration for `ClusterViewType`. */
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
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Weight aggregation mode for Tag Cloud sizing. */
export type TagCloudWeightOp = 'count' | 'sum' | 'avg';

/** Color scheme applied to Tag Cloud words. */
export type TagCloudColorScheme = 'brand' | 'categorical' | 'sequential';

/** 11. Persisted configuration for `TagCloudViewType`. */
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
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Layout algorithm supported by `GraphViewType`. */
export type GraphLayoutMode = 'force' | 'circular' | 'hierarchy' | 'grid';

/** 12. Persisted configuration for `GraphViewType`. */
export interface GraphViewConfigSpec {
  layoutMode?: GraphLayoutMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sourceField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  targetField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  edgeLabelField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  edgeWeightField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeCategoryField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeLabelField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeWeightField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  focusNodeId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxHops?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hiddenCategories?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showEdgeLabels?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  directedEdges?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTabs?: SerializableDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownTarget?: DrilldownTargetPanelConfig | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Orientation supported by `HierarchyViewType`. */
export type HierarchyOrientation = 'top-to-bottom' | 'left-to-right' | 'radial';

/** Node card style variant for `HierarchyViewType`. */
export type HierarchyNodeStyle = 'card' | 'compact';

/** 13. Persisted configuration for `HierarchyViewType`. */
export interface HierarchyViewConfigSpec {
  parentField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nameField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  subtitleField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  iconField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  orientation?: HierarchyOrientation; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeStyle?: HierarchyNodeStyle; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  initialExpandDepth?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  focusRecordId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  allowDragDropReparent?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showSearch?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeWidth?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  nodeHeight?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  siblingSpacing?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  levelSpacing?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedNodeIds?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Per-field display override shared across all 13 view types inside `universalSettings`. */
export interface IFieldDisplayOverride {
  fieldName: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayName?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  semanticRole?: DataFieldSemanticRole; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  format?: {
    kind: IDataFieldFormat['Kind']; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    currencyCode?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    decimals?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  }; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hidden?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  width?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sequence?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorMap?: Record<string, string>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Universal display settings that travel across every view-type switch. */
export interface IUniversalDisplaySettings {
  searchText?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  clientFilter?: CompositeFilterDescriptor | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sort?: SortState[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  fieldOverrides?: IFieldDisplayOverride[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  conditionalFormatRules?: GridConditionalFormatRule[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Persisted per-view-type configuration entry inside `IDisplayConfiguration.viewTypeConfigs`. */
export interface IViewTypeConfigEntry<TConfig = Record<string, unknown>> {
  viewTypeId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  config: TConfig; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Canonical persisted display configuration — strict camelCase JSON keys matching live DB rows. */
export interface IDisplayConfiguration {
  enabledViewTypeIds?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  universalSettings?: IUniversalDisplaySettings; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  viewTypeConfigs?: IViewTypeConfigEntry[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Discriminated union tying each of the 13 built-in ViewType names to its exact config spec. */
export type TypedViewTypeConfig =
  | { ViewType: 'Grid'; Config: GridViewConfigSpec }
  | { ViewType: 'Cards'; Config: CardsViewConfigSpec }
  | { ViewType: 'Kanban'; Config: KanbanViewConfigSpec }
  | { ViewType: 'Chart'; Config: ChartViewConfigSpec }
  | { ViewType: 'Pivot'; Config: PivotViewConfigSpec }
  | { ViewType: 'Timeline'; Config: TimelineViewConfigSpec }
  | { ViewType: 'Gantt'; Config: GanttViewConfigSpec }
  | { ViewType: 'Calendar'; Config: CalendarViewConfigSpec }
  | { ViewType: 'Map'; Config: MapViewConfigSpec }
  | { ViewType: 'Cluster'; Config: ClusterViewConfigSpec }
  | { ViewType: 'TagCloud'; Config: TagCloudViewConfigSpec }
  | { ViewType: 'Graph'; Config: GraphViewConfigSpec }
  | { ViewType: 'Hierarchy'; Config: HierarchyViewConfigSpec };
