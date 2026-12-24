/**
 * Canonical L0 dataset schema types — zero MemberJunction runtime, zero framework, zero DOM dependencies.
 * All public APIs use strict PascalCase per MJ engineering standards.
 */

/** Primitive runtime field value handled by L0 display engines. */
export type DisplayFieldValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | readonly string[]
  | readonly number[]
  | readonly Record<string, unknown>[];

/** Plain row record keyed by field name. */
export type DisplayRecord = Record<string, DisplayFieldValue>;

/** Logical data type of a field inside {@link IDatasetSchema}. */
export type DataFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'uuid'
  | 'json'
  | 'binary'
  | 'vector';

/**
 * Semantic role guiding smart defaults, availability evaluation, and rendering heuristics
 * across all 13 display modalities.
 */
export type DataFieldSemanticRole =
  | 'latitude'
  | 'longitude'
  | 'start-date'
  | 'end-date'
  | 'baseline-start'
  | 'baseline-end'
  | 'progress'
  | 'parent-key'
  | 'dependency-key'
  | 'assignee'
  | 'status'
  | 'currency'
  | 'category'
  | 'embedding-vector'
  | 'title'
  | 'subtitle'
  | 'description'
  | 'image'
  | 'icon'
  | 'region'
  | 'priority'
  | 'tags'
  | 'effort'
  | 'source-key'
  | 'target-key';

/** Format specification for displaying a field value. */
export interface IDataFieldFormat {
  Kind: 'currency' | 'percent' | 'decimal' | 'integer' | 'date' | 'datetime' | 'duration' | 'bytes';
  CurrencyCode?: string;
  Decimals?: number;
  DatePattern?: string;
  /** Whether numeric thousands grouping separators are applied (defaults to `true`; `false` for years, ZIPs, ports, IDs). */
  UseGrouping?: boolean;
  /** Scale for `percent` columns (`'fraction'` for `0..1`, `'whole'` for `0..100`); chosen once per column so values never flip scale. */
  Scale?: 'fraction' | 'whole';
  /** Unit suffix for `duration` formatting (defaults to `'d'`). */
  Unit?: string;
}

/** Optional capability flags describing how a field can participate in interactive views. */
export interface IDataFieldCapabilities {
  Sortable?: boolean;
  Filterable?: boolean;
  Groupable?: boolean;
  Aggregatable?: boolean;
  Searchable?: boolean;
  DefaultVisible?: boolean;
  DefaultColumnWidth?: number;
}

/** Canonical L0 field schema descriptor. */
export interface IDataFieldSchema {
  Name: string;
  DisplayName: string;
  DataType: DataFieldType;
  SemanticRole?: DataFieldSemanticRole;
  IsDateOnly?: boolean;
  IsKey?: boolean;
  AllowedValues?: readonly string[];
  Format?: IDataFieldFormat;
  IsAggregate?: boolean;
  IsEditable?: boolean;
  IsLinkable?: boolean;
  DisplayValueField?: string;
  Capabilities?: IDataFieldCapabilities;
  Description?: string;
  Sequence?: number;
}

/** Dataset-level optional hints guiding smart defaults and modality selection. */
export interface IDatasetSchemaHints {
  DefaultTitleField?: string;
  DefaultGroupByField?: string;
  DefaultChartCategoryField?: string;
  DefaultChartSeriesField?: string;
  DefaultChartMeasureField?: string;
  DefaultPivotRowField?: string;
  DefaultPivotColumnField?: string;
  DefaultPivotMeasureField?: string;
  DefaultStartDateField?: string;
  DefaultEndDateField?: string;
  DefaultParentKeyField?: string;
  DefaultDependencyKeyField?: string;
  DefaultSourceKeyField?: string;
  DefaultTargetKeyField?: string;
  DefaultLatitudeField?: string;
  DefaultLongitudeField?: string;
  RecommendedGroupByFields?: readonly string[];
}

/** Canonical L0 dataset schema descriptor shared across Generic TS, Angular, and React. */
export interface IDatasetSchema {
  Name: string;
  DisplayName?: string;
  Fields: readonly IDataFieldSchema[];
  KeyFields?: readonly string[];
  TitleField?: string;
  RowCount?: number;
  HasSelfReference?: boolean;
  HasGraphEdges?: boolean;
  Hints?: IDatasetSchemaHints;
}

/** Sort direction for dataset rows. */
export type SortDirection = 'asc' | 'desc' | null;

/** Serializable sort descriptor matching persisted `DisplayState.universalSettings.sort` entries. */
export interface SortState {
  field: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  direction: SortDirection; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Supported filter comparison operators for client-side refinement filters. */
export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'doesnotcontain'
  | 'startswith'
  | 'endswith'
  | 'isnull'
  | 'isnotnull'
  | 'in'
  | 'notin';

/** Single leaf predicate inside a {@link CompositeFilterDescriptor}. */
export interface FilterDescriptor {
  field: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  operator: FilterOperator; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  value: DisplayFieldValue; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  ignoreCase?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Composite boolean filter tree persisted inside `DisplayState.universalSettings.clientFilter`. */
export interface CompositeFilterDescriptor {
  logic: 'and' | 'or'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  filters: ReadonlyArray<FilterDescriptor | CompositeFilterDescriptor>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}
