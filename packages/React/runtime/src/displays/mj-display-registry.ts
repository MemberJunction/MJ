/**
 * @fileoverview MJ-aware L2R (`DataViewer`) and L3R (`UserViewViewer`, `QueryViewer`)
 * React display host components combined with all 13 pure L1R display widgets (+ `RecordCard`
 * and `TreeView`) into the dedicated `props.displays` registry.
 *
 * Uses the host's injected `React` instance (zero duplicate React runtime across Angular, Skip,
 * UMD, WebView, and Node consumers).
 * @module @memberjunction/react-runtime/displays
 */

import {
  ColumnLayoutEngine,
  EvaluateDisplayAvailability,
  InferDatasetSchema,
  InferExportColumnsFromRows,
  MJCancellableEventArgs,
  MJEventArgs,
  SchemaFieldsToExportColumns,
  type BuiltInViewTypeName,
  type DisplayFieldValue,
  type DisplayRecord,
  type ExportColumnSpec,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type SortState,
} from '@memberjunction/display-core';
import {
  ExecuteImageExportDownload,
  ExecuteTabularExportDownload,
  GetDisplayExportProvider,
  type ExportMenuFormat,
} from '@memberjunction/display-core/export';
import { AnnounceLive } from '@memberjunction/ui-primitives-core/core';
import type {
  ComponentCallbacks,
  ComponentUtilities,
  JsonValue,
  SimpleDatasetSchemaSummary,
  SimpleDisplayConfiguration,
  SimpleQueryInfo,
  SimpleUserViewInfo,
} from '@memberjunction/interactive-component-types';
import {
  EntitySchemaAdapter,
  FindViewTypeConfigEntry,
  GetDeniedFieldSet,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  BuildQueryOrderByClauses,
  BuildViewOrderByClause,
  DEFAULT_VIEWER_MAX_CACHED_ROWS,
  DEFAULT_VIEWER_PAGE_SIZE,
  FormatPartialResultsNotice,
  StableSerializeViewerValue,
  ToGridSortState,
  UseAdaptivePagedDataset,
  UseCompatibleRef,
} from './viewer-paging-controller.js';
import {
  CreateRuntimeExportableComponent,
  CreateRuntimeExportMenuComponent,
  type MJExportableProps,
  type RuntimeExportMenuProps,
} from './runtime-export-menu.js';

/** Authoritative list of the 17 host UI primitives exposed on `props.primitives`. */
export const UI_PRIMITIVE_COMPONENT_NAMES = [
  'Surface',
  'SurfaceHeader',
  'SurfaceBody',
  'SurfaceFooter',
  'Row',
  'RowLeading',
  'RowContent',
  'RowTrailing',
  'RovingGroup',
  'Badge',
  'Metric',
  'Card',
  'CardHeader',
  'CardBody',
  'CardFooter',
  'StatTile',
  'Icon',
] as const;

/** Authoritative list of the 13 pure L1R display widgets plus `RecordCard`, `TreeView`, and `Exportable`. */
export const PURE_DISPLAY_COMPONENT_NAMES = [
  'DataGrid',
  'CardGallery',
  'KanbanBoard',
  'ChartDisplay',
  'PivotTable',
  'TimelineFeed',
  'GanttChart',
  'CalendarDisplay',
  'MapDisplay',
  'ClusterScatter',
  'WordCloud',
  'GraphDisplay',
  'HierarchyTree',
  'TreeView',
  'RecordCard',
  'Exportable',
] as const;

/** Authoritative list of the MJ-aware L2R (`DataViewer`) and L3R (`UserViewViewer`, `QueryViewer`) display hosts. */
export const MJ_COMPOSITE_DISPLAY_NAMES = [
  'DataViewer',
  'UserViewViewer',
  'QueryViewer',
] as const;

/** Complete list of all 19 display components injected on `props.displays`. */
export const ALL_DISPLAY_COMPONENT_NAMES = [
  ...PURE_DISPLAY_COMPONENT_NAMES,
  ...MJ_COMPOSITE_DISPLAY_NAMES,
] as const;

/** React hook surface required from the host's injected `React` module. */
export interface DisplayReactRuntime {
  createElement: {
    (type: string, props?: object | null, ...children: DisplayReactChild[]): object;
    <TProps extends object>(
      type: DisplayComponentFn<TProps>,
      props?: TProps | null,
      ...children: DisplayReactChild[]
    ): object;
  };
  useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void];
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
  useMemo: <T>(factory: () => T, deps: readonly unknown[]) => T;
  useCallback: <T extends Function>(callback: T, deps: readonly unknown[]) => T;
  useRef?: <T>(initial: T) => { current: T };
}

export type DisplayReactChild = object | string | number | boolean | null | undefined;
export type DisplayComponentFn<TProps extends object = Record<string, unknown>> = (props: TProps) => object | null;

/** Cancelable event fired synchronously before `<DataViewer>` switches display modality. */
export class BeforeViewTypeChangeEventArgs extends MJCancellableEventArgs<string> {
  public readonly CurrentViewType: BuiltInViewTypeName;
  public readonly NextViewType: BuiltInViewTypeName;

  constructor(source: string, currentViewType: BuiltInViewTypeName, nextViewType: BuiltInViewTypeName) {
    super(source);
    this.CurrentViewType = currentViewType;
    this.NextViewType = nextViewType;
  }
}

/** Notification event fired after `<DataViewer>` switches display modality. */
export class AfterViewTypeChangeEventArgs extends MJEventArgs<string> {
  public readonly ViewType: BuiltInViewTypeName;

  constructor(source: string, viewType: BuiltInViewTypeName) {
    super(source);
    this.ViewType = viewType;
  }
}

/** Cancelable event fired synchronously before `<DataViewer>` exports data or an image. */
export class BeforeViewerExportEventArgs extends MJCancellableEventArgs<string> {
  public readonly Format: ExportMenuFormat;

  constructor(source: string, format: ExportMenuFormat) {
    super(source);
    this.Format = format;
  }
}

/** Notification event fired after `<DataViewer>` completes a user-facing export download. */
export class AfterViewerExportEventArgs extends MJEventArgs<string> {
  public readonly Format: ExportMenuFormat;
  public readonly Payload: string;

  constructor(source: string, format: ExportMenuFormat, payload: string) {
    super(source);
    this.Format = format;
    this.Payload = payload;
  }
}

/** Pure L1R display widget map passed into {@link CreateMJDisplayRegistry}. */
export interface PureDisplayWidgetMap {
  readonly DataGrid: DisplayComponentFn;
  readonly CardGallery: DisplayComponentFn;
  readonly KanbanBoard: DisplayComponentFn;
  readonly ChartDisplay: DisplayComponentFn;
  readonly PivotTable: DisplayComponentFn;
  readonly TimelineFeed: DisplayComponentFn;
  readonly GanttChart: DisplayComponentFn;
  readonly CalendarDisplay: DisplayComponentFn;
  readonly MapDisplay: DisplayComponentFn;
  readonly ClusterScatter: DisplayComponentFn;
  readonly WordCloud: DisplayComponentFn;
  readonly GraphDisplay: DisplayComponentFn;
  readonly HierarchyTree: DisplayComponentFn;
  readonly TreeView: DisplayComponentFn;
  readonly RecordCard: DisplayComponentFn;
  readonly Exportable?: DisplayComponentFn;
}

/** Props accepted by the L2R MJ-aware `<DataViewer>` component. */
export interface MJDataViewerProps {
  Data: readonly DisplayRecord[];
  Schema?: IDatasetSchema | IMJDatasetSchema | SimpleDatasetSchemaSummary | null;
  EntityName?: string;
  ViewType?: BuiltInViewTypeName | string;
  DisplayConfiguration?: IDisplayConfiguration | SimpleDisplayConfiguration | null;
  Config?: Readonly<Record<string, unknown>>;
  ShowViewTypeSwitcher?: boolean;
  /** Set to `false` to hide the user-facing Export menu control. Defaults to `true`. */
  ShowExport?: boolean;
  /** Optional explicit title used for downloaded export filenames. */
  ExportTitle?: string;
  /** Optional async full-dataset row provider (used by paged viewers to export all matching rows). */
  GetExportRows?: () => Promise<{ readonly Rows: readonly DisplayRecord[]; readonly Note?: string }>;
  ReadOnly?: boolean;
  SelectedKeys?: readonly string[];
  GetRecordKey?: (record: DisplayRecord, index: number) => string;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  HideTableToggle?: boolean;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  EmptyLabel?: string;
  /** Controlled 1-based page index forwarded to `<DataGrid>`. */
  Page?: number;
  /** Controlled rows per page forwarded to `<DataGrid>`. */
  PageSize?: number;
  /** Total matching row count across all pages forwarded to `<DataGrid>`. */
  TotalRowCount?: number;
  /** When true, `Data` is already sliced to the active page (forwarded to `<DataGrid>`). */
  ExternalPagination?: boolean;
  /** When true, `Data` is already sorted externally (forwarded to `<DataGrid>`). */
  ExternalSort?: boolean;
  /** Controlled sort state forwarded to `<DataGrid>`. */
  Sort?: readonly SortState[];
  /** Invoked when the user navigates pages or changes page size in `<DataGrid>`. */
  OnPageChange?: (args: { Page: number; PageSize: number }) => void;
  /** Invoked after a column sort change in `<DataGrid>`. */
  OnSortChange?: (args: { FieldName: string | null; Direction: 'asc' | 'desc' | null; Sort: readonly SortState[] }) => void;
  /** Cancelable event invoked before a column sort change in `<DataGrid>`. */
  OnBeforeSortChange?: (args: MJCancellableEventArgs<string> & { FieldName: string; NextSort: readonly SortState[] }) => void;
  Utilities?: ComponentUtilities;
  Callbacks?: ComponentCallbacks;
  OnBeforeViewTypeChange?: (args: BeforeViewTypeChangeEventArgs) => void;
  OnAfterViewTypeChange?: (args: AfterViewTypeChangeEventArgs) => void;
  OnBeforeRowSelect?: (args: MJCancellableEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnAfterRowSelect?: (args: MJEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnBeforeRowActivate?: (args: MJCancellableEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnAfterRowActivate?: (args: MJEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnBeforeCardActivate?: (args: MJCancellableEventArgs<string> & { CardKey?: string; Record?: DisplayRecord }) => void;
  OnAfterCardActivate?: (args: MJEventArgs<string> & { CardKey?: string; Record?: DisplayRecord }) => void;
  OnBeforeCardMove?: (args: MJCancellableEventArgs<string>) => void;
  OnAfterCardMove?: (args: MJEventArgs<string>) => void;
  OnBeforeExport?: (args: MJCancellableEventArgs<string> & { Format: 'csv' | 'json' | 'tsv' | 'svg' | 'xlsx' | 'png' }) => void;
  OnAfterExport?: (args: MJEventArgs<string> & { Format: 'csv' | 'json' | 'tsv' | 'svg' | 'xlsx' | 'png'; Payload: string }) => void;
  OnStateChange?: (args: MJEventArgs<string> & { State?: Record<string, unknown> }) => void;
}

/** Props accepted by the L3R `<UserViewViewer>` composite component. */
export interface MJUserViewViewerProps {
  ViewID?: string;
  ViewName?: string;
  EntityName?: string;
  ViewType?: BuiltInViewTypeName | string;
  DisplayConfiguration?: IDisplayConfiguration | SimpleDisplayConfiguration | null;
  Config?: Readonly<Record<string, unknown>>;
  ShowViewSwitcher?: boolean;
  ShowViewTypeSwitcher?: boolean;
  ShowFilterPills?: boolean;
  ShowOpenInExplorer?: boolean;
  /** Set to `false` to hide the user-facing Export menu control. Defaults to `true`. */
  ShowExport?: boolean;
  /** Optional explicit title used for downloaded export filenames. */
  ExportTitle?: string;
  ExtraFilter?: string;
  PageSize?: number;
  MaxRows?: number;
  /** Row threshold at or below which all view rows are cached in memory (default 1,000). */
  MaxCachedRows?: number;
  ReadOnly?: boolean;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  Utilities?: ComponentUtilities;
  Callbacks?: ComponentCallbacks;
  SavedUserSettings?: Record<string, JsonValue>;
  OnSaveUserSettings?: (settings: Record<string, JsonValue>) => void;
  OnViewChanged?: (view: SimpleUserViewInfo) => void;
  OnViewTypeChanged?: (viewType: BuiltInViewTypeName) => void;
  OnBeforeRowSelect?: MJDataViewerProps['OnBeforeRowSelect'];
  OnAfterRowSelect?: MJDataViewerProps['OnAfterRowSelect'];
  OnBeforeRowActivate?: MJDataViewerProps['OnBeforeRowActivate'];
  OnAfterRowActivate?: MJDataViewerProps['OnAfterRowActivate'];
  OnBeforeCardActivate?: MJDataViewerProps['OnBeforeCardActivate'];
  OnAfterCardActivate?: MJDataViewerProps['OnAfterCardActivate'];
  OnBeforeExport?: MJDataViewerProps['OnBeforeExport'];
  OnAfterExport?: MJDataViewerProps['OnAfterExport'];
}

/** Props accepted by the L3R `<QueryViewer>` composite component. */
export interface MJQueryViewerProps {
  QueryID?: string;
  QueryName?: string;
  CategoryPath?: string;
  Parameters?: Record<string, JsonValue>;
  ViewType?: BuiltInViewTypeName | string;
  DisplayConfiguration?: IDisplayConfiguration | SimpleDisplayConfiguration | null;
  Config?: Readonly<Record<string, unknown>>;
  ShowQuerySwitcher?: boolean;
  ShowViewTypeSwitcher?: boolean;
  ShowParameterInputs?: boolean;
  /** Set to `false` to hide the user-facing Export menu control. Defaults to `true`. */
  ShowExport?: boolean;
  /** Optional explicit title used for downloaded export filenames. */
  ExportTitle?: string;
  PageSize?: number;
  MaxRows?: number;
  /** Row threshold at or below which all query rows are cached in memory (default 1,000). */
  MaxCachedRows?: number;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  Utilities?: ComponentUtilities;
  Callbacks?: ComponentCallbacks;
  SavedUserSettings?: Record<string, JsonValue>;
  OnSaveUserSettings?: (settings: Record<string, JsonValue>) => void;
  OnQueryChanged?: (query: SimpleQueryInfo) => void;
  OnViewTypeChanged?: (viewType: BuiltInViewTypeName) => void;
  OnBeforeRowSelect?: MJDataViewerProps['OnBeforeRowSelect'];
  OnAfterRowSelect?: MJDataViewerProps['OnAfterRowSelect'];
  OnBeforeRowActivate?: MJDataViewerProps['OnBeforeRowActivate'];
  OnAfterRowActivate?: MJDataViewerProps['OnAfterRowActivate'];
  OnBeforeCardActivate?: MJDataViewerProps['OnBeforeCardActivate'];
  OnAfterCardActivate?: MJDataViewerProps['OnAfterCardActivate'];
  OnBeforeExport?: MJDataViewerProps['OnBeforeExport'];
  OnAfterExport?: MJDataViewerProps['OnAfterExport'];
}

/** Complete `props.displays` registry injected into React/Skip components. */
export interface MJDisplayRegistry extends Omit<PureDisplayWidgetMap, 'Exportable'> {
  readonly Exportable: DisplayComponentFn<MJExportableProps>;
  readonly DataViewer: DisplayComponentFn<MJDataViewerProps>;
  readonly UserViewViewer: DisplayComponentFn<MJUserViewViewerProps>;
  readonly QueryViewer: DisplayComponentFn<MJQueryViewerProps>;
}

const VIEW_TYPE_COMPONENT_KEY: Readonly<Record<BuiltInViewTypeName, keyof PureDisplayWidgetMap>> = {
  Grid: 'DataGrid',
  Cards: 'CardGallery',
  Kanban: 'KanbanBoard',
  Chart: 'ChartDisplay',
  Pivot: 'PivotTable',
  Timeline: 'TimelineFeed',
  Gantt: 'GanttChart',
  Calendar: 'CalendarDisplay',
  Map: 'MapDisplay',
  Cluster: 'ClusterScatter',
  TagCloud: 'WordCloud',
  Graph: 'GraphDisplay',
  Hierarchy: 'HierarchyTree',
};

/** Canonical `MJ: View Types` UUIDs from `metadata/view-types/.view-types.json`. */
export const CANONICAL_VIEW_TYPE_IDS: Readonly<Record<BuiltInViewTypeName, string>> = {
  Grid: '964FF5F8-E907-42F8-97F7-ED9988FAB5F2',
  Cards: '0710F394-1FC4-4784-B1B1-9667DE2036E5',
  Timeline: 'BCD1C1B8-158A-45A4-9525-D4A2BC096AAF',
  Map: 'ECC439A3-2042-4B01-80B0-C64D267684BA',
  Calendar: 'E96278BA-C2FF-49CF-AFA6-5A2674A84526',
  Cluster: 'FBB362C5-05EE-4CE8-875B-037806392CDD',
  TagCloud: 'D817A859-720B-49C7-A0B3-BD8C6C23E189',
  Kanban: 'AA701F93-EA42-4368-BDDF-E7A7A40DA793',
  Chart: '01F114F2-FABF-4873-B278-93CD1C6C45FB',
  Pivot: '0AA349EF-CFA3-4525-AB22-65C99DB3D674',
  Gantt: '63588076-B0E1-4D0A-8B9C-298D0B412E32',
  Graph: 'F380BAAC-58FB-452C-A0C2-6D5000B88B29',
  Hierarchy: '9CD19632-AAEE-4FBC-BB75-622C22E6DD66',
};

const VIEW_TYPE_ALIASES: Readonly<Record<BuiltInViewTypeName, readonly string[]>> = {
  Grid: ['Grid', 'grid', 'table', 'GridViewType'],
  Cards: ['Cards', 'cards', 'card', 'CardsViewType'],
  Kanban: ['Kanban', 'kanban', 'KanbanViewType'],
  Chart: ['Chart', 'chart', 'ChartViewType'],
  Pivot: ['Pivot', 'pivot', 'PivotViewType'],
  Timeline: ['Timeline', 'timeline', 'TimelineViewType'],
  Gantt: ['Gantt', 'gantt', 'GanttViewType'],
  Calendar: ['Calendar', 'calendar', 'CalendarViewType'],
  Map: ['Map', 'map', 'MapViewType'],
  Cluster: ['Cluster', 'cluster', 'ClusterViewType'],
  TagCloud: ['TagCloud', 'tagcloud', 'tag_cloud', 'wordcloud', 'TagCloudViewType'],
  Graph: ['Graph', 'graph', 'GraphViewType'],
  Hierarchy: ['Hierarchy', 'hierarchy', 'tree', 'HierarchyViewType'],
};

const NORMALIZED_VIEW_TYPE_MAP: Readonly<Record<string, BuiltInViewTypeName>> = {
  grid: 'Grid',
  gridviewtype: 'Grid',
  table: 'Grid',
  cards: 'Cards',
  cardsviewtype: 'Cards',
  card: 'Cards',
  kanban: 'Kanban',
  kanbanviewtype: 'Kanban',
  chart: 'Chart',
  chartviewtype: 'Chart',
  pivot: 'Pivot',
  pivotviewtype: 'Pivot',
  timeline: 'Timeline',
  timelineviewtype: 'Timeline',
  gantt: 'Gantt',
  ganttviewtype: 'Gantt',
  calendar: 'Calendar',
  calendarviewtype: 'Calendar',
  map: 'Map',
  mapviewtype: 'Map',
  cluster: 'Cluster',
  clusterviewtype: 'Cluster',
  tagcloud: 'TagCloud',
  tagcloudviewtype: 'TagCloud',
  tag_cloud: 'TagCloud',
  wordcloud: 'TagCloud',
  graph: 'Graph',
  graphviewtype: 'Graph',
  hierarchy: 'Hierarchy',
  hierarchyviewtype: 'Hierarchy',
  tree: 'Hierarchy',
};

/**
 * Resolves a canonical `MJ: View Types` UUID, driver class name, or alias to a
 * `BuiltInViewTypeName`, returning `null` if unrecognized.
 */
export function ResolveDisplayTypeName(raw: string | null | undefined): BuiltInViewTypeName | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  for (const [name, id] of Object.entries(CANONICAL_VIEW_TYPE_IDS) as Array<[BuiltInViewTypeName, string]>) {
    if (UUIDsEqual(trimmed, id)) {
      return name;
    }
  }
  const lower = trimmed.toLowerCase();
  const suffix = lower.includes(':') ? lower.slice(lower.lastIndexOf(':') + 1) : lower;
  return NORMALIZED_VIEW_TYPE_MAP[lower] ?? NORMALIZED_VIEW_TYPE_MAP[suffix] ?? null;
}

/** Maps user-friendly names, driver classes, or canonical `MJ: View Types` UUIDs to `BuiltInViewTypeName`. */
export function NormalizeDisplayTypeName(
  raw: string | null | undefined,
  fallback: BuiltInViewTypeName = 'Grid',
): BuiltInViewTypeName {
  return ResolveDisplayTypeName(raw) ?? fallback;
}

function scrubRowsByDeniedSet(
  rows: readonly DisplayRecord[],
  denied: ReadonlySet<string>,
): DisplayRecord[] {
  if (denied.size === 0) {
    return [...rows];
  }
  return rows.map((row) => {
    const clean: Record<string, DisplayFieldValue> = {};
    for (const [key, value] of Object.entries(row)) {
      if (!denied.has(key.trim().toLowerCase())) {
        clean[key] = value;
      }
    }
    return clean;
  });
}

const TIEBREAK_SAMPLE_ROW_COUNT = 5; // Small head sample for inferring key tiebreak columns when schema metadata is absent

function resolveEntityPrimaryKeyNames(
  entityName: string | undefined,
  utilities: ComponentUtilities | undefined,
  sampleRows: readonly DisplayRecord[],
): string[] {
  if (entityName && utilities?.md?.Entities) {
    const entity = utilities.md.Entities.find((e) => e.Name === entityName);
    if (entity) {
      const fromPrimaryKeys = Array.isArray(entity.PrimaryKeys)
        ? entity.PrimaryKeys.map((pk) => pk.Name).filter((n): n is string => Boolean(n && n.trim()))
        : [];
      if (fromPrimaryKeys.length > 0) {
        return fromPrimaryKeys;
      }
      const fromFields = Array.isArray(entity.Fields)
        ? entity.Fields.filter((f) => f.IsPrimaryKey).map((f) => f.Name)
        : [];
      if (fromFields.length > 0) {
        return fromFields;
      }
    }
  }
  if (sampleRows.length > 0) {
    const inferred = InferDatasetSchema(sampleRows.slice(0, TIEBREAK_SAMPLE_ROW_COUNT), entityName ?? 'View');
    if (inferred.KeyFields && inferred.KeyFields.length > 0) {
      return [...inferred.KeyFields];
    }
  }
  return [];
}

function resolveQueryTiebreakKeyNames(
  schema: SimpleDatasetSchemaSummary | null | undefined,
  sampleRows: readonly DisplayRecord[],
  queryName?: string,
): string[] {
  if (schema) {
    const denied = new Set(
      (schema.Fields ?? [])
        .filter((f) => f.MJ?.IsDeniedByFLS)
        .map((f) => f.Name.toLowerCase()),
    );
    if (Array.isArray(schema.KeyFields) && schema.KeyFields.length > 0) {
      const allowed = schema.KeyFields.filter((k) => k && !denied.has(k.toLowerCase()));
      if (allowed.length > 0) return allowed;
    }
    const flaggedKeys = (schema.Fields ?? [])
      .filter((f) => f.IsKey && !f.MJ?.IsDeniedByFLS)
      .map((f) => f.Name);
    if (flaggedKeys.length > 0) return flaggedKeys;
    const inferredFromSchemaNames = InferDatasetSchema(
      sampleRows.slice(0, TIEBREAK_SAMPLE_ROW_COUNT),
      schema.Name || queryName || 'Query',
    );
    if (inferredFromSchemaNames.KeyFields && inferredFromSchemaNames.KeyFields.length > 0) {
      const schemaFieldMap = new Map((schema.Fields ?? []).map((f) => [f.Name.toLowerCase(), f]));
      const valid = inferredFromSchemaNames.KeyFields
        .map((k) => schemaFieldMap.get(k.toLowerCase()))
        .filter((f): f is NonNullable<typeof f> => Boolean(f && !f.MJ?.IsDeniedByFLS))
        .map((f) => f.Name);
      if (valid.length > 0) return valid;
    }
  }
  if (sampleRows.length > 0) {
    const inferred = InferDatasetSchema(sampleRows.slice(0, TIEBREAK_SAMPLE_ROW_COUNT), queryName ?? 'Query');
    if (inferred.KeyFields && inferred.KeyFields.length > 0) {
      return [...inferred.KeyFields];
    }
  }
  return [];
}

function resolveEffectiveSchema(
  data: readonly DisplayRecord[],
  schemaProp: MJDataViewerProps['Schema'],
  entityName: string | undefined,
  utilities: ComponentUtilities | undefined,
): IDatasetSchema {
  if (schemaProp && Array.isArray(schemaProp.Fields) && schemaProp.Fields.length > 0) {
    return schemaProp as IDatasetSchema;
  }
  if (entityName && utilities?.md?.Entities) {
    const entity = utilities.md.Entities.find((e) => e.Name === entityName);
    if (entity) {
      return EntitySchemaAdapter.FromEntity(entity);
    }
  }
  return InferDatasetSchema(data, entityName ?? 'Dataset');
}

function extractConfigForViewType(
  displayConfig: IDisplayConfiguration | SimpleDisplayConfiguration | null | undefined,
  viewType: BuiltInViewTypeName,
  explicitConfig?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const entries = displayConfig?.viewTypeConfigs;
  let stored: Record<string, unknown> = {};
  if (Array.isArray(entries) && entries.length > 0) {
    const canonicalId = CANONICAL_VIEW_TYPE_IDS[viewType];
    const aliases = [
      ...(VIEW_TYPE_ALIASES[viewType] ?? []),
      `vt-${viewType.toLowerCase()}`,
      `viewtype:${viewType.toLowerCase()}`,
    ];
    const match = FindViewTypeConfigEntry(entries, canonicalId, aliases);
    if (match && match.config && typeof match.config === 'object') {
      stored = match.config;
    }
  }
  return explicitConfig ? { ...stored, ...explicitConfig } : stored;
}

function createDataViewerComponent(
  reactLib: DisplayReactRuntime,
  pureWidgets: PureDisplayWidgetMap,
  exportMenuComponent: DisplayComponentFn<RuntimeExportMenuProps>,
): DisplayComponentFn<MJDataViewerProps> {
  const h = reactLib.createElement;

  return function DataViewer(props: MJDataViewerProps) {
    const {
      Data = [],
      Schema,
      EntityName,
      ViewType,
      DisplayConfiguration,
      Config,
      ShowViewTypeSwitcher = true,
      ShowExport = true,
      ExportTitle,
      GetExportRows,
      ReadOnly = false,
      SelectedKeys,
      GetRecordKey,
      AriaLabel,
      AriaLabelledBy,
      Summary,
      HideTableToggle,
      ClassName,
      Style,
      TestId = 'mj-data-viewer',
      EmptyLabel,
      Page,
      PageSize,
      TotalRowCount,
      ExternalPagination,
      ExternalSort,
      Sort,
      OnPageChange,
      OnSortChange,
      OnBeforeSortChange,
      Utilities,
      OnBeforeViewTypeChange,
      OnAfterViewTypeChange,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeRowActivate,
      OnAfterRowActivate,
      OnBeforeCardActivate,
      OnAfterCardActivate,
      OnBeforeCardMove,
      OnAfterCardMove,
      OnBeforeExport,
      OnAfterExport,
      OnStateChange,
    } = props;

    const resolvedSchema = reactLib.useMemo(
      () => resolveEffectiveSchema(Data, Schema, EntityName, Utilities),
      [Data, Schema, EntityName, Utilities],
    );

    const deniedFields = reactLib.useMemo(
      () => GetDeniedFieldSet(resolvedSchema),
      [resolvedSchema],
    );

    const safeData = reactLib.useMemo(
      () => scrubRowsByDeniedSet(Data, deniedFields),
      [Data, deniedFields],
    );

    const availability = reactLib.useMemo(
      () => EvaluateDisplayAvailability(resolvedSchema),
      [resolvedSchema],
    );

    const defaultViewType = reactLib.useMemo<BuiltInViewTypeName>(() => {
      const resolvedProp = ResolveDisplayTypeName(ViewType);
      if (resolvedProp) {
        return resolvedProp;
      }
      const legacyMode = (DisplayConfiguration as SimpleDisplayConfiguration | null | undefined)?.defaultMode;
      const resolvedLegacy = ResolveDisplayTypeName(legacyMode);
      if (resolvedLegacy) {
        return resolvedLegacy;
      }
      return 'Grid';
    }, [ViewType, DisplayConfiguration]);

    const [activeViewType, setActiveViewType] = reactLib.useState<BuiltInViewTypeName>(defaultViewType);
    const [hasUserSelectedViewType, setHasUserSelectedViewType] = reactLib.useState<boolean>(false);

    reactLib.useEffect(() => {
      const resolvedProp = ResolveDisplayTypeName(ViewType);
      if (resolvedProp) {
        setHasUserSelectedViewType(false);
        setActiveViewType(resolvedProp);
      }
    }, [ViewType]);

    reactLib.useEffect(() => {
      if (!hasUserSelectedViewType && defaultViewType !== activeViewType) {
        setActiveViewType(defaultViewType);
      }
    }, [defaultViewType, hasUserSelectedViewType]);

    const availableTypes = reactLib.useMemo<BuiltInViewTypeName[]>(() => {
      const enabled = Object.values(availability)
        .filter((item) => item.Available)
        .map((item) => item.ViewType);
      return enabled.length > 0 ? enabled : ['Grid'];
    }, [availability]);

    const handleSwitchViewType = (nextType: BuiltInViewTypeName) => {
      if (nextType === activeViewType) {
        return;
      }
      const beforeArgs = new BeforeViewTypeChangeEventArgs('DataViewer', activeViewType, nextType);
      OnBeforeViewTypeChange?.(beforeArgs);
      if (beforeArgs.Cancel) {
        AnnounceLive(beforeArgs.CancelReason?.trim() || `Switch to ${nextType} canceled.`, 'polite');
        return;
      }
      setHasUserSelectedViewType(true);
      setActiveViewType(nextType);
      OnAfterViewTypeChange?.(new AfterViewTypeChangeEventArgs('DataViewer', nextType));
      AnnounceLive(`Switched to ${nextType} view. Showing ${safeData.length} record(s).`, 'polite');
    };

    const activeConfig = reactLib.useMemo(
      () => extractConfigForViewType(DisplayConfiguration, activeViewType, Config),
      [DisplayConfiguration, activeViewType, Config],
    );

    const targetKey = VIEW_TYPE_COMPONENT_KEY[activeViewType] ?? 'DataGrid';
    const TargetWidget = pureWidgets[targetKey]!;
    const viewerHostRef = UseCompatibleRef<HTMLElement | null>(reactLib, null);

    const resolvedExportTitle =
      ExportTitle?.trim() ||
      AriaLabel?.trim() ||
      resolvedSchema.DisplayName?.trim() ||
      resolvedSchema.Name ||
      'Export';

    const isChartModality = activeViewType === 'Chart' || activeViewType === 'Cluster';
    const exportFormats: readonly ExportMenuFormat[] = isChartModality ? ['csv', 'xlsx', 'png'] : ['csv', 'xlsx'];

    const resolveFallbackColumns = (rows: readonly DisplayRecord[]): ExportColumnSpec[] => {
      const schemaFields = (resolvedSchema.Fields ?? []).filter(
        (f) => !deniedFields.has(f.Name.toLowerCase()),
      );
      if (schemaFields.length > 0) {
        const visible = ColumnLayoutEngine.ResolveDefaultVisibleFields(schemaFields);
        const ordered = ColumnLayoutEngine.SortFieldsByImportance(visible.length > 0 ? visible : schemaFields);
        return SchemaFieldsToExportColumns(ordered);
      }
      return InferExportColumnsFromRows(rows);
    };

    const handleViewerExport = async (format: ExportMenuFormat): Promise<{ Note?: string } | void> => {
      if (OnBeforeExport) {
        const beforeArgs = new BeforeViewerExportEventArgs('DataViewer', format);
        OnBeforeExport(beforeArgs);
        if (beforeArgs.Cancel) {
          AnnounceLive(beforeArgs.CancelReason?.trim() || `Export ${format.toUpperCase()} canceled.`, 'polite');
          return;
        }
      }

      const hostEl = viewerHostRef.current;
      const doc = hostEl?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
      const liveProvider = GetDisplayExportProvider(hostEl);

      if (format === 'png') {
        const source = liveProvider ? await liveProvider.ExportImageBlob() : hostEl;
        await ExecuteImageExportDownload(doc, source, resolvedExportTitle);
        OnAfterExport?.(new AfterViewerExportEventArgs('DataViewer', 'png', ''));
        return;
      }

      const scrubSnapshot = (snap: { readonly Columns: readonly ExportColumnSpec[]; readonly Rows: readonly DisplayRecord[] }) => {
        if (deniedFields.size === 0) return snap;
        return {
          Columns: snap.Columns.filter((c) => !deniedFields.has(c.Name.trim().toLowerCase())),
          Rows: scrubRowsByDeniedSet(snap.Rows, deniedFields),
        };
      };

      if (GetExportRows) {
        const fetched = await GetExportRows();
        const scrubbedRows = scrubRowsByDeniedSet(fetched.Rows, deniedFields);
        const projected = liveProvider?.GetExportSnapshotForRecords
          ? liveProvider.GetExportSnapshotForRecords(scrubbedRows)
          : null;
        const snapshot = scrubSnapshot(
          projected && projected.Columns.length > 0
            ? projected
            : {
                Columns:
                  liveProvider && liveProvider.GetExportSnapshot().Columns.length > 0
                    ? liveProvider.GetExportSnapshot().Columns
                    : resolveFallbackColumns(scrubbedRows),
                Rows: scrubbedRows,
              },
        );
        const payload = ExecuteTabularExportDownload(doc, format, snapshot, resolvedExportTitle);
        OnAfterExport?.(
          new AfterViewerExportEventArgs(
            'DataViewer',
            format,
            typeof payload.Content === 'string' ? payload.Content : '',
          ),
        );
        return fetched.Note ? { Note: fetched.Note } : undefined;
      }

      const snapshot = scrubSnapshot(
        liveProvider
          ? liveProvider.GetExportSnapshot()
          : { Columns: resolveFallbackColumns(safeData), Rows: safeData },
      );
      const payload = ExecuteTabularExportDownload(doc, format, snapshot, resolvedExportTitle);
      OnAfterExport?.(
        new AfterViewerExportEventArgs(
          'DataViewer',
          format,
          typeof payload.Content === 'string' ? payload.Content : '',
        ),
      );
    };

    const switcherNode = ShowViewTypeSwitcher && availableTypes.length > 1
      ? h(
          'div',
          {
            role: 'tablist',
            'aria-label': 'Display mode',
            style: {
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px',
            },
          },
          ...availableTypes.map((vt) => {
            const isSelected = vt === activeViewType;
            return h(
              'button',
              {
                key: vt,
                type: 'button',
                role: 'tab',
                'aria-selected': isSelected,
                tabIndex: isSelected ? 0 : -1,
                'data-testid': `mj-data-viewer-tab-${vt.toLowerCase()}`,
                onClick: () => handleSwitchViewType(vt),
                onKeyDown: (ev: { key: string; preventDefault: () => void; currentTarget?: { parentElement?: { querySelectorAll: (s: string) => ArrayLike<{ focus?: () => void }> } } }) => {
                  const idx = availableTypes.indexOf(vt);
                  let nextIdx = -1;
                  if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % availableTypes.length;
                  else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + availableTypes.length) % availableTypes.length;
                  else if (ev.key === 'Home') nextIdx = 0;
                  else if (ev.key === 'End') nextIdx = availableTypes.length - 1;
                  if (nextIdx >= 0) {
                    ev.preventDefault();
                    const nextType = availableTypes[nextIdx]!;
                    handleSwitchViewType(nextType);
                    const tabs = ev.currentTarget?.parentElement?.querySelectorAll('[role="tab"]');
                    tabs?.[nextIdx]?.focus?.();
                  }
                },
                style: {
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: isSelected ? 600 : 500,
                  borderRadius: 'var(--mj-display-radius, 6px)',
                  border: `1px solid ${isSelected ? 'var(--mj-display-accent, var(--mj-brand-primary))' : 'var(--mj-display-border, var(--mj-border-default))'}`,
                  background: isSelected ? 'var(--mj-display-bg-elevated, var(--mj-bg-surface))' : 'transparent',
                  color: isSelected ? 'var(--mj-display-accent, var(--mj-brand-primary))' : 'var(--mj-display-text-muted, var(--mj-text-secondary))',
                  cursor: 'pointer',
                },
              },
              vt,
            );
          }),
        )
      : null;

    const exportMenuNode =
      ShowExport !== false
        ? h(exportMenuComponent, {
            Label: resolvedExportTitle,
            Formats: exportFormats,
            OnExport: handleViewerExport,
          })
        : null;

    const switcherBar =
      switcherNode || exportMenuNode
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: switcherNode ? 'space-between' : 'flex-end',
                gap: '8px',
                marginBottom: '10px',
              },
            },
            switcherNode,
            exportMenuNode,
          )
        : null;

    const gridControlProps =
      targetKey === 'DataGrid'
        ? {
            ...(Page !== undefined ? { Page } : {}),
            ...(PageSize !== undefined ? { PageSize } : {}),
            ...(TotalRowCount !== undefined ? { TotalRowCount } : {}),
            ...(ExternalPagination !== undefined ? { ExternalPagination } : {}),
            ...(ExternalSort !== undefined ? { ExternalSort } : {}),
            ...(Sort !== undefined ? { Sort } : {}),
            ...(OnPageChange ? { OnPageChange } : {}),
            ...(OnSortChange ? { OnSortChange } : {}),
            ...(OnBeforeSortChange ? { OnBeforeSortChange } : {}),
          }
        : {};

    const widgetElement = h(TargetWidget, {
      Data: safeData,
      Schema: resolvedSchema,
      ...(deniedFields.size > 0 ? { DeniedFields: deniedFields } : {}),
      Config: activeConfig,
      ReadOnly,
      SelectedKeys,
      GetRecordKey,
      AriaLabel: AriaLabel ?? `${resolvedSchema.DisplayName ?? resolvedSchema.Name} ${activeViewType}`,
      AriaLabelledBy,
      Summary,
      HideTableToggle: HideTableToggle ?? availableTypes.includes('Grid'),
      ShowExport: false,
      EmptyLabel,
      ...gridControlProps,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeRowActivate,
      OnAfterRowActivate,
      OnBeforeCardActivate,
      OnAfterCardActivate,
      OnBeforeCardMove,
      OnAfterCardMove,
      OnStateChange,
    });

    return h(
      'div',
      {
        ref: (el: HTMLElement | null) => {
          viewerHostRef.current = el;
        },
        className: ClassName,
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          ...Style,
        },
        'data-testid': TestId,
        'data-view-type': activeViewType,
        'data-mj-ui-layer': 'L2R',
        'data-mj-ui-name': 'DataViewer',
      },
      switcherBar,
      widgetElement,
    );
  };
}

const EMPTY_SELECTED_KEYS: readonly string[] = [];

function createUserViewViewerComponent(
  reactLib: DisplayReactRuntime,
  dataViewer: DisplayComponentFn<MJDataViewerProps>,
): DisplayComponentFn<MJUserViewViewerProps> {
  const h = reactLib.createElement;

  return function UserViewViewer(props: MJUserViewViewerProps) {
    const {
      ViewID,
      ViewName,
      EntityName,
      ViewType,
      DisplayConfiguration,
      Config,
      ShowViewSwitcher = true,
      ShowViewTypeSwitcher = true,
      ShowFilterPills = true,
      ShowOpenInExplorer = true,
      ShowExport = true,
      ExportTitle,
      ExtraFilter,
      PageSize,
      MaxRows,
      MaxCachedRows,
      ReadOnly = false,
      ClassName,
      Style,
      AriaLabel,
      AriaLabelledBy,
      Summary,
      TestId = 'mj-user-view-viewer',
      Utilities,
      Callbacks,
      SavedUserSettings,
      OnSaveUserSettings,
      OnViewChanged,
      OnViewTypeChanged,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeRowActivate,
      OnAfterRowActivate,
      OnBeforeCardActivate,
      OnAfterCardActivate,
      OnBeforeExport,
      OnAfterExport,
    } = props;

    const savedSettingViewType =
      SavedUserSettings && typeof SavedUserSettings['viewType'] === 'string'
        ? SavedUserSettings['viewType']
        : SavedUserSettings && typeof SavedUserSettings['viewMode'] === 'string'
          ? SavedUserSettings['viewMode']
          : undefined;

    const [selectedViewId, setSelectedViewId] = reactLib.useState<string | undefined>(ViewID);
    const [activeView, setActiveView] = reactLib.useState<SimpleUserViewInfo | null>(null);
    const [availableViews, setAvailableViews] = reactLib.useState<SimpleUserViewInfo[]>([]);
    const [activeFilter, setActiveFilter] = reactLib.useState<SimpleUserViewInfo['FilterState']>(null);
    const [draftStateByView, setDraftStateByView] = reactLib.useState<
      Record<string, { filter: SimpleUserViewInfo['FilterState']; edited: boolean; revision: number }>
    >({});
    const [selectedDisplayMode, setSelectedDisplayMode] = reactLib.useState<BuiltInViewTypeName | null>(null);
    const viewSampleRowsRef = UseCompatibleRef<readonly DisplayRecord[]>(reactLib, []);
    const activeViewRef = UseCompatibleRef<SimpleUserViewInfo | null>(reactLib, null);
    activeViewRef.current = activeView;

    const currentViewKey = reactLib.useMemo(() => {
      if (selectedViewId && selectedViewId.trim().length > 0) {
        return `id:${selectedViewId.trim().toLowerCase()}`;
      }
      if (ViewName && ViewName.trim().length > 0) {
        return `name:${ViewName.trim().toLowerCase()}`;
      }
      if (EntityName && EntityName.trim().length > 0) {
        return `entity:${EntityName.trim().toLowerCase()}`;
      }
      return '';
    }, [selectedViewId, ViewName, EntityName]);

    const currentDraft = currentViewKey ? draftStateByView[currentViewKey] : undefined;
    const activeDraftEdited = Boolean(currentDraft?.edited);
    const activeDraftFilter = activeDraftEdited ? (currentDraft?.filter ?? null) : null;
    const activeDraftRevision = activeDraftEdited ? (currentDraft?.revision ?? 0) : 0;

    reactLib.useEffect(() => {
      setSelectedViewId(ViewID);
    }, [ViewID]);

    // Reset manual display-tab override when switching views or when explicit ViewType prop changes
    reactLib.useEffect(() => {
      setSelectedDisplayMode(null);
    }, [currentViewKey, ViewType]);

    reactLib.useEffect(() => {
      if (!activeDraftEdited) {
        setActiveFilter(activeView?.ID && currentViewKey === `id:${activeView.ID.trim().toLowerCase()}` ? (activeView.FilterState ?? null) : null);
      }
    }, [currentViewKey]);

    const configPageSize =
      Config && typeof Config['pageSize'] === 'number' && Config['pageSize'] > 0
        ? Math.floor(Config['pageSize'])
        : undefined;
    const initialPageSize =
      configPageSize ??
      (typeof PageSize === 'number' && PageSize > 0 ? Math.floor(PageSize) : DEFAULT_VIEWER_PAGE_SIZE);
    const effectiveCacheLimit =
      typeof MaxCachedRows === 'number' && MaxCachedRows > 0
        ? Math.floor(MaxCachedRows)
        : typeof MaxRows === 'number' && MaxRows > 0
          ? Math.floor(MaxRows)
          : DEFAULT_VIEWER_MAX_CACHED_ROWS;
    const explicitMaxNonGridRows = typeof MaxRows === 'number' && MaxRows > 0 ? Math.floor(MaxRows) : undefined;

    const resetKey = reactLib.useMemo(
      () =>
        [
          selectedViewId ?? '',
          selectedViewId ? '' : (ViewName ?? ''),
          EntityName ?? '',
          ExtraFilter ?? '',
          activeDraftEdited ? String(activeDraftRevision) : '0',
          activeDraftEdited ? StableSerializeViewerValue(activeDraftFilter) : '',
        ].join('|'),
      [selectedViewId, ViewName, EntityName, ExtraFilter, activeDraftEdited, activeDraftRevision, activeDraftFilter],
    );

    const [resetSelectionKeys, setResetSelectionKeys] = reactLib.useState<readonly string[] | undefined>(undefined);
    const lastSelectionResetKeyRef = UseCompatibleRef<string>(reactLib, resetKey);
    reactLib.useEffect(() => {
      if (lastSelectionResetKeyRef.current !== resetKey) {
        lastSelectionResetKeyRef.current = resetKey;
        setResetSelectionKeys(EMPTY_SELECTED_KEYS);
      }
    }, [resetKey]);
    reactLib.useEffect(() => {
      if (resetSelectionKeys !== undefined) {
        setResetSelectionKeys(undefined);
      }
    }, [resetSelectionKeys]);

    const adaptive = UseAdaptivePagedDataset<{ View: SimpleUserViewInfo | null }>(reactLib, {
      Enabled: Boolean(Utilities?.views && (selectedViewId || ViewName || EntityName)),
      ResetKey: resetKey,
      InitialPageSize: initialPageSize,
      MaxCachedRows: effectiveCacheLimit,
      MaxNonGridRows: explicitMaxNonGridRows,
      FetchPage: async (req) => {
        const isDraftEmpty =
          !activeDraftFilter ||
          !Array.isArray(activeDraftFilter.filters) ||
          activeDraftFilter.filters.length === 0;
        const pkFields = req.Sort
          ? resolveEntityPrimaryKeyNames(activeViewRef.current?.Entity ?? EntityName, Utilities, viewSampleRowsRef.current)
          : undefined;
        const result = await Utilities!.views!.ExecuteView({
          viewId: selectedViewId,
          viewName: selectedViewId ? undefined : ViewName,
          entityName: EntityName,
          extraFilter: ExtraFilter ?? null,
          draftFilter: activeDraftEdited ? activeDraftFilter : null,
          replaceViewWhereClause: activeDraftEdited && isDraftEmpty ? true : undefined,
          orderBy: BuildViewOrderByClause(req.Sort, pkFields) ?? null,
          startRow: req.StartRow,
          maxRows: req.MaxRows,
        });
        const rv = result.RunViewResult;
        const rows = (rv.Results ?? []) as DisplayRecord[];
        if (rows.length > 0 && req.IsInitialLoad) {
          viewSampleRowsRef.current = rows;
        }
        const total =
          typeof result.TotalRowCount === 'number'
            ? result.TotalRowCount
            : typeof rv.TotalRowCount === 'number'
              ? rv.TotalRowCount
              : null;
        return {
          Success: Boolean(rv.Success),
          Rows: rows,
          TotalRowCount: total,
          ErrorMessage: rv.ErrorMessage || undefined,
          Metadata: { View: result.View ?? null },
        };
      },
      OnMetadataLoaded: (meta, isInitialLoad) => {
        if (meta.View) {
          setActiveView(meta.View);
          setActiveFilter(activeDraftEdited ? activeDraftFilter : (meta.View.FilterState ?? null));
          if (isInitialLoad) {
            OnViewChanged?.(meta.View);
          }
        } else {
          setActiveView(null);
          setActiveFilter(activeDraftEdited ? activeDraftFilter : null);
        }
      },
    });

    const listEntity = EntityName || activeView?.Entity;
    reactLib.useEffect(() => {
      let active = true;
      const loadViews = async () => {
        if (!ShowViewSwitcher || !listEntity || !Utilities?.views?.ListViewsForEntity) {
          return;
        }
        try {
          const list = await Utilities.views.ListViewsForEntity(listEntity);
          if (active) {
            setAvailableViews(list);
          }
        } catch {
          // Non-fatal: view switcher remains hidden/unchanged
        }
      };
      void loadViews();
      return () => {
        active = false;
      };
    }, [ShowViewSwitcher, listEntity, Utilities]);

    const handleSwitchSavedView = (nextViewId: string | undefined) => {
      const nextKey = nextViewId && nextViewId.trim().length > 0 ? `id:${nextViewId.trim().toLowerCase()}` : '';
      if (nextKey !== currentViewKey) {
        setDraftStateByView((prev) => {
          if (!(currentViewKey in prev)) return prev;
          const next = { ...prev };
          delete next[currentViewKey];
          return next;
        });
        setActiveFilter(null);
      }
      setSelectedViewId(nextViewId);
    };

    const handleRemovePill = (pillPath: readonly number[]) => {
      if (!Utilities?.views?.RemoveFilterPill || !currentViewKey) {
        return;
      }
      const nextFilter = Utilities.views.RemoveFilterPill(activeFilter, pillPath);
      setActiveFilter(nextFilter);
      setDraftStateByView((prev) => ({
        ...prev,
        [currentViewKey]: {
          filter: nextFilter,
          edited: true,
          revision: (prev[currentViewKey]?.revision ?? 0) + 1,
        },
      }));
    };

    const pills = reactLib.useMemo(() => {
      if (!ShowFilterPills || !activeFilter || !Utilities?.views?.BuildFilterPills) {
        return [];
      }
      return Utilities.views.BuildFilterPills(activeFilter);
    }, [ShowFilterPills, activeFilter, Utilities]);

    const header = h(
      'div',
      {
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          padding: '8px 12px',
          background: 'var(--mj-display-bg, var(--mj-bg-surface))',
          border: '1px solid var(--mj-display-border, var(--mj-border-default))',
          borderRadius: 'var(--mj-display-radius, 8px)',
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        h(
          'strong',
          { style: { fontSize: '14px', color: 'var(--mj-display-text, var(--mj-text-primary))' } },
          activeView?.Name ?? ViewName ?? EntityName ?? 'Saved View',
        ),
        activeView?.Entity || EntityName
          ? h(
              'span',
              { style: { fontSize: '12px', color: 'var(--mj-display-text-muted, var(--mj-text-secondary))' } },
              `(${activeView?.Entity ?? EntityName})`,
            )
          : null,
        ShowViewSwitcher && availableViews.length > 0
          ? h(
              'select',
              {
                'aria-label': 'Select Saved View',
                value: selectedViewId ?? activeView?.ID ?? '',
                onChange: (event: { target: { value: string } }) => handleSwitchSavedView(event.target.value || undefined),
                style: {
                  padding: '4px 8px',
                  fontSize: '12px',
                  border: '1px solid var(--mj-display-border, var(--mj-border-default))',
                  borderRadius: '4px',
                },
              },
              ...availableViews.map((view) => h('option', { key: view.ID, value: view.ID }, view.Name)),
            )
          : null,
      ),
      ShowOpenInExplorer && Callbacks?.OpenUserView
        ? h(
            'button',
            {
              type: 'button',
              onClick: () =>
                Callbacks.OpenUserView?.({
                  viewId: selectedViewId ?? activeView?.ID,
                  viewName: selectedViewId ? undefined : ViewName,
                  entityName: activeView?.Entity ?? EntityName,
                }),
              style: {
                padding: '4px 10px',
                fontSize: '12px',
                color: 'var(--mj-display-accent, var(--mj-brand-primary))',
                border: '1px solid var(--mj-display-accent, var(--mj-brand-primary))',
                borderRadius: '4px',
                background: 'transparent',
                cursor: 'pointer',
              },
            },
            'Open in Explorer',
          )
        : null,
    );

    const pillBar = pills.length > 0
      ? h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
          ...pills.map((pill) =>
            h(
              'span',
              {
                key: pill.Id,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '2px 8px',
                  fontSize: '11px',
                  borderRadius: '999px',
                  border: '1px solid var(--mj-display-border, var(--mj-border-default))',
                  background: 'var(--mj-display-bg-subtle, var(--mj-bg-surface-hover))',
                  color: 'var(--mj-display-text, var(--mj-text-primary))',
                },
              },
              pill.Label,
              pill.Removable && Utilities?.views?.RemoveFilterPill
                ? h(
                    'button',
                    {
                      type: 'button',
                      'aria-label': `Remove filter ${pill.Label}`,
                      onClick: () => handleRemovePill(pill.Path),
                      style: { border: 0, background: 'transparent', cursor: 'pointer', padding: '0 2px' },
                    },
                    '×',
                  )
                : null,
            ),
          ),
        )
      : null;

    const statusNode = adaptive.ErrorMessage
      ? h(
          'div',
          {
            role: 'alert',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              padding: '8px 12px',
              borderRadius: 'var(--mj-display-radius, 6px)',
              border: '1px solid var(--mj-status-error)',
              color: 'var(--mj-status-error)',
              fontSize: '13px',
            },
          },
          h('span', null, adaptive.ErrorMessage),
          adaptive.HasFailedPage
            ? h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'mj-viewer-retry-btn',
                  onClick: () => adaptive.RetryLastFailed(),
                  style: {
                    padding: '3px 10px',
                    fontSize: '12px',
                    borderRadius: '4px',
                    border: '1px solid var(--mj-status-error)',
                    background: 'transparent',
                    color: 'var(--mj-status-error)',
                    cursor: 'pointer',
                  },
                },
                'Retry',
              )
            : null,
        )
      : adaptive.Loading
        ? h('div', { role: 'status', style: { color: 'var(--mj-display-text-muted)', fontSize: '13px' } }, 'Loading view...')
        : null;

    const effectiveViewDisplayConfig = DisplayConfiguration ?? activeView?.DisplayState ?? null;
    const effectiveViewType =
      savedSettingViewType ??
      ViewType ??
      activeView?.ViewTypeID ??
      (effectiveViewDisplayConfig as SimpleDisplayConfiguration | null | undefined)?.defaultMode ??
      undefined;
    const resolvedDisplayType = selectedDisplayMode ?? ResolveDisplayTypeName(effectiveViewType) ?? 'Grid';
    const isGridMode = resolvedDisplayType === 'Grid';
    const isPartialMode = adaptive.CacheMode === 'partial';
    const showPartialNotice =
      adaptive.CacheMode !== 'loading' &&
      adaptive.TotalRowCount > 0 &&
      (isPartialMode || (!isGridMode && adaptive.AllRowsForNonGrid.length < adaptive.TotalRowCount));

    const partialNoticeNode =
      showPartialNotice
        ? h(
            'div',
            {
              role: 'status',
              'data-testid': 'mj-viewer-partial-notice',
              style: {
                padding: '6px 10px',
                fontSize: '12px',
                borderRadius: 'var(--mj-display-radius, 6px)',
                border: '1px solid var(--mj-status-info-border, var(--mj-display-border, var(--mj-border-default)))',
                background: 'var(--mj-display-bg-subtle, var(--mj-bg-surface-card))',
                color: 'var(--mj-display-text-muted, var(--mj-text-secondary))',
              },
            },
            FormatPartialResultsNotice({
              CurrentPage: adaptive.CurrentPage,
              PageSize: adaptive.PageSize,
              TotalRowCount: adaptive.TotalRowCount,
              PageRowCount: adaptive.PageRows.length,
              NonGridRowCount: adaptive.AllRowsForNonGrid.length,
              IsGridView: isGridMode,
            }),
          )
        : null;

    const effectiveConfigWithPageSize = reactLib.useMemo(
      () => ({ showPager: true, ...(Config ?? {}), pageSize: adaptive.PageSize }),
      [Config, adaptive.PageSize],
    );

    return h(
      'div',
      {
        className: ClassName,
        style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', ...Style },
        'data-testid': TestId,
        'data-cache-mode': adaptive.CacheMode,
      },
      header,
      pillBar,
      partialNoticeNode,
      statusNode,
      h(dataViewer, {
        Data: isGridMode
          ? (isPartialMode ? adaptive.PageRows : adaptive.AllCachedRows)
          : adaptive.AllRowsForNonGrid,
        EntityName: activeView?.Entity ?? EntityName,
        ViewType: resolvedDisplayType,
        DisplayConfiguration: effectiveViewDisplayConfig,
        Config: effectiveConfigWithPageSize,
        ShowViewTypeSwitcher,
        ShowExport,
        ExportTitle: ExportTitle ?? activeView?.Name ?? ViewName ?? EntityName ?? 'View',
        GetExportRows: () => adaptive.FetchAllRowsForExport('view'),
        ReadOnly,
        ...(resetSelectionKeys !== undefined ? { SelectedKeys: resetSelectionKeys } : {}),
        Page: adaptive.CurrentPage,
        PageSize: adaptive.PageSize,
        TotalRowCount: isPartialMode ? adaptive.TotalRowCount : undefined,
        ExternalPagination: isPartialMode,
        ExternalSort: isPartialMode,
        Sort: ToGridSortState(adaptive.ActiveSort),
        OnPageChange: (args: { Page: number; PageSize: number }) => adaptive.HandlePageChange(args.Page, args.PageSize),
        OnSortChange: (args: { FieldName: string | null; Direction: 'asc' | 'desc' | null }) =>
          adaptive.HandleSortChange(args.FieldName, args.Direction),
        AriaLabel,
        AriaLabelledBy,
        Summary,
        Utilities,
        Callbacks,
        OnAfterViewTypeChange: (args: AfterViewTypeChangeEventArgs) => {
          setSelectedDisplayMode(args.ViewType);
          OnViewTypeChanged?.(args.ViewType);
          OnSaveUserSettings?.({ ...(SavedUserSettings ?? {}), viewType: args.ViewType });
        },
        OnBeforeRowSelect,
        OnAfterRowSelect,
        OnBeforeRowActivate,
        OnAfterRowActivate,
        OnBeforeCardActivate,
        OnAfterCardActivate,
        OnBeforeExport,
        OnAfterExport,
      }),
    );
  };
}

function createQueryViewerComponent(
  reactLib: DisplayReactRuntime,
  dataViewer: DisplayComponentFn<MJDataViewerProps>,
): DisplayComponentFn<MJQueryViewerProps> {
  const h = reactLib.createElement;

  return function QueryViewer(props: MJQueryViewerProps) {
    const {
      QueryID,
      QueryName,
      CategoryPath,
      Parameters,
      ViewType,
      DisplayConfiguration,
      Config,
      ShowQuerySwitcher = false,
      ShowViewTypeSwitcher = true,
      ShowExport = true,
      ExportTitle,
      PageSize,
      MaxRows,
      MaxCachedRows,
      ClassName,
      Style,
      AriaLabel,
      AriaLabelledBy,
      Summary,
      TestId = 'mj-query-viewer',
      Utilities,
      Callbacks,
      SavedUserSettings,
      OnSaveUserSettings,
      OnQueryChanged,
      OnViewTypeChanged,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeRowActivate,
      OnAfterRowActivate,
      OnBeforeCardActivate,
      OnAfterCardActivate,
      OnBeforeExport,
      OnAfterExport,
    } = props;

    const savedSettingViewType =
      SavedUserSettings && typeof SavedUserSettings['viewType'] === 'string'
        ? SavedUserSettings['viewType']
        : undefined;

    const [selectedQueryId, setSelectedQueryId] = reactLib.useState<string | undefined>(QueryID);
    const [activeQuery, setActiveQuery] = reactLib.useState<SimpleQueryInfo | null>(null);
    const [availableQueries, setAvailableQueries] = reactLib.useState<SimpleQueryInfo[]>([]);
    const [schema, setSchema] = reactLib.useState<SimpleDatasetSchemaSummary | null>(null);
    const [displayConfig, setDisplayConfig] = reactLib.useState<SimpleDisplayConfiguration | null>(null);
    const [selectedDisplayMode, setSelectedDisplayMode] = reactLib.useState<BuiltInViewTypeName | null>(null);
    const querySchemaRef = UseCompatibleRef<SimpleDatasetSchemaSummary | null>(reactLib, null);
    querySchemaRef.current = schema;
    const querySampleRowsRef = UseCompatibleRef<readonly DisplayRecord[]>(reactLib, []);

    reactLib.useEffect(() => {
      setSelectedQueryId(QueryID);
    }, [QueryID]);

    // Reset manual display-tab override when switching saved queries or when explicit ViewType changes
    reactLib.useEffect(() => {
      setSelectedDisplayMode(null);
    }, [selectedQueryId, QueryName, CategoryPath, ViewType]);

    const configPageSize =
      Config && typeof Config['pageSize'] === 'number' && Config['pageSize'] > 0
        ? Math.floor(Config['pageSize'])
        : undefined;
    const initialPageSize =
      configPageSize ??
      (typeof PageSize === 'number' && PageSize > 0 ? Math.floor(PageSize) : DEFAULT_VIEWER_PAGE_SIZE);
    const effectiveCacheLimit =
      typeof MaxCachedRows === 'number' && MaxCachedRows > 0
        ? Math.floor(MaxCachedRows)
        : typeof MaxRows === 'number' && MaxRows > 0
          ? Math.floor(MaxRows)
          : DEFAULT_VIEWER_MAX_CACHED_ROWS;
    const explicitMaxNonGridRows = typeof MaxRows === 'number' && MaxRows > 0 ? Math.floor(MaxRows) : undefined;

    const serializedParameters = reactLib.useMemo(() => StableSerializeViewerValue(Parameters), [Parameters]);
    const resetKey = reactLib.useMemo(
      () =>
        [
          selectedQueryId ?? '',
          selectedQueryId ? '' : (QueryName ?? ''),
          CategoryPath ?? '',
          serializedParameters,
        ].join('|'),
      [selectedQueryId, QueryName, CategoryPath, serializedParameters],
    );

    const [resetSelectionKeys, setResetSelectionKeys] = reactLib.useState<readonly string[] | undefined>(undefined);
    const lastSelectionResetKeyRef = UseCompatibleRef<string>(reactLib, resetKey);
    reactLib.useEffect(() => {
      if (lastSelectionResetKeyRef.current !== resetKey) {
        lastSelectionResetKeyRef.current = resetKey;
        setResetSelectionKeys(EMPTY_SELECTED_KEYS);
      }
    }, [resetKey]);
    reactLib.useEffect(() => {
      if (resetSelectionKeys !== undefined) {
        setResetSelectionKeys(undefined);
      }
    }, [resetSelectionKeys]);

    const adaptive = UseAdaptivePagedDataset<{
      Query: SimpleQueryInfo | null;
      Schema: SimpleDatasetSchemaSummary | null;
      DisplayConfiguration: SimpleDisplayConfiguration | null;
    }>(reactLib, {
      Enabled: Boolean(Utilities?.queries && (selectedQueryId || QueryName)),
      ResetKey: resetKey,
      InitialPageSize: initialPageSize,
      MaxCachedRows: effectiveCacheLimit,
      MaxNonGridRows: explicitMaxNonGridRows,
      RecoverOnOrderByRefusal: true,
      FetchPage: async (req) => {
        const tiebreakKeys = req.Sort
          ? resolveQueryTiebreakKeyNames(querySchemaRef.current, querySampleRowsRef.current, QueryName)
          : undefined;
        const orderBy = BuildQueryOrderByClauses(req.Sort, tiebreakKeys);
        const result = await Utilities!.queries!.ExecuteQuery({
          queryId: selectedQueryId,
          queryName: selectedQueryId ? undefined : QueryName,
          categoryPath: CategoryPath,
          parameters: Parameters,
          startRow: req.StartRow,
          maxRows: req.MaxRows,
          ...(orderBy ? { orderBy } : {}),
        });
        const rq = result.RunQueryResult;
        const rows = (rq.Results ?? []) as DisplayRecord[];
        if (rows.length > 0 && req.IsInitialLoad) {
          querySampleRowsRef.current = rows;
        }
        const total =
          typeof result.TotalRowCount === 'number'
            ? result.TotalRowCount
            : typeof rq.TotalRowCount === 'number'
              ? rq.TotalRowCount
              : null;
        return {
          Success: Boolean(rq.Success),
          Rows: rows,
          TotalRowCount: total,
          ErrorMessage: rq.ErrorMessage || undefined,
          Metadata: {
            Query: result.Query ?? null,
            Schema: result.Schema ?? null,
            DisplayConfiguration: result.DisplayConfiguration ?? null,
          },
        };
      },
      OnMetadataLoaded: (meta, isInitialLoad) => {
        setSchema(meta.Schema);
        setDisplayConfig(meta.DisplayConfiguration);
        if (meta.Query) {
          setActiveQuery(meta.Query);
          if (isInitialLoad) {
            OnQueryChanged?.(meta.Query);
          }
        }
      },
    });

    reactLib.useEffect(() => {
      let active = true;
      const loadQueries = async () => {
        if (!ShowQuerySwitcher || !Utilities?.queries?.ListQueries) {
          return;
        }
        try {
          const list = await Utilities.queries.ListQueries();
          if (active) {
            setAvailableQueries(list);
          }
        } catch {
          // Non-fatal: query switcher remains hidden/unchanged
        }
      };
      void loadQueries();
      return () => {
        active = false;
      };
    }, [ShowQuerySwitcher, Utilities]);

    const header = h(
      'div',
      {
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          padding: '8px 12px',
          background: 'var(--mj-display-bg, var(--mj-bg-surface))',
          border: '1px solid var(--mj-display-border, var(--mj-border-default))',
          borderRadius: 'var(--mj-display-radius, 8px)',
        },
      },
      h(
        'strong',
        { style: { fontSize: '14px', color: 'var(--mj-display-text, var(--mj-text-primary))' } },
        activeQuery?.Name ?? QueryName ?? 'Saved Query',
      ),
      ShowQuerySwitcher && availableQueries.length > 0
        ? h(
            'select',
            {
              'aria-label': 'Select Saved Query',
              value: selectedQueryId ?? activeQuery?.ID ?? '',
              onChange: (event: { target: { value: string } }) => setSelectedQueryId(event.target.value || undefined),
              style: {
                padding: '4px 8px',
                fontSize: '12px',
                border: '1px solid var(--mj-display-border, var(--mj-border-default))',
                borderRadius: '4px',
              },
            },
            ...availableQueries.map((query) => h('option', { key: query.ID, value: query.ID }, query.Name)),
          )
        : null,
    );

    const statusNode = adaptive.ErrorMessage
      ? h(
          'div',
          {
            role: 'alert',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              padding: '8px 12px',
              borderRadius: 'var(--mj-display-radius, 6px)',
              border: '1px solid var(--mj-status-error)',
              color: 'var(--mj-status-error)',
              fontSize: '13px',
            },
          },
          h('span', null, adaptive.ErrorMessage),
          adaptive.HasFailedPage
            ? h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'mj-viewer-retry-btn',
                  onClick: () => adaptive.RetryLastFailed(),
                  style: {
                    padding: '3px 10px',
                    fontSize: '12px',
                    borderRadius: '4px',
                    border: '1px solid var(--mj-status-error)',
                    background: 'transparent',
                    color: 'var(--mj-status-error)',
                    cursor: 'pointer',
                  },
                },
                'Retry',
              )
            : null,
        )
      : adaptive.Loading
        ? h('div', { role: 'status', style: { color: 'var(--mj-display-text-muted)', fontSize: '13px' } }, 'Loading query...')
        : null;

    const noticeNode = adaptive.NoticeMessage
      ? h(
          'div',
          {
            role: 'status',
            'data-testid': 'mj-viewer-notice',
            style: {
              padding: '6px 10px',
              fontSize: '12px',
              borderRadius: 'var(--mj-display-radius, 6px)',
              border: '1px solid var(--mj-status-warning-border, var(--mj-display-border, var(--mj-border-default)))',
              background: 'var(--mj-display-bg-subtle, var(--mj-bg-surface-card))',
              color: 'var(--mj-display-text, var(--mj-text-primary))',
            },
          },
          adaptive.NoticeMessage,
        )
      : null;

    const effectiveQueryDisplayConfig = DisplayConfiguration ?? displayConfig ?? activeQuery?.DisplayState ?? null;
    const effectiveQueryViewType =
      savedSettingViewType ??
      ViewType ??
      activeQuery?.ViewTypeID ??
      (effectiveQueryDisplayConfig as SimpleDisplayConfiguration | null | undefined)?.defaultMode ??
      undefined;
    const resolvedDisplayType = selectedDisplayMode ?? ResolveDisplayTypeName(effectiveQueryViewType) ?? 'Grid';
    const isGridMode = resolvedDisplayType === 'Grid';
    const isPartialMode = adaptive.CacheMode === 'partial';
    const showPartialNotice =
      adaptive.CacheMode !== 'loading' &&
      adaptive.TotalRowCount > 0 &&
      (isPartialMode || (!isGridMode && adaptive.AllRowsForNonGrid.length < adaptive.TotalRowCount));

    const partialNoticeNode =
      showPartialNotice
        ? h(
            'div',
            {
              role: 'status',
              'data-testid': 'mj-viewer-partial-notice',
              style: {
                padding: '6px 10px',
                fontSize: '12px',
                borderRadius: 'var(--mj-display-radius, 6px)',
                border: '1px solid var(--mj-status-info-border, var(--mj-display-border, var(--mj-border-default)))',
                background: 'var(--mj-display-bg-subtle, var(--mj-bg-surface-card))',
                color: 'var(--mj-display-text-muted, var(--mj-text-secondary))',
              },
            },
            FormatPartialResultsNotice({
              CurrentPage: adaptive.CurrentPage,
              PageSize: adaptive.PageSize,
              TotalRowCount: adaptive.TotalRowCount,
              PageRowCount: adaptive.PageRows.length,
              NonGridRowCount: adaptive.AllRowsForNonGrid.length,
              IsGridView: isGridMode,
            }),
          )
        : null;

    const effectiveConfigWithPageSize = reactLib.useMemo(
      () => ({ showPager: true, ...(Config ?? {}), pageSize: adaptive.PageSize }),
      [Config, adaptive.PageSize],
    );

    return h(
      'div',
      {
        className: ClassName,
        style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', ...Style },
        'data-testid': TestId,
        'data-cache-mode': adaptive.CacheMode,
      },
      header,
      partialNoticeNode,
      noticeNode,
      statusNode,
      h(dataViewer, {
        Data: isGridMode
          ? (isPartialMode ? adaptive.PageRows : adaptive.AllCachedRows)
          : adaptive.AllRowsForNonGrid,
        Schema: schema,
        ViewType: resolvedDisplayType,
        DisplayConfiguration: effectiveQueryDisplayConfig,
        Config: effectiveConfigWithPageSize,
        ShowViewTypeSwitcher,
        ShowExport,
        ExportTitle: ExportTitle ?? activeQuery?.Name ?? QueryName ?? 'Saved Query',
        GetExportRows: () => adaptive.FetchAllRowsForExport('query'),
        ReadOnly: true,
        ...(resetSelectionKeys !== undefined ? { SelectedKeys: resetSelectionKeys } : {}),
        Page: adaptive.CurrentPage,
        PageSize: adaptive.PageSize,
        TotalRowCount: isPartialMode ? adaptive.TotalRowCount : undefined,
        ExternalPagination: isPartialMode,
        ExternalSort: isPartialMode,
        Sort: ToGridSortState(adaptive.ActiveSort),
        OnPageChange: (args: { Page: number; PageSize: number }) => adaptive.HandlePageChange(args.Page, args.PageSize),
        OnSortChange: (args: { FieldName: string | null; Direction: 'asc' | 'desc' | null }) =>
          adaptive.HandleSortChange(args.FieldName, args.Direction),
        AriaLabel,
        AriaLabelledBy,
        Summary,
        Utilities,
        Callbacks,
        OnAfterViewTypeChange: (args: AfterViewTypeChangeEventArgs) => {
          setSelectedDisplayMode(args.ViewType);
          OnViewTypeChanged?.(args.ViewType);
          OnSaveUserSettings?.({ ...(SavedUserSettings ?? {}), viewType: args.ViewType });
        },
        OnBeforeRowSelect,
        OnAfterRowSelect,
        OnBeforeRowActivate,
        OnAfterRowActivate,
        OnBeforeCardActivate,
        OnAfterCardActivate,
        OnBeforeExport,
        OnAfterExport,
      }),
    );
  };
}

/**
 * Constructs the full `props.displays` registry combining all 13 pure L1R display widgets
 * (+ `RecordCard`, `TreeView`) with MJ-aware `<DataViewer>` (`L2R`), `<UserViewViewer>` (`L3R`),
 * and `<QueryViewer>` (`L3R`).
 */
export function CreateMJDisplayRegistry(
  reactLib: DisplayReactRuntime,
  pureWidgets: PureDisplayWidgetMap,
): MJDisplayRegistry {
  const exportMenu = CreateRuntimeExportMenuComponent(reactLib);
  const Exportable = (pureWidgets.Exportable ??
    CreateRuntimeExportableComponent(reactLib, exportMenu)) as DisplayComponentFn<MJExportableProps>;
  const DataViewer = createDataViewerComponent(reactLib, pureWidgets, exportMenu);
  const UserViewViewer = createUserViewViewerComponent(reactLib, DataViewer);
  const QueryViewer = createQueryViewerComponent(reactLib, DataViewer);

  return Object.freeze({
    ...pureWidgets,
    Exportable,
    DataViewer,
    UserViewViewer,
    QueryViewer,
  });
}
