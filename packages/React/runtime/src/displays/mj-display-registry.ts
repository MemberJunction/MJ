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
  EvaluateDisplayAvailability,
  InferDatasetSchema,
  MJCancellableEventArgs,
  MJEventArgs,
  type BuiltInViewTypeName,
  type DisplayFieldValue,
  type DisplayRecord,
  type IDatasetSchema,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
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
  GetDeniedFieldSet,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';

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

/** Authoritative list of the 13 pure L1R display widgets plus `RecordCard` and `TreeView`. */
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
] as const;

/** Authoritative list of the MJ-aware L2R (`DataViewer`) and L3R (`UserViewViewer`, `QueryViewer`) display hosts. */
export const MJ_COMPOSITE_DISPLAY_NAMES = [
  'DataViewer',
  'UserViewViewer',
  'QueryViewer',
] as const;

/** Complete list of all 18 display components injected on `props.displays`. */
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
  ReadOnly?: boolean;
  SelectedKeys?: readonly string[];
  GetRecordKey?: (record: DisplayRecord, index: number) => string;
  AriaLabel?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  EmptyLabel?: string;
  Utilities?: ComponentUtilities;
  Callbacks?: ComponentCallbacks;
  OnBeforeViewTypeChange?: (args: BeforeViewTypeChangeEventArgs) => void;
  OnAfterViewTypeChange?: (args: AfterViewTypeChangeEventArgs) => void;
  OnBeforeRowSelect?: (args: MJCancellableEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnAfterRowSelect?: (args: MJEventArgs<string> & { RowKey?: string; Record?: DisplayRecord }) => void;
  OnBeforeCardMove?: (args: MJCancellableEventArgs<string>) => void;
  OnAfterCardMove?: (args: MJEventArgs<string>) => void;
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
  ExtraFilter?: string;
  PageSize?: number;
  MaxRows?: number;
  ReadOnly?: boolean;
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
  MaxRows?: number;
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
}

/** Complete `props.displays` registry injected into React/Skip components. */
export interface MJDisplayRegistry extends PureDisplayWidgetMap {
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

const NORMALIZED_VIEW_TYPE_MAP: Readonly<Record<string, BuiltInViewTypeName>> = {
  grid: 'Grid',
  table: 'Grid',
  cards: 'Cards',
  card: 'Cards',
  kanban: 'Kanban',
  chart: 'Chart',
  pivot: 'Pivot',
  timeline: 'Timeline',
  gantt: 'Gantt',
  calendar: 'Calendar',
  map: 'Map',
  cluster: 'Cluster',
  tagcloud: 'TagCloud',
  tag_cloud: 'TagCloud',
  wordcloud: 'TagCloud',
  graph: 'Graph',
  hierarchy: 'Hierarchy',
  tree: 'Hierarchy',
};

/** Maps user-friendly or lowercase view type strings to canonical `BuiltInViewTypeName`. */
export function NormalizeDisplayTypeName(
  raw: string | null | undefined,
  fallback: BuiltInViewTypeName = 'Grid',
): BuiltInViewTypeName {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }
  const normalized = NORMALIZED_VIEW_TYPE_MAP[raw.trim().toLowerCase()];
  return normalized ?? fallback;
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
  if (Array.isArray(entries)) {
    const needle = viewType.toLowerCase();
    const match = entries.find((entry) => {
      const id = entry.viewTypeId.toLowerCase();
      return id === needle || id === `${needle}viewtype` || id.endsWith(`:${needle}`);
    });
    if (match && match.config && typeof match.config === 'object') {
      stored = match.config;
    }
  }
  return explicitConfig ? { ...stored, ...explicitConfig } : stored;
}

function createDataViewerComponent(
  reactLib: DisplayReactRuntime,
  pureWidgets: PureDisplayWidgetMap,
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
      ReadOnly = false,
      SelectedKeys,
      GetRecordKey,
      AriaLabel,
      ClassName,
      Style,
      TestId = 'mj-data-viewer',
      EmptyLabel,
      Utilities,
      OnBeforeViewTypeChange,
      OnAfterViewTypeChange,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeCardMove,
      OnAfterCardMove,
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
      if (ViewType) {
        return NormalizeDisplayTypeName(ViewType, 'Grid');
      }
      const legacyMode = (DisplayConfiguration as SimpleDisplayConfiguration | null | undefined)?.defaultMode;
      if (legacyMode) {
        return NormalizeDisplayTypeName(legacyMode, 'Grid');
      }
      return 'Grid';
    }, [ViewType, DisplayConfiguration]);

    const [activeViewType, setActiveViewType] = reactLib.useState<BuiltInViewTypeName>(defaultViewType);

    reactLib.useEffect(() => {
      if (ViewType) {
        setActiveViewType(NormalizeDisplayTypeName(ViewType, activeViewType));
      }
    }, [ViewType]);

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
        return;
      }
      setActiveViewType(nextType);
      OnAfterViewTypeChange?.(new AfterViewTypeChangeEventArgs('DataViewer', nextType));
    };

    const activeConfig = reactLib.useMemo(
      () => extractConfigForViewType(DisplayConfiguration, activeViewType, Config),
      [DisplayConfiguration, activeViewType, Config],
    );

    const targetKey = VIEW_TYPE_COMPONENT_KEY[activeViewType] ?? 'DataGrid';
    const TargetWidget = pureWidgets[targetKey];

    const switcherBar = ShowViewTypeSwitcher && availableTypes.length > 1
      ? h(
          'div',
          {
            role: 'tablist',
            'aria-label': 'Display mode',
            style: {
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px',
              marginBottom: '10px',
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
                'data-testid': `mj-data-viewer-tab-${vt.toLowerCase()}`,
                onClick: () => handleSwitchViewType(vt),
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

    const widgetElement = h(TargetWidget, {
      Data: safeData,
      Schema: resolvedSchema,
      Config: activeConfig,
      ReadOnly,
      SelectedKeys,
      GetRecordKey,
      AriaLabel: AriaLabel ?? `${resolvedSchema.DisplayName ?? resolvedSchema.Name} ${activeViewType}`,
      EmptyLabel,
      OnBeforeRowSelect,
      OnAfterRowSelect,
      OnBeforeCardMove,
      OnAfterCardMove,
      OnStateChange,
    });

    return h(
      'div',
      {
        className: ClassName,
        style: {
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          ...Style,
        },
        'data-testid': TestId,
        'data-view-type': activeViewType,
      },
      switcherBar,
      widgetElement,
    );
  };
}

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
      ExtraFilter,
      MaxRows,
      ReadOnly = false,
      ClassName,
      Style,
      TestId = 'mj-user-view-viewer',
      Utilities,
      Callbacks,
      SavedUserSettings,
      OnSaveUserSettings,
      OnViewChanged,
      OnViewTypeChanged,
      OnBeforeRowSelect,
      OnAfterRowSelect,
    } = props;

    const persistedType =
      SavedUserSettings && typeof SavedUserSettings['viewType'] === 'string'
        ? SavedUserSettings['viewType']
        : SavedUserSettings && typeof SavedUserSettings['viewMode'] === 'string'
          ? SavedUserSettings['viewMode']
          : ViewType;

    const [selectedViewId, setSelectedViewId] = reactLib.useState<string | undefined>(ViewID);
    const [activeView, setActiveView] = reactLib.useState<SimpleUserViewInfo | null>(null);
    const [availableViews, setAvailableViews] = reactLib.useState<SimpleUserViewInfo[]>([]);
    const [rows, setRows] = reactLib.useState<DisplayRecord[]>([]);
    const [activeFilter, setActiveFilter] = reactLib.useState<SimpleUserViewInfo['FilterState']>(null);
    const [loading, setLoading] = reactLib.useState<boolean>(false);
    const [errorMessage, setErrorMessage] = reactLib.useState<string | null>(null);

    reactLib.useEffect(() => {
      setSelectedViewId(ViewID);
    }, [ViewID]);

    reactLib.useEffect(() => {
      let active = true;
      const load = async () => {
        if (!Utilities?.views) {
          return;
        }
        setLoading(true);
        setErrorMessage(null);
        try {
          if (selectedViewId || ViewName || EntityName) {
            const result = await Utilities.views.ExecuteView({
              viewId: selectedViewId,
              viewName: selectedViewId ? undefined : ViewName,
              entityName: EntityName,
              extraFilter: ExtraFilter ?? null,
              draftFilter: activeFilter ?? null,
              maxRows: MaxRows,
            });
            if (!active) return;
            if (!result.RunViewResult.Success) {
              setErrorMessage(result.RunViewResult.ErrorMessage || 'Failed to execute view.');
              setRows([]);
            } else {
              setRows((result.RunViewResult.Results ?? []) as DisplayRecord[]);
              if (result.View) {
                setActiveView(result.View);
                setActiveFilter(result.View.FilterState ?? null);
                OnViewChanged?.(result.View);
              }
            }
          }
          const listEntity = EntityName || activeView?.Entity;
          if (ShowViewSwitcher && listEntity) {
            const list = await Utilities.views.ListViewsForEntity(listEntity);
            if (active) {
              setAvailableViews(list);
            }
          }
        } catch (err) {
          if (active) {
            setErrorMessage(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (active) {
            setLoading(false);
          }
        }
      };
      void load();
      return () => {
        active = false;
      };
    }, [selectedViewId, ViewName, EntityName, ExtraFilter, MaxRows, ShowViewSwitcher, Utilities]);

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
                onChange: (event: { target: { value: string } }) => setSelectedViewId(event.target.value || undefined),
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
                      onClick: () => setActiveFilter(Utilities.views!.RemoveFilterPill(activeFilter, pill.Path)),
                      style: { border: 0, background: 'transparent', cursor: 'pointer', padding: '0 2px' },
                    },
                    '×',
                  )
                : null,
            ),
          ),
        )
      : null;

    const statusNode = errorMessage
      ? h('div', { role: 'alert', style: { color: 'var(--mj-status-error)', fontSize: '13px' } }, errorMessage)
      : loading
        ? h('div', { role: 'status', style: { color: 'var(--mj-display-text-muted)', fontSize: '13px' } }, 'Loading view...')
        : null;

    return h(
      'div',
      {
        className: ClassName,
        style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', ...Style },
        'data-testid': TestId,
      },
      header,
      pillBar,
      statusNode,
      h(dataViewer, {
        Data: rows,
        EntityName: activeView?.Entity ?? EntityName,
        ViewType: persistedType,
        DisplayConfiguration: DisplayConfiguration ?? activeView?.DisplayState ?? null,
        Config,
        ShowViewTypeSwitcher,
        ReadOnly,
        Utilities,
        Callbacks,
        OnAfterViewTypeChange: (args: AfterViewTypeChangeEventArgs) => {
          OnViewTypeChanged?.(args.ViewType);
          OnSaveUserSettings?.({ ...(SavedUserSettings ?? {}), viewType: args.ViewType });
        },
        OnBeforeRowSelect,
        OnAfterRowSelect,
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
      MaxRows,
      ClassName,
      Style,
      TestId = 'mj-query-viewer',
      Utilities,
      Callbacks,
      SavedUserSettings,
      OnSaveUserSettings,
      OnQueryChanged,
      OnViewTypeChanged,
      OnBeforeRowSelect,
      OnAfterRowSelect,
    } = props;

    const persistedType =
      SavedUserSettings && typeof SavedUserSettings['viewType'] === 'string'
        ? SavedUserSettings['viewType']
        : ViewType;

    const [selectedQueryId, setSelectedQueryId] = reactLib.useState<string | undefined>(QueryID);
    const [activeQuery, setActiveQuery] = reactLib.useState<SimpleQueryInfo | null>(null);
    const [availableQueries, setAvailableQueries] = reactLib.useState<SimpleQueryInfo[]>([]);
    const [rows, setRows] = reactLib.useState<DisplayRecord[]>([]);
    const [schema, setSchema] = reactLib.useState<SimpleDatasetSchemaSummary | null>(null);
    const [displayConfig, setDisplayConfig] = reactLib.useState<SimpleDisplayConfiguration | null>(null);
    const [loading, setLoading] = reactLib.useState<boolean>(false);
    const [errorMessage, setErrorMessage] = reactLib.useState<string | null>(null);

    reactLib.useEffect(() => {
      setSelectedQueryId(QueryID);
    }, [QueryID]);

    reactLib.useEffect(() => {
      let active = true;
      const load = async () => {
        if (!Utilities?.queries) {
          return;
        }
        setLoading(true);
        setErrorMessage(null);
        try {
          if (selectedQueryId || QueryName) {
            const result = await Utilities.queries.ExecuteQuery({
              queryId: selectedQueryId,
              queryName: selectedQueryId ? undefined : QueryName,
              categoryPath: CategoryPath,
              parameters: Parameters,
              maxRows: MaxRows,
            });
            if (!active) return;
            if (!result.RunQueryResult.Success) {
              setErrorMessage(result.RunQueryResult.ErrorMessage || 'Failed to execute query.');
              setRows([]);
            } else {
              setRows((result.RunQueryResult.Results ?? []) as DisplayRecord[]);
              setSchema(result.Schema);
              setDisplayConfig(result.DisplayConfiguration);
              if (result.Query) {
                setActiveQuery(result.Query);
                OnQueryChanged?.(result.Query);
              }
            }
          }
          if (ShowQuerySwitcher) {
            const list = await Utilities.queries.ListQueries();
            if (active) {
              setAvailableQueries(list);
            }
          }
        } catch (err) {
          if (active) {
            setErrorMessage(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (active) {
            setLoading(false);
          }
        }
      };
      void load();
      return () => {
        active = false;
      };
    }, [selectedQueryId, QueryName, CategoryPath, Parameters, MaxRows, ShowQuerySwitcher, Utilities]);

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

    const statusNode = errorMessage
      ? h('div', { role: 'alert', style: { color: 'var(--mj-status-error)', fontSize: '13px' } }, errorMessage)
      : loading
        ? h('div', { role: 'status', style: { color: 'var(--mj-display-text-muted)', fontSize: '13px' } }, 'Loading query...')
        : null;

    return h(
      'div',
      {
        className: ClassName,
        style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', ...Style },
        'data-testid': TestId,
      },
      header,
      statusNode,
      h(dataViewer, {
        Data: rows,
        Schema: schema,
        ViewType: persistedType,
        DisplayConfiguration: DisplayConfiguration ?? displayConfig ?? activeQuery?.DisplayState ?? null,
        Config,
        ShowViewTypeSwitcher,
        ReadOnly: true,
        Utilities,
        Callbacks,
        OnAfterViewTypeChange: (args: AfterViewTypeChangeEventArgs) => {
          OnViewTypeChanged?.(args.ViewType);
          OnSaveUserSettings?.({ ...(SavedUserSettings ?? {}), viewType: args.ViewType });
        },
        OnBeforeRowSelect,
        OnAfterRowSelect,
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
  const DataViewer = createDataViewerComponent(reactLib, pureWidgets);
  const UserViewViewer = createUserViewViewerComponent(reactLib, DataViewer);
  const QueryViewer = createQueryViewerComponent(reactLib, DataViewer);

  return Object.freeze({
    ...pureWidgets,
    DataViewer,
    UserViewViewer,
    QueryViewer,
  });
}
