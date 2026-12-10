import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, RunViewParams, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { ChartPointEvent, ChartSeries, ChartSliceEvent, DonutSlice } from '@memberjunction/ng-charts';
import {
  BuildPkString,
  ChartCategorySort,
  ChartProjection,
  ChartScatterPoint,
  ChartSeriesEngine,
  ChartType,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest } from '../view-type.contracts';
import {
  ChartLegendPosition,
  ChartViewConfig,
  DEFAULT_PIE_CHART_TOP_N,
} from './chart-view-prop-sheet.component';
import {
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  DrilldownTabPredicate,
  HydrateDrilldownTabs,
  HydratedDrilldownTab,
  MAX_DRILLDOWN_SPLIT_SIZE,
  MIN_DRILLDOWN_SPLIT_SIZE,
  NormalizePersistedDrilldownTabs,
  OpenOrFocusDrilldownTab,
  PersistedDrilldownState,
  PersistedDrilldownTab,
  ResolveActiveDrilldownTabId,
} from './drilldown-tabs.helper';

const CHART_VIZ_TOKENS = [
  'var(--mj-viz-1)',
  'var(--mj-viz-2)',
  'var(--mj-viz-3)',
  'var(--mj-viz-4)',
  'var(--mj-viz-5)',
  'var(--mj-viz-6)',
  'var(--mj-viz-7)',
  'var(--mj-viz-8)',
] as const;

/** Neutral semantic color token for the rolled-up "Other" bucket in Top-N charts. */
const CHART_OTHER_SLICE_COLOR = 'var(--mj-text-muted)';

const CHART_DRILLDOWN_SETTING_PREFIX = 'mj.view.drilldown.chart.';

/** Normalized SVG coordinate for scatter-mode rendering. */
export interface ChartScatterSvgPoint {
  XPercent: number;
  YPercent: number;
  Color: string;
  Tooltip: string;
  Source: ChartScatterPoint;
}

/** Interactive legend entry rendered alongside pie/donut or categorical charts. */
export interface ChartLegendEntry {
  Label: string;
  Color: string;
  Value: number;
  FormattedValue: string;
  PercentLabel: string;
  IsOther: boolean;
}

/**
 * Chart view renderer (`ChartViewType`) implementing {@link IViewRenderer}.
 * Uses {@link ResolveSmartViewDefaults} for intelligent low-cardinality defaults,
 * aggregates records through {@link ChartSeriesEngine} with Top-N + `"Other"` rollup,
 * renders a clean right/bottom interactive legend, and opens color-matched multi-tab
 * drill-downs inside a resizable vertical `<mj-split-pane>`.
 */
@Component({
  standalone: false,
  selector: 'mj-chart-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="chart-view-shell">
      <div class="chart-view-toolbar">
        <div class="chart-toolbar-left">
          <i class="fa-solid fa-chart-column" aria-hidden="true"></i>
          <span class="chart-summary-label">
            {{ ChartTitle }} · {{ Projection.TotalRecords }} records
          </span>
          @if (Projection.TruncatedCategoryCount > 0) {
            <span class="chart-truncated-badge" data-testid="chart-truncated-badge">
              @if (EffectiveGroupOther) {
                +{{ Projection.TruncatedCategoryCount }} grouped in {{ OverflowLabel }}
              } @else {
                Top {{ EffectiveTopN }} shown (+{{ Projection.TruncatedCategoryCount }} hidden)
              }
            </span>
          }
        </div>
        <div class="chart-toolbar-right">
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            AriaLabel="Chart settings"
            [Toggleable]="true"
            [(Selected)]="ShowSettings"
            (click)="Cdr.markForCheck()">
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
            <span>Settings</span>
          </button>
        </div>
      </div>

      @if (ShowSettings) {
        <mj-chart-view-prop-sheet
          [Provider]="Provider"
          [entity]="entity"
          [config]="config"
          (configChange)="OnPropSheetConfigChange($event)">
        </mj-chart-view-prop-sheet>
      }

      <ng-template #chartCanvas>
        <div
          class="chart-plot-layout"
          [class.chart-plot-layout--legend-right]="ShowCustomLegend && EffectiveLegendPosition === 'right'"
          [class.chart-plot-layout--legend-bottom]="ShowCustomLegend && EffectiveLegendPosition === 'bottom'">
          <div class="chart-plot-stage">
            @switch (EffectiveChartType) {
              @case ('donut') {
                <mj-donut-chart
                  [AriaLabel]="ChartTitle"
                  [Slices]="ThemedDonutSlices"
                  [InnerRadiusRatio]="0.68"
                  [ShowPercentLabels]="true"
                  [ShowLegend]="false"
                  [Height]="'fill'"
                  CenterLabel="Total"
                  [CenterValue]="FormattedTotal"
                  (SliceClick)="OnDonutSliceClick($event)">
                </mj-donut-chart>
              }
              @case ('pie') {
                <mj-donut-chart
                  [AriaLabel]="ChartTitle"
                  [Slices]="ThemedDonutSlices"
                  [InnerRadiusRatio]="0"
                  [ShowPercentLabels]="true"
                  [ShowLegend]="false"
                  [Height]="'fill'"
                  (SliceClick)="OnDonutSliceClick($event)">
                </mj-donut-chart>
              }
              @case ('area') {
                <mj-area-chart
                  [AriaLabel]="ChartTitle"
                  [Categories]="Projection.Categories"
                  [Series]="ThemedChartSeries"
                  [StackMode]="config.stacked ? 'stacked' : 'none'"
                  [ShowLegend]="EffectiveLegendPosition !== 'hidden'"
                  [Height]="'fill'"
                  Curve="smooth"
                  (PointClick)="OnCategoryPointClick($event)">
                </mj-area-chart>
              }
              @case ('line') {
                <mj-area-chart
                  [AriaLabel]="ChartTitle"
                  [Categories]="Projection.Categories"
                  [Series]="ThemedChartSeries"
                  StackMode="none"
                  Curve="smooth"
                  [FillOpacity]="0.08"
                  [ShowLegend]="EffectiveLegendPosition !== 'hidden'"
                  [Height]="'fill'"
                  (PointClick)="OnCategoryPointClick($event)">
                </mj-area-chart>
              }
              @case ('scatter') {
                <svg class="chart-scatter-svg" viewBox="0 0 600 320" role="img" [attr.aria-label]="ChartTitle">
                  @for (pt of ScatterSvgPoints; track $index) {
                    <circle
                      class="chart-scatter-dot"
                      [attr.cx]="40 + pt.XPercent * 520"
                      [attr.cy]="280 - pt.YPercent * 240"
                      r="6"
                      [style.fill]="pt.Color"
                      (click)="OnScatterPointClick(pt.Source)"
                      (dblclick)="recordOpened.emit(pt.Source.Record)">
                      <title>{{ pt.Tooltip }}</title>
                    </circle>
                  }
                </svg>
              }
              @default {
                <mj-bar-chart
                  [AriaLabel]="ChartTitle"
                  [Categories]="Projection.Categories"
                  [Series]="ThemedChartSeries"
                  [Orientation]="config.orientation ?? 'vertical'"
                  [Stacked]="config.stacked ?? false"
                  [ShowLegend]="EffectiveLegendPosition !== 'hidden'"
                  [Height]="'fill'"
                  (SegmentClick)="OnCategoryPointClick($event)">
                </mj-bar-chart>
              }
            }
          </div>

          @if (ShowCustomLegend) {
            <div
              class="chart-legend"
              [class.chart-legend--right]="EffectiveLegendPosition === 'right'"
              [class.chart-legend--bottom]="EffectiveLegendPosition === 'bottom'"
              [attr.data-legend-position]="EffectiveLegendPosition"
              data-testid="chart-legend"
              role="list"
              aria-label="Chart legend">
              @for (item of LegendEntries; track item.Label) {
                <button
                  type="button"
                  class="chart-legend-item"
                  [class.chart-legend-item--other]="item.IsOther"
                  data-testid="chart-legend-item"
                  [attr.title]="item.Label + ': ' + item.FormattedValue + ' (' + item.PercentLabel + ')'"
                  (click)="OnLegendItemClick(item)">
                  <span class="chart-legend-swatch" [style.background]="item.Color" aria-hidden="true"></span>
                  <span class="chart-legend-label">{{ item.Label }}</span>
                  <span class="chart-legend-value">{{ item.FormattedValue }} ({{ item.PercentLabel }})</span>
                </button>
              }
            </div>
          }
        </div>
      </ng-template>

      @if (Projection.RestrictedByFls) {
        <div class="chart-empty-wrap">
          <mj-empty-state
            Icon="fa-solid fa-shield-halved"
            Title="Chart restricted by field security"
            Message="Your role does not have read permission for the selected chart field." />
        </div>
      } @else if (!EffectiveCategoryField) {
        <div class="chart-empty-wrap">
          <mj-empty-state
            Icon="fa-solid fa-chart-column"
            Title="No chartable fields available"
            Message="Configure a category field in Chart settings." />
        </div>
      } @else if (HydratedDrilldownTabs.length > 0) {
        <div class="chart-split-container">
          <mj-split-pane
            Direction="vertical"
            Unit="percent"
            PrimaryPane="second"
            [PrimarySize]="DrilldownSplitSize"
            [DefaultSize]="DefaultDrilldownSplitSize"
            [MinSize]="MinDrilldownSplitSize"
            [MaxSize]="MaxDrilldownSplitSize"
            [Collapsible]="false"
            AriaLabel="Resize chart drill-down pane"
            (PrimarySizeChange)="OnDrilldownSplitSizeChange($event)"
            (ResizeEnd)="OnDrilldownSplitResizeEnd($event)">
            <div paneFirst class="chart-canvas-wrap chart-canvas-wrap--split">
              <ng-container *ngTemplateOutlet="chartCanvas"></ng-container>
            </div>
            <div paneSecond class="chart-drilldown-split-pane">
              <mj-drilldown-tabs-pane
                [Provider]="Provider"
                [Entity]="entity"
                [Tabs]="HydratedDrilldownTabs"
                [ActiveTabId]="ActiveDrilldownTabId"
                [GridParams]="DrilldownGridParams"
                TestIdPrefix="chart"
                (TabSelected)="OnDrilldownTabSelected($event)"
                (TabClosed)="OnDrilldownTabClosed($event)"
                (CloseAllRequested)="ClearDrilldown(true)"
                (OpenAsGridFilterRequested)="OnOpenDrilldownTabAsGridFilter($event)"
                (RowClicked)="OnDrilldownRowClick($event)"
                (RowDoubleClicked)="OnDrilldownRowDoubleClick($event)">
              </mj-drilldown-tabs-pane>
            </div>
          </mj-split-pane>
        </div>
      } @else {
        <div class="chart-canvas-wrap">
          <ng-container *ngTemplateOutlet="chartCanvas"></ng-container>
        </div>
      }
    </div>
  `,
  styles: [`
    .chart-view-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
    }
    .chart-view-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }
    .chart-toolbar-left,
    .chart-toolbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .chart-summary-label {
      font-size: 13px;
      color: var(--mj-text-secondary);
    }
    .chart-truncated-badge {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }
    .chart-split-container {
      flex: 1 1 auto;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
    .chart-canvas-wrap {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      padding: 12px 16px;
      box-sizing: border-box;
    }
    .chart-canvas-wrap--split {
      height: 100%;
      min-height: 0;
    }
    .chart-plot-layout {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      height: 100%;
      min-height: 0;
      min-width: 0;
    }
    .chart-plot-layout--legend-right {
      flex-direction: row;
      align-items: stretch;
    }
    .chart-plot-layout--legend-bottom {
      flex-direction: column;
    }
    .chart-plot-stage {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
    .chart-plot-stage > mj-donut-chart,
    .chart-plot-stage > mj-bar-chart,
    .chart-plot-stage > mj-area-chart {
      display: block;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .chart-legend {
      display: flex;
      gap: 4px;
      overflow: auto;
      scrollbar-width: thin;
      flex-shrink: 0;
    }
    .chart-legend--right {
      flex-direction: column;
      width: 230px;
      max-height: 100%;
      padding: 4px 4px 4px 12px;
      border-left: 1px solid var(--mj-border-subtle);
      justify-content: flex-start;
    }
    .chart-legend--bottom {
      flex-direction: row;
      flex-wrap: wrap;
      max-height: 88px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
      justify-content: center;
    }
    .chart-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 8px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 12px;
      line-height: 1.3;
      cursor: pointer;
      text-align: left;
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .chart-legend--right .chart-legend-item {
      width: 100%;
      justify-content: space-between;
    }
    .chart-legend-item:hover {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-default);
    }
    .chart-legend-item:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }
    .chart-legend-swatch {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .chart-legend-label {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .chart-legend-item--other .chart-legend-label {
      color: var(--mj-text-secondary);
      font-style: italic;
    }
    .chart-legend-value {
      flex-shrink: 0;
      font-size: 11px;
      color: var(--mj-text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .chart-drilldown-split-pane {
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .chart-scatter-svg {
      width: 100%;
      height: 100%;
      min-height: 220px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
    }
    .chart-scatter-dot {
      cursor: pointer;
      opacity: 0.85;
    }
    .chart-scatter-dot:hover {
      opacity: 1;
    }
    .chart-empty-wrap {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
  `],
})
export class ChartViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<ChartViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  public readonly DefaultDrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public readonly MinDrilldownSplitSize = MIN_DRILLDOWN_SPLIT_SIZE;
  public readonly MaxDrilldownSplitSize = MAX_DRILLDOWN_SPLIT_SIZE;

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: ChartViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;
  private _smartCategoryField: string | null = null;
  private _drilldownGridParams: RunViewParams | null = null;
  private drilldownTabs: PersistedDrilldownTab[] = [];
  private hasExplicitDrilldownConfig = false;
  private keptTopNCategories: string[] = [];
  private hasOtherRollupSlice = false;
  private sliceColorByCategory = new Map<string, string>();

  private _savedViewId: string | null = null;

  /** ID of the persisted `MJ: User Views` record backing the active view, or `null` for Default/unsaved views. */
  @Input()
  set SavedViewID(value: string | null) {
    const normalized = value?.trim() || null;
    const changed = !UUIDsEqual(this._savedViewId, normalized);
    this._savedViewId = normalized;
    if (changed && normalized && !this.hasExplicitDrilldownConfig) {
      // Never leak tabs hydrated from the per-entity default-view setting into a saved view.
      this.clearDrilldownInMemory(false);
      this.applyDrilldownFromConfig(this._config);
      this.Cdr.markForCheck();
    }
  }
  get SavedViewID(): string | null {
    return this._savedViewId;
  }

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
      this.hasExplicitDrilldownConfig = false;
      this.refreshSmartDefaults();
      this.clearDrilldownInMemory(false);
      this.restorePersistedDrilldown();
    }
    this.rebuildProjection();
    if (changed) {
      this.maybeRequestLoadAll();
    }
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input()
  set records(value: IViewRenderer['records']) {
    this._records = Array.isArray(value) ? [...value] : [];
    this.rebuildProjection();
    this.rehydrateDrilldownTabs();
  }
  get records(): IViewRenderer['records'] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  @Input()
  set config(value: ChartViewConfig) {
    this._config = value ?? {};
    this.rebuildProjection();
    this.applyDrilldownFromConfig(this._config);
  }
  get config(): ChartViewConfig {
    return this._config;
  }

  @Input()
  set totalRecordCount(value: number | undefined) {
    this._totalRecordCount = value;
    this.maybeRequestLoadAll();
  }
  get totalRecordCount(): number | undefined {
    return this._totalRecordCount;
  }

  @Input() page?: number;
  @Input() pageSize?: number;
  @Input() isLoading?: boolean;
  @Input() alternateBaseView: string | null = null;

  @Output() recordSelected: IViewRenderer['recordSelected'] = new EventEmitter();
  @Output() recordOpened: IViewRenderer['recordOpened'] = new EventEmitter();
  @Output() configChanged = new EventEmitter<ChartViewConfig>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();

  /** Latest projection built by `@memberjunction/viewing-core`'s {@link ChartSeriesEngine} (after Top-N rollup). */
  public Projection: ChartProjection = {
    Categories: [],
    Series: [],
    TotalRecords: 0,
    TruncatedCategoryCount: 0,
    RestrictedByFls: false,
  };

  /** Semantic-token-colored series bound into `@memberjunction/ng-charts` components. */
  public ThemedChartSeries: ChartSeries[] = [];

  /** Semantic-token-colored slices bound into `<mj-donut-chart>`. */
  public ThemedDonutSlices: DonutSlice[] = [];

  /** Clickable legend entries aligned 1:1 with {@link ThemedDonutSlices}. */
  public LegendEntries: ChartLegendEntry[] = [];

  /** Normalized SVG scatter plot points when `chartType === 'scatter'`. */
  public ScatterSvgPoints: ChartScatterSvgPoint[] = [];

  /** True when the inline Chart property sheet is expanded. */
  public ShowSettings = false;

  /** Open hydrated drill-down tabs rendered inside `<mj-drilldown-tabs-pane>`. */
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];

  /** Currently focused drill-down tab ID. */
  public ActiveDrilldownTabId: string | null = null;

  /** Current bottom pane percentage for the vertical `<mj-split-pane>`. */
  public DrilldownSplitSize: number = DEFAULT_DRILLDOWN_SPLIT_SIZE;

  /** Serializable open drill-down tabs (for testing and inspection). */
  get DrilldownTabs(): PersistedDrilldownTab[] {
    return this.drilldownTabs;
  }

  /** Active tab's label (kept for backward compatibility with single-tab callers/tests). */
  get DrilldownCategory(): string | null {
    return this.activeHydratedTab?.Tab.label ?? null;
  }

  /** Active tab's matching records (kept for backward compatibility with single-tab callers/tests). */
  get DrilldownRecords(): IViewRenderer['records'] {
    return this.activeHydratedTab?.Records ?? [];
  }

  get DrilldownGridParams(): RunViewParams | null {
    return this._drilldownGridParams;
  }

  ngOnInit(): void {
    this.refreshSmartDefaults();
    this.rebuildProjection();
    this.restorePersistedDrilldown();
    this.maybeRequestLoadAll();
  }

  /** Effective chart visualization type. */
  get EffectiveChartType(): ChartType {
    return this._config.chartType ?? 'bar';
  }

  /** Effective Top-N slice/category cap (`null` = show all; defaults to `8` for pie/donut). */
  get EffectiveTopN(): number | null {
    if (this._config.topN !== undefined) {
      return this._config.topN != null && this._config.topN > 0 ? Math.round(this._config.topN) : null;
    }
    if (this._config.maxCategories != null && this._config.maxCategories > 0) {
      return Math.round(this._config.maxCategories);
    }
    return this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut'
      ? DEFAULT_PIE_CHART_TOP_N
      : null;
  }

  /** True when tail categories beyond {@link EffectiveTopN} roll into an `"Other"` slice. */
  get EffectiveGroupOther(): boolean {
    return this._config.groupOther !== false;
  }

  /** Label used for the rolled-up overflow bucket. */
  get OverflowLabel(): string {
    return this._config.groupOverflowLabel?.trim() || 'Other';
  }

  /** Effective category sort order (defaults to `'value_desc'` when Top-N rollup or pie/donut is active). */
  get EffectiveSortBy(): ChartCategorySort {
    if (this._config.sortBy) {
      return this._config.sortBy;
    }
    if (this.EffectiveTopN != null || this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut') {
      return 'value_desc';
    }
    return 'category';
  }

  /** Effective legend placement (`'right'` by default for pie/donut, `'bottom'` for bar/line/area). */
  get EffectiveLegendPosition(): ChartLegendPosition {
    if (this._config.legendPosition) {
      return this._config.legendPosition;
    }
    return this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut' ? 'right' : 'bottom';
  }

  /** True when our interactive right/bottom legend is rendered alongside pie/donut charts. */
  get ShowCustomLegend(): boolean {
    return (
      (this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut') &&
      this.EffectiveLegendPosition !== 'hidden' &&
      this.LegendEntries.length > 0
    );
  }

  /** Effective category / X-axis field name (config override → smart low-cardinality default). */
  get EffectiveCategoryField(): string {
    if (this._config.categoryField) {
      return this._config.categoryField;
    }
    if (this._smartCategoryField) {
      return this._smartCategoryField;
    }
    const candidate = this._entity?.Fields.find((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'));
    return candidate?.Name ?? '';
  }

  /** Human-readable display label for the effective category field. */
  get EffectiveCategoryFieldLabel(): string {
    const fieldName = this.EffectiveCategoryField;
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  /** Human-readable chart title derived from entity & configured fields. */
  get ChartTitle(): string {
    const entityLabel = this._entity?.DisplayNameOrName ?? 'Entity';
    const cat = this.EffectiveCategoryFieldLabel || 'Category';
    return `${entityLabel} by ${cat}`;
  }

  /** Formatted grand total displayed inside donut center label. */
  get FormattedTotal(): string {
    const sum = this.ThemedDonutSlices.reduce(
      (acc, s) => acc + (s.Value != null && s.Value > 0 ? s.Value : 0),
      0
    );
    return Number.isInteger(sum) ? sum.toLocaleString() : sum.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  /** Handles property-sheet edits and propagates config upstream (preserving split size). */
  public OnPropSheetConfigChange(updated: ChartViewConfig): void {
    const categoryChanged = updated.categoryField !== this._config.categoryField;
    if (categoryChanged) {
      this.clearDrilldownInMemory(false);
    }
    this._config = {
      ...updated,
      drilldownCategory: null,
      drilldownTabs: categoryChanged ? [] : this.drilldownTabs,
      activeDrilldownTabId: categoryChanged ? null : this.ActiveDrilldownTabId,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.rebuildProjection();
    this.rehydrateDrilldownTabs();
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
  }

  /** Handles click on bar/area/line chart segments. */
  public OnCategoryPointClick(event: ChartPointEvent): void {
    this.openOrFocusCategoryTab(event.Category);
  }

  /** Handles click on donut/pie slice. */
  public OnDonutSliceClick(event: ChartSliceEvent): void {
    this.openOrFocusCategoryTab(event.Label);
  }

  /** Handles click on an interactive legend row (drills down into that slice or Other rollup). */
  public OnLegendItemClick(entry: ChartLegendEntry): void {
    this.openOrFocusCategoryTab(entry.Label);
  }

  /** Handles click on scatter point. */
  public OnScatterPointClick(point: ChartScatterPoint): void {
    const pkFields = this._entity?.PrimaryKeys ?? [];
    const predicates: DrilldownTabPredicate[] = [];
    for (const pk of pkFields) {
      const pkVal = point.Record[pk.Name];
      if (pkVal != null) {
        predicates.push({
          Field: pk.Name,
          FieldLabel: pk.DisplayNameOrName,
          Value: String(pkVal),
          IsBlank: false,
        });
      }
    }
    if (pkFields.length > 0 && predicates.length === pkFields.length) {
      this.openOrFocusTab({
        id: BuildDrilldownTabId(predicates),
        label: `${point.Series}: (${point.X}, ${point.Y})`,
        filterPredicates: predicates,
        accentColor: this.resolveCategoryColor(point.Series),
      });
    } else {
      this.openOrFocusCategoryTab(point.Series);
    }
  }

  /** Clicking a row in the drill-down grid opens it in the Record Inspector Drawer. */
  public OnDrilldownRowClick(event: AfterRowClickEventArgs): void {
    if (event.row) {
      this.recordSelected.emit(event.row);
    }
  }

  /** Double-clicking a row in the drill-down grid opens the full record. */
  public OnDrilldownRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) {
      this.recordOpened.emit(event.row);
    }
  }

  /** Activates an open drill-down tab and persists the active tab ID. */
  public OnDrilldownTabSelected(tabId: string): void {
    if (tabId === this.ActiveDrilldownTabId || !this.drilldownTabs.some((t) => t.id === tabId)) {
      return;
    }
    this.ActiveDrilldownTabId = tabId;
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Closes a single drill-down tab, focuses an adjacent tab (or hides pane when empty), and persists. */
  public OnDrilldownTabClosed(tabId: string): void {
    const result = CloseDrilldownTab(this.drilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Updates live split size as the vertical gutter is dragged. */
  public OnDrilldownSplitSizeChange(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.Cdr.markForCheck();
  }

  /** Persists the vertical splitter size once drag/keyboard resize completes. */
  public OnDrilldownSplitResizeEnd(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Switches the workspace to Grid mode filtered to the given drill-down tab's predicates. */
  public OnOpenDrilldownTabAsGridFilter(tab: PersistedDrilldownTab): void {
    if (!tab || tab.filterPredicates.length === 0) {
      return;
    }
    this.DrilldownToGridRequested.emit({
      Filters: tab.filterPredicates.map((p) => ({
        Field: p.Field,
        Value: p.IsBlank || (p.ExcludeValues && p.ExcludeValues.length > 0) ? null : p.Value,
        IsBlank: Boolean(p.IsBlank),
        ...(p.ExcludeValues && p.ExcludeValues.length > 0 ? { ExcludeValues: [...p.ExcludeValues] } : {}),
      })),
      Label: tab.label,
    });
  }

  /** Backward-compatible entry point opening the active tab as a Grid filter. */
  public OnOpenDrilldownAsGridFilter(): void {
    const active = this.activeHydratedTab;
    if (active) {
      this.OnOpenDrilldownTabAsGridFilter(active.Tab);
    }
  }

  /** Closes all open drill-down tabs while preserving the user's vertical split size preference. */
  public ClearDrilldown(persist = false): void {
    this.clearDrilldownInMemory(false);
    if (persist) {
      this.commitDrilldownConfigChange();
    }
    this.Cdr.markForCheck();
  }

  /**
   * Implements {@link IViewRenderer.ResetDrilldownTabs}: closes open drill-down tabs when the
   * view's active filters change so stale slices aren't left hanging, while preserving `DrilldownSplitSize`.
   */
  public ResetDrilldownTabs(): void {
    const hadTabs = this.drilldownTabs.length > 0 || Boolean(this._config.drilldownCategory);
    this.hasExplicitDrilldownConfig = true;
    this.clearDrilldownInMemory(false);
    this._config = {
      ...this._config,
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    if (hadTabs) {
      this.persistDefaultDrilldownState();
    }
    this.Cdr.markForCheck();
  }

  /** Toggles the inline Chart property sheet cleanly under OnPush. */
  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  /** Readable record summary label for drilldown helpers. */
  public DescribeRecord(record: IViewRenderer['records'][number]): string {
    const nameField = this._entity?.NameField?.Name;
    if (nameField && record[nameField] != null) {
      return String(record[nameField]);
    }
    if (this._entity) {
      const pk = BuildPkString(record, this._entity);
      if (pk) {
        return pk;
      }
    }
    return 'Record';
  }

  private get activeHydratedTab(): HydratedDrilldownTab | null {
    if (this.HydratedDrilldownTabs.length === 0) {
      return null;
    }
    if (this.ActiveDrilldownTabId) {
      const match = this.HydratedDrilldownTabs.find((entry) => entry.Tab.id === this.ActiveDrilldownTabId);
      if (match) {
        return match;
      }
    }
    return this.HydratedDrilldownTabs[0];
  }

  private resolveCategoryColor(categoryLabel: string): string {
    return (
      this.sliceColorByCategory.get(categoryLabel.trim().toLowerCase()) ??
      (categoryLabel === this.OverflowLabel && this.hasOtherRollupSlice ? CHART_OTHER_SLICE_COLOR : CHART_VIZ_TOKENS[0])
    );
  }

  private openOrFocusCategoryTab(categoryLabel: string): void {
    const fieldName = this.EffectiveCategoryField;
    if (!fieldName) {
      return;
    }
    const fieldLabel = this.EffectiveCategoryFieldLabel;
    const isOtherRollup =
      this.hasOtherRollupSlice &&
      categoryLabel === this.OverflowLabel &&
      this.keptTopNCategories.length > 0;

    let predicates: DrilldownTabPredicate[];
    if (isOtherRollup) {
      predicates = [
        {
          Field: fieldName,
          FieldLabel: fieldLabel,
          Value: null,
          IsBlank: false,
          ExcludeValues: [...this.keptTopNCategories],
        },
      ];
    } else {
      const isBlank = categoryLabel === '(Blank)';
      predicates = [
        {
          Field: fieldName,
          FieldLabel: fieldLabel,
          Value: isBlank ? null : categoryLabel,
          IsBlank: isBlank,
        },
      ];
    }

    this.openOrFocusTab({
      id: BuildDrilldownTabId(predicates),
      label: `${fieldLabel}: ${categoryLabel}`,
      filterPredicates: predicates,
      accentColor: this.resolveCategoryColor(categoryLabel),
    });
  }

  private openOrFocusTab(candidate: PersistedDrilldownTab): void {
    const result = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  private commitDrilldownConfigChange(): void {
    this.hasExplicitDrilldownConfig = true;
    this._config = {
      ...this._config,
      drilldownCategory: null,
      drilldownTabs: this.drilldownTabs.map((t) => ({
        id: t.id,
        label: t.label,
        filterPredicates: t.filterPredicates.map((p) => ({
          ...p,
          ...(p.ExcludeValues ? { ExcludeValues: [...p.ExcludeValues] } : {}),
        })),
        ...(t.accentColor ? { accentColor: t.accentColor } : {}),
      })),
      activeDrilldownTabId: this.ActiveDrilldownTabId,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
  }

  private applyDrilldownFromConfig(cfg: ChartViewConfig): void {
    if (cfg.drilldownSplitSize != null) {
      this.DrilldownSplitSize = ClampDrilldownSplitSize(cfg.drilldownSplitSize);
    }

    if (Array.isArray(cfg.drilldownTabs)) {
      this.hasExplicitDrilldownConfig = true;
      this.drilldownTabs = NormalizePersistedDrilldownTabs(cfg.drilldownTabs);
      this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, cfg.activeDrilldownTabId);
      this.rehydrateDrilldownTabs();
      return;
    }

    // Legacy single-tab migration (`drilldownCategory`)
    if (cfg.drilldownCategory && this.EffectiveCategoryField) {
      this.hasExplicitDrilldownConfig = true;
      const isBlank = cfg.drilldownCategory === '(Blank)';
      const predicates: DrilldownTabPredicate[] = [
        {
          Field: this.EffectiveCategoryField,
          FieldLabel: this.EffectiveCategoryFieldLabel,
          Value: isBlank ? null : cfg.drilldownCategory,
          IsBlank: isBlank,
        },
      ];
      const migrated: PersistedDrilldownTab = {
        id: BuildDrilldownTabId(predicates),
        label: `${this.EffectiveCategoryFieldLabel}: ${cfg.drilldownCategory}`,
        filterPredicates: predicates,
        accentColor: this.resolveCategoryColor(cfg.drilldownCategory),
      };
      this.drilldownTabs = [migrated];
      this.ActiveDrilldownTabId = migrated.id;
      this.rehydrateDrilldownTabs();
    }
  }

  private clearDrilldownInMemory(resetSplitSize: boolean): void {
    this.drilldownTabs = [];
    this.ActiveDrilldownTabId = null;
    this.HydratedDrilldownTabs = [];
    if (resetSplitSize) {
      this.DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
    }
  }

  private rehydrateDrilldownTabs(): void {
    // Re-sync each open tab's accentColor against the live rendered chart palette so tabs always
    // match their corresponding pie slice or bar color even across palette/Top-N changes.
    this.drilldownTabs = this.drilldownTabs.map((tab) => {
      const liveColor = this.resolveAccentColorForTab(tab);
      return liveColor && liveColor !== tab.accentColor ? { ...tab, accentColor: liveColor } : tab;
    });
    this.HydratedDrilldownTabs = HydrateDrilldownTabs(this.drilldownTabs, this._records);
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, this.ActiveDrilldownTabId);
  }

  private resolveAccentColorForTab(tab: PersistedDrilldownTab): string | undefined {
    const primary = tab.filterPredicates[0];
    if (!primary) {
      return tab.accentColor;
    }
    if (Array.isArray(primary.ExcludeValues) && primary.ExcludeValues.length > 0) {
      return CHART_OTHER_SLICE_COLOR;
    }
    const categoryKey = (primary.IsBlank || primary.Value == null ? '(Blank)' : primary.Value).trim().toLowerCase();
    return this.sliceColorByCategory.get(categoryKey) ?? tab.accentColor;
  }

  private refreshSmartDefaults(): void {
    if (!this._entity) {
      this._smartCategoryField = null;
      return;
    }
    const defaults = ResolveSmartViewDefaults(this._entity, this.currentUser);
    this._smartCategoryField = defaults.ChartCategoryField;
  }

  private persistDefaultDrilldownState(): void {
    // Only write the per-entity fallback setting for unsaved/default views — saved views persist via DisplayState.viewTypeConfigs.
    if (this.SavedViewID || !this._entity?.ID) {
      return;
    }
    try {
      const key = `${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      const payload: PersistedDrilldownState = {
        drilldownTabs: this.drilldownTabs,
        activeDrilldownTabId: this.ActiveDrilldownTabId,
        drilldownSplitSize: this.DrilldownSplitSize,
      };
      const serialized = JSON.stringify(payload);
      // Persist immediately so an instant browser refresh after adding/removing tabs never loses the change.
      if (typeof UserInfoEngine.Instance.SetSetting === 'function') {
        void UserInfoEngine.Instance.SetSetting(key, serialized);
      } else {
        UserInfoEngine.Instance.SetSettingDebounced(key, serialized);
      }
    } catch {
      // Safe fallback in unit tests without UserInfoEngine
    }
  }

  private restorePersistedDrilldown(): void {
    if (this.hasExplicitDrilldownConfig || Array.isArray(this._config.drilldownTabs) || this._config.drilldownCategory) {
      this.applyDrilldownFromConfig(this._config);
      return;
    }
    if (this.SavedViewID || !this._entity?.ID) {
      return;
    }
    try {
      const raw = UserInfoEngine.Instance.GetSetting(`${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (!raw || raw.trim().length === 0) {
        return;
      }
      const trimmed = raw.trim();
      if (trimmed.startsWith('{')) {
        const parsed = SafeJSONParse<PersistedDrilldownState>(trimmed, false);
        if (parsed) {
          if (parsed.drilldownSplitSize != null) {
            this.DrilldownSplitSize = ClampDrilldownSplitSize(parsed.drilldownSplitSize);
          }
          this.drilldownTabs = NormalizePersistedDrilldownTabs(parsed.drilldownTabs);
          this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, parsed.activeDrilldownTabId);
          this.rehydrateDrilldownTabs();
        }
      } else if (this.EffectiveCategoryField) {
        const isBlank = trimmed === '(Blank)';
        const predicates: DrilldownTabPredicate[] = [
          {
            Field: this.EffectiveCategoryField,
            FieldLabel: this.EffectiveCategoryFieldLabel,
            Value: isBlank ? null : trimmed,
            IsBlank: isBlank,
          },
        ];
        const tab: PersistedDrilldownTab = {
          id: BuildDrilldownTabId(predicates),
          label: `${this.EffectiveCategoryFieldLabel}: ${trimmed}`,
          filterPredicates: predicates,
          accentColor: this.resolveCategoryColor(trimmed),
        };
        this.drilldownTabs = [tab];
        this.ActiveDrilldownTabId = tab.id;
        this.rehydrateDrilldownTabs();
      }
    } catch {
      // Safe fallback in unit tests
    }
  }

  private rebuildProjection(): void {
    const categoryField = this.EffectiveCategoryField;
    if (!this._entity || !categoryField) {
      this.Projection = {
        Categories: [],
        Series: [],
        TotalRecords: 0,
        TruncatedCategoryCount: 0,
        RestrictedByFls: false,
      };
      this.ThemedChartSeries = [];
      this.ThemedDonutSlices = [];
      this.LegendEntries = [];
      this.ScatterSvgPoints = [];
      this.keptTopNCategories = [];
      this.hasOtherRollupSlice = false;
      this.sliceColorByCategory.clear();
      this.Cdr.markForCheck();
      return;
    }

    const topN = this.EffectiveTopN;
    const groupOther = this.EffectiveGroupOther;
    const overflowLabel = this.OverflowLabel;

    // Build full sorted projection first so we can deterministically track kept Top-N categories
    // and support both `groupOther: true` (roll tail into "Other") and `groupOther: false` (drop tail).
    const fullProjection = ChartSeriesEngine.Build(
      this._records,
      {
        ChartType: this.EffectiveChartType,
        CategoryField: categoryField,
        ValueField: this._config.valueField,
        SeriesField: this._config.seriesField,
        Op: this._config.op ?? 'count',
        DateBucket: this._config.dateBucket,
        SortBy: this.EffectiveSortBy,
      },
      this._entity,
      this.currentUser
    );

    if (
      !fullProjection.RestrictedByFls &&
      this.EffectiveChartType !== 'scatter' &&
      topN != null &&
      fullProjection.Categories.length > topN
    ) {
      const keptCats = fullProjection.Categories.slice(0, topN);
      const tailCount = fullProjection.Categories.length - topN;
      this.keptTopNCategories = keptCats;
      this.hasOtherRollupSlice = groupOther;

      if (groupOther) {
        const rollupProjection = ChartSeriesEngine.Build(
          this._records,
          {
            ChartType: this.EffectiveChartType,
            CategoryField: categoryField,
            ValueField: this._config.valueField,
            SeriesField: this._config.seriesField,
            Op: this._config.op ?? 'count',
            DateBucket: this._config.dateBucket,
            SortBy: this.EffectiveSortBy,
            MaxCategories: topN,
            GroupOverflowLabel: overflowLabel,
          },
          this._entity,
          this.currentUser
        );
        this.Projection = rollupProjection;
      } else {
        this.Projection = {
          ...fullProjection,
          Categories: keptCats,
          Series: fullProjection.Series.map((s) => ({
            Name: s.Name,
            Data: s.Data.slice(0, topN),
          })),
          TruncatedCategoryCount: tailCount,
        };
      }
    } else {
      this.Projection = fullProjection;
      this.keptTopNCategories = [];
      this.hasOtherRollupSlice = false;
    }

    this.ThemedChartSeries = this.Projection.Series.map((s, idx) => ({
      Name: s.Name,
      Values: s.Data,
      Color: CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
    }));

    this.sliceColorByCategory.clear();
    const primarySeries = this.Projection.Series[0];
    this.ThemedDonutSlices = this.Projection.Categories.map((label, idx) => {
      const isOther = this.hasOtherRollupSlice && idx === this.Projection.Categories.length - 1 && label === overflowLabel;
      const color = isOther ? CHART_OTHER_SLICE_COLOR : CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length];
      this.sliceColorByCategory.set(label.trim().toLowerCase(), color);
      return {
        Label: label,
        Value: Number(primarySeries?.Data[idx] ?? 0),
        Color: color,
      };
    });

    const total = this.ThemedDonutSlices.reduce(
      (acc, s) => acc + (s.Value != null && s.Value > 0 ? s.Value : 0),
      0
    );
    this.LegendEntries = this.ThemedDonutSlices.map((slice, idx) => {
      const val = slice.Value != null && Number.isFinite(slice.Value) ? slice.Value : 0;
      const pct = total > 0 ? Math.round((val / total) * 100) : 0;
      const isOther =
        this.hasOtherRollupSlice &&
        idx === this.ThemedDonutSlices.length - 1 &&
        slice.Label === overflowLabel;
      return {
        Label: slice.Label,
        Color: slice.Color ?? CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
        Value: val,
        FormattedValue: Number.isInteger(val)
          ? val.toLocaleString()
          : val.toLocaleString(undefined, { maximumFractionDigits: 2 }),
        PercentLabel: `${pct}%`,
        IsOther: isOther,
      };
    });

    this.ScatterSvgPoints = this.buildScatterPoints(this.Projection.ScatterPoints ?? []);
    this.Cdr.markForCheck();
  }

  private buildScatterPoints(points: ChartScatterPoint[]): ChartScatterSvgPoint[] {
    if (points.length === 0) {
      return [];
    }
    const xs = points.map((p) => p.X);
    const ys = points.map((p) => p.Y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;
    const seriesIndexMap = new Map<string, number>();

    return points.map((p) => {
      if (!seriesIndexMap.has(p.Series)) {
        seriesIndexMap.set(p.Series, seriesIndexMap.size);
      }
      const colorIdx = seriesIndexMap.get(p.Series) ?? 0;
      return {
        XPercent: (p.X - minX) / spanX,
        YPercent: (p.Y - minY) / spanY,
        Color: CHART_VIZ_TOKENS[colorIdx % CHART_VIZ_TOKENS.length],
        Tooltip: `${p.Series}: (${p.X}, ${p.Y})`,
        Source: p,
      };
    });
  }

  private maybeRequestLoadAll(): void {
    if (!this._entity) {
      return;
    }
    if (this._requestedLoadAllForEntityId === this._entity.ID) {
      return;
    }
    const hasMoreRows = this._totalRecordCount != null && this._totalRecordCount > this._records.length;
    if (this._records.length === 0 || hasMoreRows) {
      this._requestedLoadAllForEntityId = this._entity.ID;
      this.dataRequest.emit({ loadAll: true });
    }
  }

  private get currentUser(): UserInfo | undefined {
    return this.ProviderToUse?.CurrentUser;
  }
}

/** Tree-shaking guard preserving {@link ChartViewRendererComponent} and {@link ChartViewPropSheetComponent}. */
export function LoadChartViewRenderer(): void {
  // no-op
}
