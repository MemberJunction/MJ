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
  ChartProjection,
  ChartScatterPoint,
  ChartSeriesEngine,
  ChartType,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest } from '../view-type.contracts';
import { ChartViewConfig } from './chart-view-prop-sheet.component';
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

const CHART_DRILLDOWN_SETTING_PREFIX = 'mj.view.drilldown.chart.';

/** Normalized SVG coordinate for scatter-mode rendering. */
export interface ChartScatterSvgPoint {
  XPercent: number;
  YPercent: number;
  Color: string;
  Tooltip: string;
  Source: ChartScatterPoint;
}

/**
 * Chart view renderer (`ChartViewType`) implementing {@link IViewRenderer}.
 * Uses {@link ResolveSmartViewDefaults} for intelligent low-cardinality defaults,
 * aggregates records through {@link ChartSeriesEngine}, and opens an interactive
 * multi-tab `<mj-drilldown-tabs-pane>` inside a resizable vertical `<mj-split-pane>`.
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
            <span class="chart-truncated-badge">
              +{{ Projection.TruncatedCategoryCount }} grouped in {{ config.groupOverflowLabel ?? 'Other' }}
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
        @switch (EffectiveChartType) {
          @case ('donut') {
            <mj-donut-chart
              [AriaLabel]="ChartTitle"
              [Slices]="ThemedDonutSlices"
              [InnerRadiusRatio]="0.68"
              [ShowPercentLabels]="true"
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
              (SliceClick)="OnDonutSliceClick($event)">
            </mj-donut-chart>
          }
          @case ('area') {
            <mj-area-chart
              [AriaLabel]="ChartTitle"
              [Categories]="Projection.Categories"
              [Series]="ThemedChartSeries"
              [StackMode]="config.stacked ? 'stacked' : 'none'"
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
              (SegmentClick)="OnCategoryPointClick($event)">
            </mj-bar-chart>
          }
        }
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
      min-height: 0;
      overflow: auto;
      padding: 16px;
    }
    .chart-canvas-wrap--split {
      height: 100%;
      box-sizing: border-box;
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
      height: 320px;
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

  /** ID of the persisted `MJ: User Views` record backing the active view, or `null` for Default/unsaved views. */
  @Input() SavedViewID: string | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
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
    this.applyDrilldownFromConfig(this._config);
    this.rebuildProjection();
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

  /** Latest projection built by `@memberjunction/viewing-core`'s {@link ChartSeriesEngine}. */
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
    this.restorePersistedDrilldown();
    this.rebuildProjection();
    this.maybeRequestLoadAll();
  }

  /** Effective chart visualization type. */
  get EffectiveChartType(): ChartType {
    return this._config.chartType ?? 'bar';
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

  /** Handles property-sheet edits and propagates config upstream (resetting stale drill-down tabs while preserving split size). */
  public OnPropSheetConfigChange(updated: ChartViewConfig): void {
    this.clearDrilldownInMemory(false);
    this._config = {
      ...updated,
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
    this.rebuildProjection();
  }

  /** Handles click on bar/area/line chart segments. */
  public OnCategoryPointClick(event: ChartPointEvent): void {
    this.openOrFocusCategoryTab(event.Category);
  }

  /** Handles click on donut/pie slice. */
  public OnDonutSliceClick(event: ChartSliceEvent): void {
    this.openOrFocusCategoryTab(event.Label);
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
      });
    } else {
      this.openOrFocusCategoryTab(point.Series);
    }
    this.recordSelected.emit(point.Record);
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
    const clamped = ClampDrilldownSplitSize(size);
    this.DrilldownSplitSize = clamped;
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
        Value: p.IsBlank ? null : p.Value,
        IsBlank: Boolean(p.IsBlank),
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

  private openOrFocusCategoryTab(categoryLabel: string): void {
    const fieldName = this.EffectiveCategoryField;
    if (!fieldName) {
      return;
    }
    const isBlank = categoryLabel === '(Blank)';
    const fieldLabel = this.EffectiveCategoryFieldLabel;
    const predicates: DrilldownTabPredicate[] = [
      {
        Field: fieldName,
        FieldLabel: fieldLabel,
        Value: isBlank ? null : categoryLabel,
        IsBlank: isBlank,
      },
    ];
    this.openOrFocusTab({
      id: BuildDrilldownTabId(predicates),
      label: `${fieldLabel}: ${categoryLabel}`,
      filterPredicates: predicates,
    });
  }

  private openOrFocusTab(candidate: PersistedDrilldownTab): void {
    const result = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();

    const active = this.activeHydratedTab;
    if (active && active.Records.length > 0) {
      this.recordSelected.emit(active.Records[0]);
    }
    this.Cdr.markForCheck();
  }

  private commitDrilldownConfigChange(): void {
    this._config = {
      ...this._config,
      drilldownCategory: null,
      drilldownTabs: this.drilldownTabs.map((t) => ({
        id: t.id,
        label: t.label,
        filterPredicates: t.filterPredicates.map((p) => ({ ...p })),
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
    this.HydratedDrilldownTabs = HydrateDrilldownTabs(this.drilldownTabs, this._records);
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, this.ActiveDrilldownTabId);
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
      UserInfoEngine.Instance.SetSettingDebounced(key, JSON.stringify(payload));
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
        // Legacy plain-string category setting migration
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
      this.ScatterSvgPoints = [];
      this.Cdr.markForCheck();
      return;
    }

    this.Projection = ChartSeriesEngine.Build(
      this._records,
      {
        ChartType: this.EffectiveChartType,
        CategoryField: categoryField,
        ValueField: this._config.valueField,
        SeriesField: this._config.seriesField,
        Op: this._config.op ?? 'count',
        DateBucket: this._config.dateBucket,
        SortBy: this._config.sortBy,
        MaxCategories: this._config.maxCategories,
        GroupOverflowLabel: this._config.groupOverflowLabel,
      },
      this._entity,
      this.currentUser
    );

    this.ThemedChartSeries = this.Projection.Series.map((s, idx) => ({
      Name: s.Name,
      Values: s.Data,
      Color: CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
    }));

    const primarySeries = this.Projection.Series[0];
    this.ThemedDonutSlices = this.Projection.Categories.map((label, idx) => ({
      Label: label,
      Value: Number(primarySeries?.Data[idx] ?? 0),
      Color: CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
    }));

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
