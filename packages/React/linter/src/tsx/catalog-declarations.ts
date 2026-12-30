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
  OnBeforeSelect?: (event: { Cancel: boolean; Reason?: 'user' }) => void;
  OnAfterSelect?: (event: { Reason?: 'user' }) => void;
}

interface RovingGroupProps {
  role: 'listbox' | 'menu' | 'menubar';
  'aria-label'?: string;
  'aria-orientation'?: 'vertical' | 'horizontal';
  className?: string;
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
  readonly MJ?: {
    readonly SourceEntityName?: string;
    readonly SourceEntityID?: string;
    readonly SourceFieldName?: string;
    readonly RelatedEntityName?: string;
    readonly RelatedEntityID?: string;
    readonly RelatedEntityFieldName?: string;
    readonly RelatedEntityNameFieldMap?: string;
    readonly EntityIDFieldName?: string;
    readonly IsDeniedByFLS?: boolean;
    readonly SQLBaseType?: string;
    readonly SQLFullType?: string;
    readonly ExtendedType?: string;
    readonly ValueListType?: string;
    readonly IsSummary?: boolean;
    readonly IsComputed?: boolean;
  };
}

interface MJUserViewInfo {
  readonly ID: string;
  readonly Name: string;
  readonly Description?: string | null;
  readonly EntityID: string;
  readonly Entity: string;
  readonly CategoryID?: string | null;
  readonly IsShared: boolean;
  readonly IsDefault: boolean;
  readonly UserID: string;
  readonly UserCanView: boolean;
  readonly UserCanEdit: boolean;
  readonly UserCanDelete: boolean;
  readonly FilterState?: Record<string, MJJsonValue> | null;
  readonly WhereClause?: string | null;
  readonly OrderByClause?: string | null;
  readonly GridState?: {
    readonly columnSettings?: ReadonlyArray<Record<string, MJJsonValue>>;
    readonly sortSettings?: ReadonlyArray<{ readonly field: string; readonly dir: 'asc' | 'desc' }>;
  } | null;
  readonly DisplayState?: MJDisplayConfiguration | null;
  readonly ViewTypeID?: string | null;
  readonly SortState?: ReadonlyArray<{ readonly field: string; readonly direction: 'asc' | 'desc' }> | null;
  readonly AlternateBaseView?: string | null;
}

interface MJQueryInfo {
  readonly ID: string;
  readonly Name: string;
  readonly Description?: string | null;
  readonly CategoryID?: string | null;
  readonly CategoryPath?: string | null;
  readonly Status?: string | null;
  readonly UserQuestion?: string | null;
  readonly UsesTemplate?: boolean;
  readonly ViewTypeID?: string | null;
  readonly DisplayState?: MJDisplayConfiguration | null;
  readonly Fields: ReadonlyArray<{
    readonly Name: string;
    readonly DisplayName?: string;
    readonly Description?: string | null;
    readonly Sequence?: number;
    readonly SQLBaseType?: string | null;
    readonly SQLFullType?: string | null;
    readonly SourceEntityID?: string | null;
    readonly SourceEntity?: string | null;
    readonly SourceFieldName?: string | null;
    readonly IsComputed?: boolean;
    readonly IsSummary?: boolean;
  }>;
  readonly Parameters: ReadonlyArray<{
    readonly Name: string;
    readonly Type?: string | null;
    readonly DefaultValue?: string | null;
    readonly IsRequired: boolean;
    readonly Description?: string | null;
    readonly SampleValue?: string | null;
  }>;
  readonly UserCanRun: boolean;
}

interface MJGeoPointResolution {
  readonly Country?: { readonly ID: string; readonly Name: string; readonly BoundaryGeoJSON?: string | null } | undefined;
  readonly State?: { readonly ID: string; readonly Name: string; readonly BoundaryGeoJSON?: string | null } | undefined;
}

interface MJMapGeoResolver {
  ResolvePointToLocation(lat: number, lng: number): MJGeoPointResolution;
  EnsureLoaded?: () => Promise<void>;
  Loaded?: boolean;
}

interface MJMapBoundingBoxFilter {
  readonly North: number;
  readonly South: number;
  readonly East: number;
  readonly West: number;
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

interface MJDisplayTooltipContext {
  Title: string;
  Subtitle?: string;
  Record?: MJDisplayRecord;
  Value?: string | number | null;
}

interface MJSortState {
  field: string;
  direction: 'asc' | 'desc' | null;
}

interface MJCalendarItem {
  Record: MJDisplayRecord;
  Start: Date;
  FirstDay: Date;
  LastDay: Date;
  AllDay: boolean;
}

interface MJCardDisplayField {
  Name: string;
  Type: 'number' | 'boolean' | 'text' | 'date';
  Label: string;
}

interface MJCardTemplate {
  TitleFields: string[];
  SubtitleField: string | null;
  DescriptionField: string | null;
  DisplayFields: MJCardDisplayField[];
  ThumbnailFields: string[];
  BadgeField: string | null;
}

type MJGanttDependencyType = 'FS' | 'SS' | 'FF' | 'SF';

interface MJGanttDependencyLink {
  ID: string;
  PredecessorID: string;
  SuccessorID: string;
  Type: MJGanttDependencyType;
  LagDays?: number;
}

interface MJGanttBaselineVariance {
  StartVarianceDays: number;
  EndVarianceDays: number;
  Label: string;
}

interface MJGanttWbsNode {
  ID: string;
  Name: string;
  ParentID: string | null;
  Depth: number;
  IsSummary: boolean;
  IsMilestone: boolean;
  StartDate: Date;
  EndDate: Date;
  DurationDays: number;
  ProgressPct: number;
  EffortHours: number;
  Assignee: string | null;
  IsCritical: boolean;
  Variance: MJGanttBaselineVariance | null;
  ChildrenIds: string[];
}

interface MJGraphNodeInput {
  ID: string;
  Label: string;
  Category?: string;
  Weight?: number;
  ParentID?: string | null;
}

interface MJGraphEdgeInput {
  ID: string;
  SourceID: string;
  TargetID: string;
  Label?: string;
  Weight?: number;
  Directed?: boolean;
}

interface MJPositionedGraphNode extends MJGraphNodeInput {
  X: number;
  Y: number;
  Degree: number;
  HopDistance?: number;
}

interface MJHierarchyNodeInput {
  ID: string;
  Name: string;
  ParentID?: string | null;
  Subtitle?: string;
  Icon?: string;
  Color?: string;
}

interface MJPositionedHierarchyNode extends MJHierarchyNodeInput {
  X: number;
  Y: number;
  Depth: number;
  DirectChildCount: number;
  TotalDescendantCount: number;
  IsExpanded: boolean;
  IsMatched: boolean;
  IsOnMatchPath: boolean;
  ParentKey: string | null;
}

interface MJKanbanColumn {
  Key: string;
  Label: string;
  Records: MJDisplayRecord[];
  Count: number;
  WipLimit?: number;
  IsOverWipLimit: boolean;
  IsUnassigned: boolean;
  SummaryValue?: number | null;
  IsCollapsed: boolean;
}

interface MJTagCloudItem {
  Tag: string;
  Weight: number;
  NormalizedWeight: number;
  RecordCount: number;
  MatchingRecords: MJDisplayRecord[];
}

interface MJTimelineFeedItem {
  Record: MJDisplayRecord;
  Title: string;
  Subtitle: string | null;
  ColorKey: string | null;
  Date: Date;
  SegmentKey: string;
}

interface MJDisplayWidgetProps {
  Data: readonly MJDisplayRecord[];
  Schema?: MJDatasetSchemaSummary | null;
  DeniedFields?: ReadonlySet<string> | readonly string[];
  KeyField?: string;
  GetRecordKey?: (record: MJDisplayRecord, index: number) => string;
  SelectedKeys?: readonly string[];
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  HideTableToggle?: boolean;
  KeyboardNavigation?: boolean;
  Loading?: boolean;
  ErrorMessage?: string | null;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  Id?: string;
  TestId?: string;
  ReadOnly?: boolean;
  EmptyLabel?: string;
  RenderEmpty?: () => MJReactNode;
  RenderTooltip?: (context: MJDisplayTooltipContext) => MJReactNode;
  OnBeforeSelectionChange?: (args: MJCancellableDisplayEvent & { NextKeys?: readonly string[]; PreviousKeys?: readonly string[] }) => void;
  OnAfterSelectionChange?: (args: { SelectedKeys: readonly string[] }) => void;
  OnBeforeExport?: (args: MJCancellableDisplayEvent & { Format: 'csv' | 'json' | 'tsv' | 'svg' }) => void;
  OnAfterExport?: (args: { Format: 'csv' | 'json' | 'tsv' | 'svg'; Payload: string }) => void;
  OnStateChange?: (args: { State?: Record<string, MJJsonValue> }) => void;
  OnAnnouncement?: (message: string) => void;
}

interface MJDisplayDataGridProps extends MJDisplayWidgetProps {
  AllowMultiSelect?: boolean;
  Config?: MJDisplayConfigOf<MJGridDisplayKeys>;
  Depth?: number;
  DetailRowHeightPx?: number | null;
  MultiSelectActive?: boolean;
  OnDetailHeightChanged?: (heightPx: number | null) => void;
  OnMultiSelectActiveChanged?: (active: boolean) => void;
  RowExpandable?: boolean | ((record: MJDisplayRecord, rowKey: string) => boolean);
  RenderDetailRow?: (context: { RowKey: string; Record: MJDisplayRecord; RowIndex: number; Collapse: () => void }) => MJReactNode;
  RenderCell?: (context: { RowKey: string; Record: MJDisplayRecord; Field: MJDatasetFieldSummary; Value: MJRunViewCellValue; FormattedValue: string; FormatEvaluation?: { Matched: boolean; Style?: string; Tone?: string; Ratio?: number; SparklinePoints?: number[] } }) => MJReactNode;
  RenderToolbarActions?: () => MJReactNode;
  Sort?: readonly MJSortState[];
  OnBeforeRowSelect?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord; Selected?: boolean }) => void;
  OnAfterRowSelect?: (args: { RowKey?: string; Record?: MJDisplayRecord; Selected?: boolean }) => void;
  OnBeforeRowActivate?: (args: MJCancellableDisplayEvent & { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnAfterRowActivate?: (args: { RowKey?: string; Record?: MJDisplayRecord }) => void;
  OnBeforeRowExpand?: (args: MJCancellableDisplayEvent & { RowKey: string; Record: MJDisplayRecord; Expanding: boolean }) => void;
  OnAfterRowExpand?: (args: { RowKey: string; Record: MJDisplayRecord; Expanded: boolean }) => void;
  OnBeforeCellEdit?: (args: MJCancellableDisplayEvent & { RowKey: string; FieldName: string; OldValue: MJRunViewCellValue; NewValue: MJRunViewCellValue; Record: MJDisplayRecord }) => void;
  OnAfterCellEdit?: (args: { RowKey: string; FieldName: string; OldValue: MJRunViewCellValue; NewValue: MJRunViewCellValue }) => void;
  OnBeforeSortChange?: (args: MJCancellableDisplayEvent & { FieldName: string; NextSort: readonly MJSortState[] | null }) => void;
  OnBeforeQuickAdd?: (args: MJCancellableDisplayEvent & { Payload: Record<string, MJRunViewCellValue> }) => void;
}

interface MJDisplayCardGalleryProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJCardsDisplayKeys>;
  RenderCardBody?: (record: MJDisplayRecord, template: MJCardTemplate | null) => MJReactNode;
  RenderCardActions?: (record: MJDisplayRecord, recordKey: string) => MJReactNode;
  RenderBatchActions?: (selectedKeys: readonly string[]) => MJReactNode;
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeCardSelect?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord; Selected: boolean }) => void;
  OnAfterCardSelect?: (args: { CardKey: string; Record: MJDisplayRecord; Selected: boolean }) => void;
}

interface MJDisplayRecordCardProps {
  Record: MJDisplayRecord;
  RecordKey: string;
  Schema?: MJDatasetSchemaSummary | null;
  DeniedFields?: ReadonlySet<string> | readonly string[];
  Template?: MJCardTemplate | null;
  Selected?: boolean;
  ShowQuickActions?: boolean;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  RenderCardBody?: (record: MJDisplayRecord, template: MJCardTemplate | null) => MJReactNode;
  RenderCardActions?: (record: MJDisplayRecord, recordKey: string) => MJReactNode;
  OnActivate?: (record: MJDisplayRecord, recordKey: string) => void;
  OnToggleSelect?: (record: MJDisplayRecord, recordKey: string) => void;
}

interface MJDisplayKanbanBoardProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJKanbanDisplayKeys>;
  RenderCard?: (record: MJDisplayRecord, cardId: string, column: MJKanbanColumn) => MJReactNode;
  RenderColumnHeader?: (column: MJKanbanColumn) => MJReactNode;
  OnBeforeCardActivate?: (args: MJCancellableDisplayEvent & { CardKey: string; Record: MJDisplayRecord }) => void;
  OnAfterCardActivate?: (args: { CardKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeCardMove?: (args: MJCancellableDisplayEvent & { CardId: string; FromColumnKey: string; ToColumnKey: string; FromSwimlaneKey?: string; ToSwimlaneKey?: string; FieldPatches?: Readonly<Record<string, MJRunViewCellValue>> }) => void;
  OnAfterCardMove?: (args: { CardId: string; FromColumnKey: string; ToColumnKey: string; FromSwimlaneKey?: string; ToSwimlaneKey?: string; FieldPatches?: Readonly<Record<string, MJRunViewCellValue>> }) => void;
  OnBeforeColumnToggle?: (args: MJCancellableDisplayEvent & { ColumnKey: string; Collapsing: boolean }) => void;
  OnBeforeQuickAddCard?: (args: MJCancellableDisplayEvent & { ColumnKey: string; SwimlaneKey?: string; Payload: Record<string, MJRunViewCellValue> }) => void;
}

interface MJDisplayChartDisplayProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJChartDisplayKeys>;
  OnBeforeSeriesToggle?: (args: MJCancellableDisplayEvent & { SeriesName: string; Hidden: boolean }) => void;
  OnBeforeChartSegmentClick?: (args: MJCancellableDisplayEvent & { Category: string; SeriesName: string; Value: number | null }) => void;
  OnAfterChartSegmentClick?: (args: { Category: string; SeriesName: string; Value: number | null }) => void;
}

interface MJDisplayPivotTableProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJPivotDisplayKeys>;
  OnBeforePivotRowToggle?: (args: MJCancellableDisplayEvent & { RowKey: string; Collapsing: boolean }) => void;
  OnBeforePivotCellClick?: (args: MJCancellableDisplayEvent & { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null }) => void;
  OnAfterPivotCellClick?: (args: { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null }) => void;
}

interface MJDisplayTimelineFeedProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJTimelineDisplayKeys>;
  RenderItem?: (item: MJTimelineFeedItem, itemKey: string) => MJReactNode;
  OnBeforeTimelineItemClick?: (args: MJCancellableDisplayEvent & { ItemKey: string; Record: MJDisplayRecord }) => void;
  OnAfterTimelineItemClick?: (args: { ItemKey: string; Record: MJDisplayRecord }) => void;
}

interface MJDisplayGanttChartProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJGanttDisplayKeys>;
  Links?: readonly MJGanttDependencyLink[];
  RenderTaskBar?: (node: MJGanttWbsNode) => MJReactNode;
  OnBeforeTaskReschedule?: (args: MJCancellableDisplayEvent & { TaskId: string; OldStart: Date; OldEnd: Date; NewStart: Date; NewEnd: Date }) => void;
  OnAfterTaskReschedule?: (args: { TaskId: string; NewStart: Date; NewEnd: Date; CascadedTaskIds: readonly string[] }) => void;
  OnBeforeTaskResize?: (args: MJCancellableDisplayEvent & { TaskId: string; OldStart: Date; OldEnd: Date; NewStart: Date; NewEnd: Date }) => void;
  OnAfterTaskResize?: (args: { TaskId: string; NewStart: Date; NewEnd: Date }) => void;
  OnBeforeTaskProgressChange?: (args: MJCancellableDisplayEvent & { TaskId: string; OldProgressPct: number; NewProgressPct: number }) => void;
  OnBeforeLinkCreate?: (args: MJCancellableDisplayEvent & { PredecessorID: string; SuccessorID: string; LinkType: MJGanttDependencyType; LagDays: number }) => void;
  OnAfterLinkCreate?: (args: { LinkID: string; PredecessorID: string; SuccessorID: string; LinkType: MJGanttDependencyType; LagDays: number }) => void;
  OnBeforeLinkDelete?: (args: MJCancellableDisplayEvent & { LinkID: string; PredecessorID: string; SuccessorID: string }) => void;
  OnAfterLinkDelete?: (args: { LinkID: string }) => void;
  OnBeforeGanttRowToggle?: (args: MJCancellableDisplayEvent & { TaskId: string; Collapsing: boolean }) => void;
}

interface MJDisplayCalendarDisplayProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJCalendarDisplayKeys>;
  InitialDate?: Date;
  OnBeforeCalendarEventMove?: (args: MJCancellableDisplayEvent & { EventKey: string; Record: MJDisplayRecord; TargetDate: Date; FieldPatches: Readonly<Record<string, string>> }) => void;
  OnAfterCalendarEventMove?: (args: { EventKey: string; TargetDate: Date; FieldPatches: Readonly<Record<string, string>> }) => void;
  OnBeforeCalendarQuickCreate?: (args: MJCancellableDisplayEvent & { Date: Date }) => void;
  OnBeforeCalendarEventClick?: (args: MJCancellableDisplayEvent & { EventKey: string; Record: MJDisplayRecord }) => void;
}

interface MJDisplayMapDisplayProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJMapDisplayKeys>;
  GeoResolver?: MJMapGeoResolver | null;
  BoundaryField?: string;
  HasBoundaryField?: boolean;
  ClusterMarkers?: boolean;
  OnBeforeMapPointSelect?: (args: MJCancellableDisplayEvent & { PointKey: string; Lat: number; Lng: number; Record: MJDisplayRecord }) => void;
  OnAfterMapPointSelect?: (args: { PointKey: string; Record: MJDisplayRecord }) => void;
  OnBeforeBoundsChange?: (args: MJCancellableDisplayEvent & { Bounds: MJMapBoundingBoxFilter | null }) => void;
}

interface MJDisplayClusterScatterProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJClusterDisplayKeys>;
  XField?: string;
  YField?: string;
  ClusterIdField?: string;
  RenderCard?: (record: MJDisplayRecord, pointId: string, clusterId: number) => MJReactNode;
  OnBeforeClusterPointSelect?: (args: MJCancellableDisplayEvent & { PointId: string; ClusterId: number; Record: MJDisplayRecord }) => void;
  OnAfterClusterPointSelect?: (args: { PointId: string; ClusterId: number; NearestNeighborIds: readonly string[] }) => void;
  OnBeforeClusterFilter?: (args: MJCancellableDisplayEvent & { ClusterId: number | null }) => void;
}

interface MJDisplayWordCloudProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJTagCloudDisplayKeys>;
  OnBeforeTagSelect?: (args: MJCancellableDisplayEvent & { Tag: string; Weight: number; RecordCount: number }) => void;
  OnAfterTagSelect?: (args: { Tag: string; MatchingRecords: readonly MJDisplayRecord[] }) => void;
}

interface MJDisplayGraphDisplayProps extends MJDisplayWidgetProps {
  Config?: MJDisplayConfigOf<MJGraphDisplayKeys>;
  Nodes?: readonly MJGraphNodeInput[];
  Edges?: readonly MJGraphEdgeInput[];
  OnBeforeGraphNodeSelect?: (args: MJCancellableDisplayEvent & { NodeId: string; Label: string }) => void;
  OnAfterGraphNodeSelect?: (args: { NodeId: string; Label: string }) => void;
  OnBeforeGraphEdgeSelect?: (args: MJCancellableDisplayEvent & { EdgeId: string; SourceID: string; TargetID: string }) => void;
  OnBeforeGraphLayoutChange?: (args: MJCancellableDisplayEvent & { LayoutMode: 'force' | 'circular' | 'hierarchy' | 'grid' }) => void;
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

interface MJDisplayHierarchyTreeProps extends MJDisplayWidgetProps, MJDisplayHierarchyEventsProps {
  Config?: MJDisplayConfigOf<MJHierarchyDisplayKeys>;
  Nodes?: readonly MJHierarchyNodeInput[];
  RenderNodeCard?: (node: MJPositionedHierarchyNode, selected: boolean) => MJReactNode;
}

interface MJDisplayTreeViewProps extends MJDisplayWidgetProps, MJDisplayHierarchyEventsProps {
  Nodes?: readonly MJHierarchyNodeInput[];
  ParentField?: string;
  NameField?: string;
  ShowSearch?: boolean;
  AllowReparent?: boolean;
  RenderNode?: (node: MJPositionedHierarchyNode, selected: boolean) => MJReactNode;
}

interface MJDisplayDataViewerProps {
  Data: readonly MJDisplayRecord[];
  Schema?: MJDatasetSchemaSummary | null;
  EntityName?: string;
  ViewType?: MJBuiltInDisplayType | string;
  DisplayConfiguration?: MJDisplayConfiguration | null;
  Config?: Readonly<Record<string, MJJsonValue>>;
  ShowViewTypeSwitcher?: boolean;
  ReadOnly?: boolean;
  SelectedKeys?: readonly string[];
  GetRecordKey?: (record: MJDisplayRecord, index: number) => string;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  HideTableToggle?: boolean;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  EmptyLabel?: string;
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
  OnStateChange?: (args: { State?: Record<string, MJJsonValue> }) => void;
}

interface MJDisplayUserViewViewerProps {
  ViewID?: string;
  ViewName?: MJDeclaredViewName;
  EntityName?: MJDeclaredEntityName;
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
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  Utilities?: MJComponentUtilities;
  Callbacks?: MJComponentCallbacks;
  SavedUserSettings?: Record<string, MJJsonValue>;
  OnSaveUserSettings?: (settings: Record<string, MJJsonValue>) => void;
  OnViewChanged?: (view: MJUserViewInfo) => void;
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
  QueryName?: MJDeclaredQueryName;
  CategoryPath?: string;
  Parameters?: Record<string, MJJsonValue>;
  ViewType?: MJBuiltInDisplayType | string;
  DisplayConfiguration?: MJDisplayConfiguration | null;
  Config?: Readonly<Record<string, MJJsonValue>>;
  ShowQuerySwitcher?: boolean;
  ShowViewTypeSwitcher?: boolean;
  MaxRows?: number;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  Utilities?: MJComponentUtilities;
  Callbacks?: MJComponentCallbacks;
  SavedUserSettings?: Record<string, MJJsonValue>;
  OnSaveUserSettings?: (settings: Record<string, MJJsonValue>) => void;
  OnQueryChanged?: (query: MJQueryInfo) => void;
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
