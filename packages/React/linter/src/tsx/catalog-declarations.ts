/**
 * Zero-drift ambient declaration loader sourcing `props.primitives` (`L1R`) and
 * `props.displays` (`L1R`/`L2R`/`L3R`) contracts directly from the generated
 * `ai-declarations.d.ts` catalogs in `@memberjunction/ui-primitives-core` and
 * `@memberjunction/display-core`.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const moduleRequire = createRequire(import.meta.url);

export interface CatalogDeclarationsSnapshot {
  readonly PrimitivesCatalogPath: string;
  readonly DisplayCatalogPath: string;
  readonly PrimitivesRaw: string;
  readonly DisplayRaw: string;
  readonly PrimitiveContractNames: readonly string[];
  readonly DisplayKeyInterfaceNames: readonly string[];
  readonly AmbientDeclarations: string;
}

let cachedSnapshot: CatalogDeclarationsSnapshot | null = null;

function stripModuleExports(source: string): string {
  return source
    .replace(/^export\s+(?=interface\s|type\s|const\s|declare\s)/gm, '')
    .trim();
}

function extractMatches(source: string, pattern: RegExp): string[] {
  const results: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (match[1]) {
      results.push(match[1]);
    }
  }
  return results;
}

/**
 * Loads the generated `ai-declarations.d.ts` files directly from the workspace
 * package exports (zero hand-copied primitive or display key definitions).
 */
export function LoadCatalogDeclarationsSnapshot(): CatalogDeclarationsSnapshot {
  if (cachedSnapshot) {
    return cachedSnapshot;
  }

  const primitivesPath = moduleRequire.resolve('@memberjunction/ui-primitives-core/ai-declarations.d.ts');
  const displayPath = moduleRequire.resolve('@memberjunction/display-core/ai-declarations.d.ts');

  const primitivesRaw = readFileSync(primitivesPath, 'utf8');
  const displayRaw = readFileSync(displayPath, 'utf8');

  const primitiveContractNames = extractMatches(primitivesRaw, /^export\s+interface\s+(MJ[A-Za-z]+Contract)\b/gm);
  const displayKeyInterfaceNames = extractMatches(displayRaw, /^export\s+interface\s+(MJ[A-Za-z]+DisplayKeys)\b/gm);

  const ambientPrimitivesSource = stripModuleExports(primitivesRaw);
  const ambientDisplaySource = stripModuleExports(displayRaw);

  const ambientDeclarations = [
    '// ── Zero-drift UI Primitives catalog (@memberjunction/ui-primitives-core/ai-declarations.d.ts) ──',
    'type MJOpenAxis<T extends string> = T | (string & Record<never, never>);',
    'type MJNullable<T> = { [K in keyof T]?: T[K] | null };',
    ambientPrimitivesSource,
    `interface PrimitivePartProps {
  children?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  role?: string;
  'aria-label'?: string;
}

interface SurfaceProps extends MJNullable<MJSurfaceContract> {
  children?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  role?: string;
  tabIndex?: number;
  'aria-label'?: string;
  'data-testid'?: string;
  onClick?: () => void;
}

interface RowProps extends MJNullable<MJRowContract> {
  RovingTabStop?: boolean | null;
  children?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  OnBeforeActivate?: (event: { Cancel: boolean; Reason?: 'user' }) => void;
  OnAfterActivate?: (event: { Reason?: 'user' }) => void;
}

interface RovingGroupProps {
  role: 'listbox' | 'menu' | 'menubar';
  'aria-label'?: string;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  children?: MJReactNode;
}

interface BadgeProps extends MJNullable<MJBadgeContract> {
  children?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'data-testid'?: string;
  OnActivated?: (event: { Reason?: 'user' }) => void;
}

interface MetricProps extends Omit<MJNullable<MJMetricContract>, 'Value'> {
  Value?: string | number | null;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'data-testid'?: string;
}

interface CardProps extends MJNullable<MJCardContract> {
  children?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'data-testid'?: string;
  OnBeforeActivate?: (event: { Cancel: boolean; Reason?: 'user' }) => void;
  OnAfterActivate?: (event: { Reason?: 'user' }) => void;
}

interface StatTileProps extends Omit<MJNullable<MJStatTileContract>, 'Value'> {
  Value?: string | number | null;
  BadgeTone?: MJBadgeContract['Tone'] | null;
  BadgeVariant?: MJBadgeContract['Variant'] | null;
  IconTone?: MJIconContract['Tone'] | null;
  SparklineSlot?: MJReactNode;
  FooterSlot?: MJReactNode;
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'data-testid'?: string;
  OnBeforeActivate?: (event: { Cancel: boolean; Reason?: 'user' }) => void;
  OnAfterActivate?: (event: { Reason?: 'user' }) => void;
}

interface IconProps extends MJNullable<MJIconContract> {
  className?: string;
  style?: Record<string, string | number | undefined>;
  id?: string;
  'data-testid'?: string;
}

interface UIPrimitiveRegistry {
  readonly Surface: MJComponentType<SurfaceProps>;
  readonly SurfaceHeader: MJComponentType<PrimitivePartProps>;
  readonly SurfaceBody: MJComponentType<PrimitivePartProps>;
  readonly SurfaceFooter: MJComponentType<PrimitivePartProps>;
  readonly Row: MJComponentType<RowProps>;
  readonly RowLeading: MJComponentType<PrimitivePartProps>;
  readonly RowContent: MJComponentType<PrimitivePartProps>;
  readonly RowTrailing: MJComponentType<PrimitivePartProps>;
  readonly RovingGroup: MJComponentType<RovingGroupProps>;
  readonly Badge: MJComponentType<BadgeProps>;
  readonly Metric: MJComponentType<MetricProps>;
  readonly Card: MJComponentType<CardProps>;
  readonly CardHeader: MJComponentType<PrimitivePartProps>;
  readonly CardBody: MJComponentType<PrimitivePartProps>;
  readonly CardFooter: MJComponentType<PrimitivePartProps>;
  readonly StatTile: MJComponentType<StatTileProps>;
  readonly Icon: MJComponentType<IconProps>;
}`,
    '// ── Zero-drift Display catalog (@memberjunction/display-core/ai-declarations.d.ts) ──',
    ambientDisplaySource,
    `type MJDisplayToken = (typeof MJ_DISPLAY_TOKENS)[number];
type MJDisplayRecord = Readonly<Record<string, MJRunViewCellValue>>;
type MJDisplayConfigOf<TKeys> = Partial<Record<keyof TKeys, MJJsonValue | Record<string, MJJsonValue> | ReadonlyArray<MJJsonValue>>>;

interface MJDisplayConfiguration {
  enabledViewTypeIds?: string[];
  universalSettings?: Record<string, MJJsonValue>;
  viewTypeConfigs?: ReadonlyArray<{ viewTypeId: string; config: Record<string, MJJsonValue> }>;
  defaultMode?: string;
  enabledModes?: Readonly<Record<string, boolean>>;
}

interface MJDatasetFieldSummary {
  readonly Name: string;
  readonly DisplayName: string;
  readonly DataType: string;
  readonly SemanticRole?: string;
  readonly IsDateOnly?: boolean;
  readonly IsKey?: boolean;
  readonly AllowedValues?: readonly string[];
  readonly IsAggregate?: boolean;
  readonly IsEditable?: boolean;
  readonly IsLinkable?: boolean;
  readonly Description?: string;
  readonly Sequence?: number;
}

interface MJDatasetSchemaSummary {
  readonly Name: string;
  readonly DisplayName?: string;
  readonly SourceKind?: 'entity' | 'query' | 'runtime';
  readonly Fields: readonly MJDatasetFieldSummary[];
  readonly KeyFields?: readonly string[];
  readonly TitleField?: string;
  readonly HasSelfReference?: boolean;
  readonly HasGraphEdges?: boolean;
  readonly DeniedFieldNames?: readonly string[];
  readonly CanRead?: boolean;
  readonly CanCreate?: boolean;
  readonly CanUpdate?: boolean;
  readonly CanDelete?: boolean;
}

interface MJCancellableDisplayEvent {
  Cancel: boolean;
  CancelReason?: string;
  Handled?: boolean;
}

interface MJDisplayWidgetProps<TConfig extends object = Record<string, MJJsonValue>> {
  Data: readonly MJDisplayRecord[];
  Schema?: MJDatasetSchemaSummary | null;
  Config?: TConfig;
  GetRecordKey?: (record: MJDisplayRecord, index: number) => string;
  SelectedKeys?: readonly string[];
  AriaLabel?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  Id?: string;
  TestId?: string;
  ReadOnly?: boolean;
  EmptyLabel?: string;
  OnBeforeSelectionChange?: (args: MJCancellableDisplayEvent & { NextKeys?: readonly string[]; PreviousKeys?: readonly string[] }) => void;
  OnAfterSelectionChange?: (args: { SelectedKeys: readonly string[] }) => void;
  OnBeforeExport?: (args: MJCancellableDisplayEvent & { Format: 'csv' | 'json' | 'tsv' | 'svg' }) => void;
  OnAfterExport?: (args: { Format: 'csv' | 'json' | 'tsv' | 'svg'; Payload: string }) => void;
  OnStateChange?: (args: { State?: Record<string, MJJsonValue> }) => void;
  OnAnnouncement?: (message: string) => void;
}

interface MJDisplayDataGridProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJGridDisplayKeys>> {
  RowExpandable?: boolean | ((record: MJDisplayRecord, rowKey: string) => boolean);
  RenderDetailRow?: (context: { RowKey: string; Record: MJDisplayRecord; RowIndex: number; Collapse: () => void }) => MJReactNode;
  RenderCell?: (context: { RowKey: string; Record: MJDisplayRecord; Field: MJDatasetFieldSummary; Value: MJRunViewCellValue; FormattedValue: string }) => MJReactNode;
  RenderToolbarActions?: () => MJReactNode;
  OnBeforeRowSelect?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord; Selected?: boolean }) => void;
  OnAfterRowSelect?: (args: { RowKey?: string; Record?: MJDisplayRecord; Selected?: boolean }) => void;
  OnBeforeRowActivate?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowActivate?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeRowExpand?: (args: MJCancellableDisplayEvent & { RowKey: string; Record: MJDisplayRecord; Expanding: boolean }) => void;
  OnAfterRowExpand?: (args: { RowKey: string; Record: MJDisplayRecord; Expanded: boolean }) => void;
  OnBeforeCellEdit?: (args: MJCancellableDisplayEvent & { RowKey: string; FieldName: string; OldValue: MJRunViewCellValue; NewValue: MJRunViewCellValue; Record: MJDisplayRecord }) => void;
  OnAfterCellEdit?: (args: { RowKey: string; FieldName: string; OldValue: MJRunViewCellValue; NewValue: MJRunViewCellValue }) => void;
  OnBeforeSortChange?: (args: MJCancellableDisplayEvent & { FieldName: string; NextSort: ReadonlyArray<{ field: string; direction: 'asc' | 'desc' }> }) => void;
  OnBeforeQuickAdd?: (args: MJCancellableDisplayEvent & { Payload: Record<string, MJRunViewCellValue> }) => void;
}

interface MJDisplayCardGalleryProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJCardsDisplayKeys>> {
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeCardSelect?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord; Selected: boolean }) => void;
  OnAfterCardSelect?: (args: { CardKey: string; Record: MJDisplayRecord; Selected: boolean }) => void;
}

interface MJDisplayRecordCardProps {
  Record: MJDisplayRecord;
  RecordKey: string;
  Schema?: MJDatasetSchemaSummary | null;
  Template?: Record<string, MJJsonValue> | null;
  Selected?: boolean;
  ShowQuickActions?: boolean;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  AriaLabel?: string;
  RenderCardBody?: (record: MJDisplayRecord, template: Record<string, MJJsonValue> | null) => MJReactNode;
  RenderCardActions?: (record: MJDisplayRecord, recordKey: string) => MJReactNode;
  OnActivate?: (record: MJDisplayRecord, recordKey: string) => void;
  OnToggleSelect?: (record: MJDisplayRecord, recordKey: string) => void;
}

interface MJDisplayKanbanBoardProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJKanbanDisplayKeys>> {
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeCardMove?: (args: MJCancellableDisplayEvent & { CardId: string; FromColumnKey: string; ToColumnKey: string; FromSwimlaneKey?: string; ToSwimlaneKey?: string; FieldPatches?: Readonly<Record<string, MJRunViewCellValue>> }) => void;
  OnAfterCardMove?: (args: { CardId: string; FromColumnKey: string; ToColumnKey: string; FromSwimlaneKey?: string; ToSwimlaneKey?: string; FieldPatches?: Readonly<Record<string, MJRunViewCellValue>> }) => void;
  OnBeforeColumnToggle?: (args: MJCancellableDisplayEvent & { ColumnKey: string; Collapsing: boolean }) => void;
  OnBeforeQuickAddCard?: (args: MJCancellableDisplayEvent & { ColumnKey: string; SwimlaneKey?: string; Payload: Record<string, MJRunViewCellValue> }) => void;
}

interface MJDisplayChartDisplayProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJChartDisplayKeys>> {
  OnBeforeSeriesToggle?: (args: MJCancellableDisplayEvent & { SeriesName: string; Hidden: boolean }) => void;
  OnBeforeChartSegmentClick?: (args: MJCancellableDisplayEvent & { Category: string; SeriesName: string; Value: number | null }) => void;
  OnAfterChartSegmentClick?: (args: { Category: string; SeriesName: string; Value: number | null }) => void;
}

interface MJDisplayPivotTableProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJPivotDisplayKeys>> {
  OnBeforePivotRowToggle?: (args: MJCancellableDisplayEvent & { RowKey: string; Collapsing: boolean }) => void;
  OnBeforePivotCellClick?: (args: MJCancellableDisplayEvent & { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null }) => void;
  OnAfterPivotCellClick?: (args: { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null }) => void;
}

interface MJDisplayTimelineFeedProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJTimelineDisplayKeys>> {
  OnBeforeTimelineItemClick?: (args: MJCancellableDisplayEvent & { ItemKey: string; Record: MJDisplayRecord }) => void;
  OnAfterTimelineItemClick?: (args: { ItemKey: string; Record: MJDisplayRecord }) => void;
}

interface MJDisplayGanttChartProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJGanttDisplayKeys>> {
  OnBeforeTaskReschedule?: (args: MJCancellableDisplayEvent & { TaskId: string; OldStart: Date; OldEnd: Date; NewStart: Date; NewEnd: Date }) => void;
  OnAfterTaskReschedule?: (args: { TaskId: string; NewStart: Date; NewEnd: Date; CascadedTaskIds: readonly string[] }) => void;
  OnBeforeTaskResize?: (args: MJCancellableDisplayEvent & { TaskId: string; OldStart: Date; OldEnd: Date; NewStart: Date; NewEnd: Date }) => void;
  OnAfterTaskResize?: (args: { TaskId: string; NewStart: Date; NewEnd: Date }) => void;
  OnBeforeTaskProgressChange?: (args: MJCancellableDisplayEvent & { TaskId: string; OldProgressPct: number; NewProgressPct: number }) => void;
  OnBeforeLinkCreate?: (args: MJCancellableDisplayEvent & { PredecessorID: string; SuccessorID: string; LinkType: string; LagDays: number }) => void;
  OnAfterLinkCreate?: (args: { LinkID: string; PredecessorID: string; SuccessorID: string; LinkType: string; LagDays: number }) => void;
  OnBeforeLinkDelete?: (args: MJCancellableDisplayEvent & { LinkID: string; PredecessorID: string; SuccessorID: string }) => void;
  OnAfterLinkDelete?: (args: { LinkID: string }) => void;
  OnBeforeGanttRowToggle?: (args: MJCancellableDisplayEvent & { TaskId: string; Collapsing: boolean }) => void;
}

interface MJDisplayCalendarDisplayProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJCalendarDisplayKeys>> {
  OnBeforeCalendarEventMove?: (args: MJCancellableDisplayEvent & { EventKey: string; Record: MJDisplayRecord; TargetDate: Date; FieldPatches: Readonly<Record<string, string>> }) => void;
  OnAfterCalendarEventMove?: (args: { EventKey: string; TargetDate: Date; FieldPatches: Readonly<Record<string, string>> }) => void;
  OnBeforeCalendarQuickCreate?: (args: MJCancellableDisplayEvent & { Date: Date }) => void;
  OnBeforeCalendarEventClick?: (args: MJCancellableDisplayEvent & { EventKey: string; Record: MJDisplayRecord }) => void;
}

interface MJDisplayMapDisplayProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJMapDisplayKeys>> {
  OnBeforeMapPointSelect?: (args: MJCancellableDisplayEvent & { PointKey: string; Lat: number; Lng: number; Record: MJDisplayRecord }) => void;
  OnAfterMapPointSelect?: (args: { PointKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeBoundsChange?: (args: MJCancellableDisplayEvent & { Bounds: Record<string, number> | null }) => void;
}

interface MJDisplayClusterScatterProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJClusterDisplayKeys>> {
  OnBeforeClusterPointSelect?: (args: MJCancellableDisplayEvent & { PointId: string; ClusterId: number; Record: MJDisplayRecord }) => void;
  OnAfterClusterPointSelect?: (args: { PointId: string; ClusterId: number; NearestNeighborIds: readonly string[] }) => void;
  OnBeforeClusterFilter?: (args: MJCancellableDisplayEvent & { ClusterId: number | null }) => void;
}

interface MJDisplayWordCloudProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJTagCloudDisplayKeys>> {
  OnBeforeTagSelect?: (args: MJCancellableDisplayEvent & { Tag: string; Weight: number; RecordCount: number }) => void;
  OnAfterTagSelect?: (args: { Tag: string; MatchingRecords: readonly MJDisplayRecord[] }) => void;
}

interface MJDisplayGraphDisplayProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJGraphDisplayKeys>> {
  OnBeforeGraphNodeSelect?: (args: MJCancellableDisplayEvent & { NodeId: string; Label: string }) => void;
  OnAfterGraphNodeSelect?: (args: { NodeId: string; Label: string }) => void;
  OnBeforeGraphEdgeSelect?: (args: MJCancellableDisplayEvent & { EdgeId: string; SourceID: string; TargetID: string }) => void;
  OnBeforeGraphLayoutChange?: (args: MJCancellableDisplayEvent & { LayoutMode: string }) => void;
  OnBeforeGraphHopChange?: (args: MJCancellableDisplayEvent & { FocusNodeId: string | null; MaxHops: number }) => void;
}

interface MJDisplayHierarchyEventsProps {
  OnBeforeNodeToggle?: (args: MJCancellableDisplayEvent & { NodeId: string; Expanding: boolean }) => void;
  OnAfterNodeToggle?: (args: { NodeId: string; Expanded: boolean }) => void;
  OnBeforeNodeSelect?: (args: MJCancellableDisplayEvent & { NodeId: string; Name: string }) => void;
  OnAfterNodeSelect?: (args: { NodeId: string; Name: string }) => void;
  OnBeforeNodeReparent?: (args: MJCancellableDisplayEvent & { NodeId: string; OldParentId: string | null; NewParentId: string | null }) => void;
  OnAfterNodeReparent?: (args: { NodeId: string; OldParentId: string | null; NewParentId: string | null }) => void;
}

interface MJDisplayHierarchyTreeProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJHierarchyDisplayKeys>>, MJDisplayHierarchyEventsProps {}
interface MJDisplayTreeViewProps extends MJDisplayWidgetProps<MJDisplayConfigOf<MJHierarchyDisplayKeys>>, MJDisplayHierarchyEventsProps {}

interface MJDisplayDataViewerProps extends MJDisplayWidgetProps<Record<string, MJJsonValue>> {
  EntityName?: string;
  ViewType?: MJBuiltInDisplayType | string;
  DisplayConfiguration?: MJDisplayConfiguration | null;
  ShowViewTypeSwitcher?: boolean;
  Utilities?: MJComponentUtilities;
  Callbacks?: MJComponentCallbacks;
  OnBeforeViewTypeChange?: (args: MJCancellableDisplayEvent & { CurrentViewType: MJBuiltInDisplayType; NextViewType: MJBuiltInDisplayType }) => void;
  OnAfterViewTypeChange?: (args: { ViewType: MJBuiltInDisplayType }) => void;
  OnBeforeRowSelect?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowSelect?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeRowActivate?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowActivate?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeCardMove?: (args: MJCancellableDisplayEvent) => void;
  OnAfterCardMove?: (args: object) => void;
}

interface MJDisplayUserViewViewerProps {
  ViewID?: string;
  ViewName?: string;
  EntityName?: string;
  ViewType?: MJBuiltInDisplayType | string;
  DisplayConfiguration?: MJDisplayConfiguration | null;
  Config?: Readonly<Record<string, MJJsonValue>>;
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
  Utilities?: MJComponentUtilities;
  Callbacks?: MJComponentCallbacks;
  SavedUserSettings?: Record<string, MJJsonValue>;
  OnSaveUserSettings?: (settings: Record<string, MJJsonValue>) => void;
  OnViewChanged?: (view: Record<string, MJJsonValue>) => void;
  OnViewTypeChanged?: (viewType: MJBuiltInDisplayType) => void;
  OnBeforeRowSelect?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowSelect?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeRowActivate?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowActivate?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey?: string; Record?: MJDisplayRecord }) => void;
}

interface MJDisplayQueryViewerProps {
  QueryID?: string;
  QueryName?: string;
  CategoryPath?: string;
  Parameters?: Record<string, MJJsonValue>;
  ViewType?: MJBuiltInDisplayType | string;
  DisplayConfiguration?: MJDisplayConfiguration | null;
  Config?: Readonly<Record<string, MJJsonValue>>;
  ShowQuerySwitcher?: boolean;
  ShowViewTypeSwitcher?: boolean;
  ShowParameterInputs?: boolean;
  MaxRows?: number;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  Utilities?: MJComponentUtilities;
  Callbacks?: MJComponentCallbacks;
  SavedUserSettings?: Record<string, MJJsonValue>;
  OnSaveUserSettings?: (settings: Record<string, MJJsonValue>) => void;
  OnQueryChanged?: (query: Record<string, MJJsonValue>) => void;
  OnViewTypeChanged?: (viewType: MJBuiltInDisplayType) => void;
  OnBeforeRowSelect?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowSelect?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeRowActivate?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowActivate?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey?: string; Record?: MJDisplayRecord }) => void;
}

interface MJDisplayRegistry {
  readonly DataGrid: MJComponentType<MJDisplayDataGridProps>;
  readonly CardGallery: MJComponentType<MJDisplayCardGalleryProps>;
  readonly KanbanBoard: MJComponentType<MJDisplayKanbanBoardProps>;
  readonly ChartDisplay: MJComponentType<MJDisplayChartDisplayProps>;
  readonly PivotTable: MJComponentType<MJDisplayPivotTableProps>;
  readonly TimelineFeed: MJComponentType<MJDisplayTimelineFeedProps>;
  readonly GanttChart: MJComponentType<MJDisplayGanttChartProps>;
  readonly CalendarDisplay: MJComponentType<MJDisplayCalendarDisplayProps>;
  readonly MapDisplay: MJComponentType<MJDisplayMapDisplayProps>;
  readonly ClusterScatter: MJComponentType<MJDisplayClusterScatterProps>;
  readonly WordCloud: MJComponentType<MJDisplayWordCloudProps>;
  readonly GraphDisplay: MJComponentType<MJDisplayGraphDisplayProps>;
  readonly HierarchyTree: MJComponentType<MJDisplayHierarchyTreeProps>;
  readonly TreeView: MJComponentType<MJDisplayTreeViewProps>;
  readonly RecordCard: MJComponentType<MJDisplayRecordCardProps>;
  readonly DataViewer: MJComponentType<MJDisplayDataViewerProps>;
  readonly UserViewViewer: MJComponentType<MJDisplayUserViewViewerProps>;
  readonly QueryViewer: MJComponentType<MJDisplayQueryViewerProps>;
}`,
  ].join('\n\n');

  cachedSnapshot = {
    PrimitivesCatalogPath: primitivesPath,
    DisplayCatalogPath: displayPath,
    PrimitivesRaw: primitivesRaw,
    DisplayRaw: displayRaw,
    PrimitiveContractNames: primitiveContractNames,
    DisplayKeyInterfaceNames: displayKeyInterfaceNames,
    AmbientDeclarations: ambientDeclarations,
  };

  return cachedSnapshot;
}

/**
 * Returns the zero-drift ambient declarations derived from
 * `@memberjunction/ui-primitives-core/ai-declarations.d.ts` and
 * `@memberjunction/display-core/ai-declarations.d.ts`.
 */
export function EmitCatalogDeclarations(): string {
  return LoadCatalogDeclarationsSnapshot().AmbientDeclarations;
}
