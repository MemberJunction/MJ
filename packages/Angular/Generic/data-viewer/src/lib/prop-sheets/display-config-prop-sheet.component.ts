import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type CalendarMode,
  type CalendarViewConfigSpec,
  type CardsLayoutMode,
  type CardsViewConfigSpec,
  type ChartAggregateOp,
  type ChartCategorySort,
  type ChartDateBucket,
  type ChartType,
  type ChartViewConfigSpec,
  type ChartViewLegendPosition,
  type ClusterViewConfigSpec,
  type GanttViewConfigSpec,
  type GanttZoomLevel,
  type GraphLayoutMode,
  type GraphViewConfigSpec,
  type GridViewConfigSpec,
  type HierarchyNodeStyle,
  type HierarchyOrientation,
  type HierarchyViewConfigSpec,
  type IDataFieldSchema,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type KanbanSummaryOp,
  type KanbanViewConfigSpec,
  type MapViewConfigSpec,
  type MapViewRenderMode,
  type PivotAggregateOp,
  type PivotCellVisualization,
  type PivotColorScalePreset,
  type PivotIconPosition,
  type PivotIconSetPreset,
  type PivotNumberFormat,
  type PivotShowAs,
  type PivotViewConfigSpec,
  type PivotViewValueConfigSpec,
  type TagCloudColorScheme,
  type TagCloudViewConfigSpec,
  type TagCloudWeightOp,
  type TimelineViewConfigSpec,
  type TimelineZoomLevel,
} from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { ViewTypeRowLike } from '../contracts/data-renderer.contracts';
import {
  GetViewTypeConfigEntry,
  ResolveViewTypeId,
  UpsertViewTypeConfigEntry,
} from '../helpers/display-config.helper';

/** Select option descriptor rendered by schema-driven property sheet controls. */
export interface DisplayPropSelectOption<TValue extends string = string> {
  readonly Value: TValue;
  readonly Label: string;
  readonly Icon?: string;
}

const CHART_TYPE_OPTIONS: readonly DisplayPropSelectOption<ChartType>[] = [
  { Value: 'bar', Label: 'Bar', Icon: 'fa-solid fa-chart-column' },
  { Value: 'line', Label: 'Line', Icon: 'fa-solid fa-chart-line' },
  { Value: 'area', Label: 'Area', Icon: 'fa-solid fa-chart-area' },
  { Value: 'combo', Label: 'Combo', Icon: 'fa-solid fa-chart-simple' },
  { Value: 'pie', Label: 'Pie', Icon: 'fa-solid fa-chart-pie' },
  { Value: 'donut', Label: 'Donut', Icon: 'fa-solid fa-circle-notch' },
  { Value: 'scatter', Label: 'Scatter', Icon: 'fa-solid fa-braille' },
];

const CHART_AGGREGATE_OPTIONS: readonly DisplayPropSelectOption<ChartAggregateOp>[] = [
  { Value: 'sum', Label: 'Sum' },
  { Value: 'count', Label: 'Count' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Min' },
  { Value: 'max', Label: 'Max' },
];

const CHART_DATE_BUCKET_OPTIONS: readonly DisplayPropSelectOption<ChartDateBucket>[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

const CHART_SORT_OPTIONS: readonly DisplayPropSelectOption<ChartCategorySort>[] = [
  { Value: 'category', Label: 'Category (A–Z / Date)' },
  { Value: 'value_desc', Label: 'Value (High → Low)' },
  { Value: 'value_asc', Label: 'Value (Low → High)' },
];

const CHART_LEGEND_OPTIONS: readonly DisplayPropSelectOption<ChartViewLegendPosition>[] = [
  { Value: 'top', Label: 'Top' },
  { Value: 'right', Label: 'Right' },
  { Value: 'bottom', Label: 'Bottom' },
  { Value: 'hidden', Label: 'Hidden' },
];

const NUMBER_FORMAT_OPTIONS: readonly DisplayPropSelectOption<PivotNumberFormat>[] = [
  { Value: 'number', Label: 'Number' },
  { Value: 'integer', Label: 'Integer' },
  { Value: 'currency', Label: 'Currency' },
  { Value: 'percent', Label: 'Percent' },
  { Value: 'compact', Label: 'Compact (1.2K)' },
];

const PIVOT_AGGREGATE_OPTIONS: readonly DisplayPropSelectOption<PivotAggregateOp>[] = [
  { Value: 'sum', Label: 'Sum' },
  { Value: 'count', Label: 'Count' },
  { Value: 'count_distinct', Label: 'Count Distinct' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Min' },
  { Value: 'max', Label: 'Max' },
];

const PIVOT_SHOW_AS_OPTIONS: readonly DisplayPropSelectOption<PivotShowAs>[] = [
  { Value: 'value', Label: 'Value' },
  { Value: 'percent_of_row', Label: '% of Row' },
  { Value: 'percent_of_col', Label: '% of Column' },
  { Value: 'percent_of_total', Label: '% of Total' },
];

const PIVOT_CELL_VIZ_OPTIONS: readonly DisplayPropSelectOption<PivotCellVisualization>[] = [
  { Value: 'none', Label: 'Plain', Icon: 'fa-solid fa-table' },
  { Value: 'heatmap', Label: 'Heatmap', Icon: 'fa-solid fa-fire' },
  { Value: 'databars', Label: 'Data Bars', Icon: 'fa-solid fa-bars-progress' },
];

const PIVOT_COLOR_SCALE_OPTIONS: readonly DisplayPropSelectOption<PivotColorScalePreset>[] = [
  { Value: 'brand', Label: 'Brand' },
  { Value: 'traffic-light', Label: 'Traffic Light' },
  { Value: 'traffic-light-reverse', Label: 'Traffic Light (Reverse)' },
  { Value: 'warm-heat', Label: 'Warm Heat' },
  { Value: 'cool-blue', Label: 'Cool Blue' },
  { Value: 'diverging', Label: 'Diverging' },
  { Value: 'distinct-columns', Label: 'Distinct Columns' },
];

const PIVOT_ICON_SET_OPTIONS: readonly DisplayPropSelectOption<PivotIconSetPreset>[] = [
  { Value: 'none', Label: 'None' },
  { Value: 'arrows', Label: 'Trend Arrows' },
  { Value: 'dots', Label: 'Status Dots' },
  { Value: 'stars', Label: 'Stars' },
  { Value: 'medals', Label: 'Medals' },
  { Value: 'check-warn-x', Label: 'Check / Warn / X' },
];

const PIVOT_ICON_POS_OPTIONS: readonly DisplayPropSelectOption<PivotIconPosition>[] = [
  { Value: 'start', Label: 'Start' },
  { Value: 'end', Label: 'End' },
];

const MAP_RENDER_MODE_OPTIONS: readonly DisplayPropSelectOption<MapViewRenderMode>[] = [
  { Value: 'point', Label: 'Points', Icon: 'fa-solid fa-location-dot' },
  { Value: 'cluster', Label: 'Clusters', Icon: 'fa-solid fa-circle-nodes' },
  { Value: 'choropleth', Label: 'Regions', Icon: 'fa-solid fa-earth-americas' },
  { Value: 'heatmap', Label: 'Heat Map', Icon: 'fa-solid fa-fire' },
];

const TIMELINE_SEGMENT_OPTIONS: readonly DisplayPropSelectOption<NonNullable<TimelineViewConfigSpec['segmentGrouping']>>[] = [
  { Value: 'none', Label: 'None' },
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

const TIMELINE_ZOOM_OPTIONS: readonly DisplayPropSelectOption<TimelineZoomLevel>[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

const GANTT_ZOOM_OPTIONS: readonly DisplayPropSelectOption<GanttZoomLevel>[] = [
  { Value: 'hour', Label: 'Hour' },
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
  { Value: 'fit_all', Label: 'Fit All' },
];

const CALENDAR_MODE_OPTIONS: readonly DisplayPropSelectOption<CalendarMode>[] = [
  { Value: 'month', Label: 'Month' },
  { Value: 'week', Label: 'Week' },
  { Value: 'day', Label: 'Day' },
  { Value: 'agenda', Label: 'Agenda' },
];

const CARDS_LAYOUT_OPTIONS: readonly DisplayPropSelectOption<CardsLayoutMode>[] = [
  { Value: 'magazine', Label: 'Magazine' },
  { Value: 'masonry', Label: 'Masonry' },
  { Value: 'compact', Label: 'Compact' },
];

const KANBAN_SUMMARY_OPS: readonly DisplayPropSelectOption<KanbanSummaryOp>[] = [
  { Value: 'count', Label: 'Count' },
  { Value: 'sum', Label: 'Sum' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Min' },
  { Value: 'max', Label: 'Max' },
];

const TAG_CLOUD_WEIGHT_OPS: readonly DisplayPropSelectOption<TagCloudWeightOp>[] = [
  { Value: 'count', Label: 'Count' },
  { Value: 'sum', Label: 'Sum' },
  { Value: 'avg', Label: 'Average' },
];

const TAG_CLOUD_SCHEMES: readonly DisplayPropSelectOption<TagCloudColorScheme>[] = [
  { Value: 'brand', Label: 'Brand' },
  { Value: 'categorical', Label: 'Categorical' },
  { Value: 'sequential', Label: 'Sequential' },
];

const HIERARCHY_ORIENTATIONS: readonly DisplayPropSelectOption<HierarchyOrientation>[] = [
  { Value: 'top-to-bottom', Label: 'Top → Bottom' },
  { Value: 'left-to-right', Label: 'Left → Right' },
  { Value: 'radial', Label: 'Radial' },
];

const HIERARCHY_NODE_STYLES: readonly DisplayPropSelectOption<HierarchyNodeStyle>[] = [
  { Value: 'card', Label: 'Card' },
  { Value: 'compact', Label: 'Compact' },
];

const GRAPH_LAYOUTS: readonly DisplayPropSelectOption<GraphLayoutMode>[] = [
  { Value: 'force', Label: 'Force-Directed' },
  { Value: 'circular', Label: 'Circular' },
  { Value: 'hierarchy', Label: 'Hierarchical' },
  { Value: 'grid', Label: 'Grid' },
];

const VIEW_TYPE_LABELS: Readonly<Record<BuiltInViewTypeName, string>> = {
  Grid: 'Grid',
  Cards: 'Cards',
  Kanban: 'Kanban',
  Chart: 'Chart',
  Pivot: 'Pivot',
  Timeline: 'Timeline',
  Gantt: 'Gantt',
  Calendar: 'Calendar',
  Map: 'Map',
  Cluster: 'Cluster',
  TagCloud: 'Tag Cloud',
  Graph: 'Graph',
  Hierarchy: 'Hierarchy',
};

/**
 * Pure L2A schema-driven modality display property sheet (`<mj-display-config-prop-sheet>`).
 *
 * Edits per-ViewType configuration inside canonical `IDisplayConfiguration` across all 13 built-in
 * modalities (`Chart`, `Pivot`, `Map`, `Timeline`, `Kanban`, `Cards`, `Grid`, `Gantt`, `Calendar`,
 * `TagCloud`, `Hierarchy`, `Graph`, `Cluster`) with immediate live emission and zero dependency
 * on `@memberjunction/ng-entity-viewer` or Angular Router.
 */
@Component({
  standalone: true,
  selector: 'mj-display-config-prop-sheet',
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  templateUrl: './display-config-prop-sheet.component.html',
  styleUrls: ['./display-config-prop-sheet.component.css'],
})
export class DisplayConfigPropSheetComponent {
  private readonly cdr = inject(ChangeDetectorRef);

  private _viewType: BuiltInViewTypeName = 'Grid';
  private _schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private _displayConfiguration: IDisplayConfiguration | null = null;
  private _viewTypes: readonly ViewTypeRowLike[] = [];

  @Input()
  public set ViewType(value: BuiltInViewTypeName | string | null | undefined) {
    const normalized = NormalizeBuiltInViewTypeName(value ?? '') ?? 'Grid';
    if (normalized !== this._viewType) {
      this._viewType = normalized;
      this.cdr.markForCheck();
    }
  }
  public get ViewType(): BuiltInViewTypeName {
    return this._viewType;
  }

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null) {
    if (value !== this._schema) {
      this._schema = value;
      this.rebuildFieldLists();
      this.cdr.markForCheck();
    }
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this._schema;
  }

  @Input()
  public set DisplayConfiguration(value: IDisplayConfiguration | null) {
    if (value !== this._displayConfiguration) {
      this._displayConfiguration = value;
      this.cdr.markForCheck();
    }
  }
  public get DisplayConfiguration(): IDisplayConfiguration | null {
    return this._displayConfiguration;
  }

  @Input()
  public set ViewTypes(value: readonly ViewTypeRowLike[]) {
    this._viewTypes = value ?? [];
    this.cdr.markForCheck();
  }
  public get ViewTypes(): readonly ViewTypeRowLike[] {
    return this._viewTypes;
  }

  /** When true, renders the ViewType modality selector at the top of the Display tab. */
  @Input() public AllowViewTypeSwitch = true;

  /** When true, disables all interactive form controls. */
  @Input() public Disabled = false;

  /** Emits when the user selects a different built-in ViewType from the Display tab. */
  @Output() public readonly ViewTypeChange = new EventEmitter<BuiltInViewTypeName>();

  /** Emits the updated immutable `IDisplayConfiguration` on every live control edit. */
  @Output() public readonly DisplayConfigurationChange = new EventEmitter<IDisplayConfiguration>();

  public readonly BuiltInViewTypes: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;
  public readonly ChartTypeOptions = CHART_TYPE_OPTIONS;
  public readonly ChartAggregateOptions = CHART_AGGREGATE_OPTIONS;
  public readonly ChartDateBucketOptions = CHART_DATE_BUCKET_OPTIONS;
  public readonly ChartSortOptions = CHART_SORT_OPTIONS;
  public readonly ChartLegendOptions = CHART_LEGEND_OPTIONS;
  public readonly NumberFormatOptions = NUMBER_FORMAT_OPTIONS;
  public readonly PivotAggregateOptions = PIVOT_AGGREGATE_OPTIONS;
  public readonly PivotShowAsOptions = PIVOT_SHOW_AS_OPTIONS;
  public readonly PivotCellVizOptions = PIVOT_CELL_VIZ_OPTIONS;
  public readonly PivotColorScaleOptions = PIVOT_COLOR_SCALE_OPTIONS;
  public readonly PivotIconSetOptions = PIVOT_ICON_SET_OPTIONS;
  public readonly PivotIconPosOptions = PIVOT_ICON_POS_OPTIONS;
  public readonly MapRenderModeOptions = MAP_RENDER_MODE_OPTIONS;
  public readonly TimelineSegmentOptions = TIMELINE_SEGMENT_OPTIONS;
  public readonly TimelineZoomOptions = TIMELINE_ZOOM_OPTIONS;
  public readonly GanttZoomOptions = GANTT_ZOOM_OPTIONS;
  public readonly CalendarModeOptions = CALENDAR_MODE_OPTIONS;
  public readonly CardsLayoutOptions = CARDS_LAYOUT_OPTIONS;
  public readonly KanbanSummaryOps = KANBAN_SUMMARY_OPS;
  public readonly TagCloudWeightOps = TAG_CLOUD_WEIGHT_OPS;
  public readonly TagCloudSchemes = TAG_CLOUD_SCHEMES;
  public readonly HierarchyOrientations = HIERARCHY_ORIENTATIONS;
  public readonly HierarchyNodeStyles = HIERARCHY_NODE_STYLES;
  public readonly GraphLayouts = GRAPH_LAYOUTS;

  public AllFields: readonly IDataFieldSchema[] = [];
  public NumericFields: readonly IDataFieldSchema[] = [];
  public DateFields: readonly IDataFieldSchema[] = [];

  public PendingPivotRowField = '';
  public PendingPivotColField = '';
  public PendingPivotValueField = '';
  public PendingPivotValueOp: PivotAggregateOp = 'sum';

  /** Human-readable label for a built-in ViewType name. */
  public ViewTypeLabel(vt: BuiltInViewTypeName): string {
    return VIEW_TYPE_LABELS[vt] ?? vt;
  }

  /** Switches the active ViewType and notifies the parent surface. */
  public OnViewTypeSelect(value: string): void {
    const normalized = NormalizeBuiltInViewTypeName(value);
    if (!normalized || normalized === this._viewType) {
      return;
    }
    this._viewType = normalized;
    this.ViewTypeChange.emit(normalized);
    this.cdr.markForCheck();
  }

  /** Returns the current Chart modality config entry. */
  public get ChartConfig(): ChartViewConfigSpec {
    return this.getTypedConfig<ChartViewConfigSpec>('Chart');
  }

  /** Returns the current Pivot modality config entry. */
  public get PivotConfig(): PivotViewConfigSpec {
    return this.getTypedConfig<PivotViewConfigSpec>('Pivot');
  }

  /** Returns the effective Pivot cell visualization mode (`cellVisualization` with legacy `heatmapMode` fallback). */
  public get EffectivePivotCellViz(): PivotCellVisualization {
    const cfg = this.PivotConfig;
    if (cfg.cellVisualization) {
      return cfg.cellVisualization;
    }
    if (cfg.heatmapMode === 'data_bars') {
      return 'databars';
    }
    return cfg.heatmapMode === 'heatmap' ? 'heatmap' : 'none';
  }

  /** Returns the current Map modality config entry. */
  public get MapConfig(): MapViewConfigSpec {
    return this.getTypedConfig<MapViewConfigSpec>('Map');
  }

  /** Returns the current Timeline modality config entry. */
  public get TimelineConfig(): TimelineViewConfigSpec {
    return this.getTypedConfig<TimelineViewConfigSpec>('Timeline');
  }

  /** Returns the current Kanban modality config entry. */
  public get KanbanConfig(): KanbanViewConfigSpec {
    return this.getTypedConfig<KanbanViewConfigSpec>('Kanban');
  }

  /** Returns the current Cards modality config entry. */
  public get CardsConfig(): CardsViewConfigSpec {
    return this.getTypedConfig<CardsViewConfigSpec>('Cards');
  }

  /** Returns the current Grid modality config entry. */
  public get GridConfig(): GridViewConfigSpec {
    return this.getTypedConfig<GridViewConfigSpec>('Grid');
  }

  /** Returns the current Gantt modality config entry. */
  public get GanttConfig(): GanttViewConfigSpec {
    return this.getTypedConfig<GanttViewConfigSpec>('Gantt');
  }

  /** Returns the current Calendar modality config entry. */
  public get CalendarConfig(): CalendarViewConfigSpec {
    return this.getTypedConfig<CalendarViewConfigSpec>('Calendar');
  }

  /** Returns the current TagCloud modality config entry. */
  public get TagCloudConfig(): TagCloudViewConfigSpec {
    return this.getTypedConfig<TagCloudViewConfigSpec>('TagCloud');
  }

  /** Returns the current Hierarchy modality config entry. */
  public get HierarchyConfig(): HierarchyViewConfigSpec {
    return this.getTypedConfig<HierarchyViewConfigSpec>('Hierarchy');
  }

  /** Returns the current Graph modality config entry. */
  public get GraphConfig(): GraphViewConfigSpec {
    return this.getTypedConfig<GraphViewConfigSpec>('Graph');
  }

  /** Returns the current Cluster modality config entry. */
  public get ClusterConfig(): ClusterViewConfigSpec {
    return this.getTypedConfig<ClusterViewConfigSpec>('Cluster');
  }

  /** Available fields not yet assigned to Pivot rows. */
  public get AvailablePivotRowFields(): readonly IDataFieldSchema[] {
    const existing = new Set(this.PivotConfig.rowFields ?? []);
    return this.AllFields.filter((f) => !existing.has(f.Name));
  }

  /** Available fields not yet assigned to Pivot columns. */
  public get AvailablePivotColFields(): readonly IDataFieldSchema[] {
    const existing = new Set(this.PivotConfig.columnFields ?? []);
    return this.AllFields.filter((f) => !existing.has(f.Name));
  }

  /** Patches one or more fields on the active modality's config spec and emits immediately. */
  public PatchActiveConfig(patch: Record<string, unknown>): void {
    const existing = this.getTypedConfig<Record<string, unknown>>(this._viewType);
    const merged: Record<string, unknown> = { ...existing };
    for (const [key, val] of Object.entries(patch)) {
      if (val === '' || val === undefined) {
        delete merged[key];
      } else {
        merged[key] = val;
      }
    }
    const writeKey = ResolveViewTypeId(this._viewType, this._viewTypes) || this._viewType;
    const next = UpsertViewTypeConfigEntry(this._displayConfiguration, writeKey, merged, this._viewTypes);
    this._displayConfiguration = next;
    this.DisplayConfigurationChange.emit(next);
    this.cdr.markForCheck();
  }

  /** Parses an optional positive numeric input and patches the given config key. */
  public PatchOptionalNumber(key: string, raw: string | number | null | undefined): void {
    const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!trimmed) {
      this.PatchActiveConfig({ [key]: undefined });
      return;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      this.PatchActiveConfig({ [key]: parsed });
    }
  }

  /** Updates Pivot cell visualization while clearing deprecated legacy `heatmapMode`. */
  public SetPivotCellVisualization(mode: PivotCellVisualization): void {
    this.PatchActiveConfig({
      cellVisualization: mode,
      heatmapMode: undefined,
    });
  }

  /** Appends a field to Pivot `rowFields`. */
  public AddPivotRowField(fieldName: string): void {
    const trimmed = fieldName.trim();
    if (!trimmed) return;
    const current = this.PivotConfig.rowFields ?? [];
    if (current.includes(trimmed)) return;
    this.PendingPivotRowField = '';
    this.PatchActiveConfig({ rowFields: [...current, trimmed] });
  }

  /** Removes a field from Pivot `rowFields`. */
  public RemovePivotRowField(fieldName: string): void {
    const current = this.PivotConfig.rowFields ?? [];
    this.PatchActiveConfig({ rowFields: current.filter((f) => f !== fieldName) });
  }

  /** Appends a field to Pivot `columnFields`. */
  public AddPivotColumnField(fieldName: string): void {
    const trimmed = fieldName.trim();
    if (!trimmed) return;
    const current = this.PivotConfig.columnFields ?? [];
    if (current.includes(trimmed)) return;
    this.PendingPivotColField = '';
    this.PatchActiveConfig({ columnFields: [...current, trimmed] });
  }

  /** Removes a field from Pivot `columnFields`. */
  public RemovePivotColumnField(fieldName: string): void {
    const current = this.PivotConfig.columnFields ?? [];
    this.PatchActiveConfig({ columnFields: current.filter((f) => f !== fieldName) });
  }

  /** Appends a new Pivot value measure entry. */
  public AddPivotValueMeasure(): void {
    const field = this.PendingPivotValueField.trim() || this.NumericFields[0]?.Name || this.AllFields[0]?.Name || '';
    if (!field) return;
    const current = this.PivotConfig.values ?? [];
    const entry: PivotViewValueConfigSpec = {
      field,
      op: this.PendingPivotValueOp,
    };
    this.PendingPivotValueField = '';
    this.PatchActiveConfig({ values: [...current, entry] });
  }

  /** Updates a single property on an existing Pivot value measure at `index`. */
  public UpdatePivotValueMeasure(index: number, patch: Partial<PivotViewValueConfigSpec>): void {
    const current = [...(this.PivotConfig.values ?? [])];
    if (index < 0 || index >= current.length) return;
    current[index] = { ...current[index], ...patch };
    this.PatchActiveConfig({ values: current });
  }

  /** Removes the Pivot value measure at `index`. */
  public RemovePivotValueMeasure(index: number): void {
    const current = this.PivotConfig.values ?? [];
    this.PatchActiveConfig({ values: current.filter((_, i) => i !== index) });
  }

  /** Resets display options for the active modality while preserving `masterDetail` / `drilldownTarget`. */
  public ResetActiveModalityConfig(): void {
    const existing = this.getTypedConfig<Record<string, unknown>>(this._viewType);
    const preserved: Record<string, unknown> = {};
    if (existing['masterDetail'] !== undefined) {
      preserved['masterDetail'] = existing['masterDetail'];
    }
    if (existing['drilldownTarget'] !== undefined) {
      preserved['drilldownTarget'] = existing['drilldownTarget'];
    }
    const writeKey = ResolveViewTypeId(this._viewType, this._viewTypes) || this._viewType;
    const next = UpsertViewTypeConfigEntry(this._displayConfiguration, writeKey, preserved, this._viewTypes);
    this._displayConfiguration = next;
    this.DisplayConfigurationChange.emit(next);
    this.cdr.markForCheck();
  }

  private getTypedConfig<T extends object>(viewType: BuiltInViewTypeName): T {
    return (GetViewTypeConfigEntry<T>(this._displayConfiguration, viewType, this._viewTypes) ?? {}) as T;
  }

  private rebuildFieldLists(): void {
    const fields = this._schema?.Fields ?? [];
    this.AllFields = fields;
    this.NumericFields = fields.filter(
      (f) => f.DataType === 'number',
    );
    this.DateFields = fields.filter((f) => f.DataType === 'date' || f.DataType === 'datetime');
  }
}
