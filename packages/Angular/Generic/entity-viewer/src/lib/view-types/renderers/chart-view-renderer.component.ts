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
import { UUIDsEqual } from '@memberjunction/global';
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
 * `<mj-entity-data-grid>` drill-down panel with persisted state and "Open as Grid Filter".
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
      } @else {
        <div class="chart-canvas-wrap" [class.chart-canvas-wrap--with-drilldown]="DrilldownCategory !== null">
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
        </div>

        @if (DrilldownCategory !== null) {
          <div class="chart-drilldown-panel" data-testid="chart-drilldown-panel">
            <div class="chart-drilldown-breadcrumb">
              <div class="chart-drilldown-chips">
                <i class="fa-solid fa-filter chart-drilldown-icon" aria-hidden="true"></i>
                <span class="chart-drilldown-chip">
                  <span class="chart-drilldown-chip-field">{{ EffectiveCategoryFieldLabel }}:</span>
                  <strong>{{ DrilldownCategory }}</strong>
                </span>
                <span class="chart-drilldown-count">{{ DrilldownRecords.length }} {{ DrilldownRecords.length === 1 ? 'record' : 'records' }}</span>
              </div>
              <div class="chart-drilldown-actions">
                <button
                  mjButton
                  type="button"
                  Variant="outline"
                  Size="sm"
                  data-testid="chart-drilldown-open-grid-btn"
                  (click)="OnOpenDrilldownAsGridFilter()">
                  <i class="fa-solid fa-table" aria-hidden="true"></i>
                  <span>Open as Grid Filter</span>
                </button>
                <button
                  mjButton
                  type="button"
                  Variant="icon"
                  Size="sm"
                  AriaLabel="Close drilldown"
                  data-testid="chart-drilldown-close-btn"
                  (click)="ClearDrilldown(true)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
            </div>
            <div class="chart-drilldown-grid-wrap">
              @if (entity && DrilldownGridParams) {
                <mj-entity-data-grid
                  [Provider]="Provider"
                  [Data]="DrilldownRecords"
                  [Params]="DrilldownGridParams"
                  [AllowLoad]="false"
                  [AutoLoadEntityActions]="false"
                  [ShowToolbar]="false"
                  [ShowPager]="false"
                  [SelectionMode]="'none'"
                  [Height]="240"
                  (AfterRowClick)="OnDrilldownRowClick($event)"
                  (AfterRowDoubleClick)="OnDrilldownRowDoubleClick($event)">
                </mj-entity-data-grid>
              }
            </div>
          </div>
        }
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
    .chart-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
      padding: 16px;
    }
    .chart-canvas-wrap--with-drilldown {
      flex: 1 1 52%;
      min-height: 180px;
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
    .chart-drilldown-panel {
      flex: 0 0 auto;
      display: flex;
      flex-direction: column;
      border-top: 2px solid var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }
    .chart-drilldown-breadcrumb {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .chart-drilldown-chips,
    .chart-drilldown-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .chart-drilldown-icon {
      color: var(--mj-brand-primary);
      font-size: 12px;
    }
    .chart-drilldown-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-text-primary);
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
    }
    .chart-drilldown-chip-field {
      color: var(--mj-text-secondary);
    }
    .chart-drilldown-count {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-muted);
    }
    .chart-drilldown-grid-wrap {
      height: 240px;
      min-height: 180px;
      overflow: hidden;
    }
  `],
})
export class ChartViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<ChartViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: ChartViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;
  private _smartCategoryField: string | null = null;
  private _drilldownGridParams: RunViewParams | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
      this.refreshSmartDefaults();
      this.ClearDrilldown(false);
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
    if (this.DrilldownCategory !== null) {
      this.refreshDrilldownRecords(this.DrilldownCategory);
    }
  }
  get records(): IViewRenderer['records'] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  @Input()
  set config(value: ChartViewConfig) {
    this._config = value ?? {};
    if (this._config.drilldownCategory && this.DrilldownCategory === null) {
      this.DrilldownCategory = this._config.drilldownCategory;
      this.refreshDrilldownRecords(this.DrilldownCategory);
    }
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

  /** Selected category label for interactive drilldown. */
  public DrilldownCategory: string | null = null;

  /** Matching source records for {@link DrilldownCategory}. */
  public DrilldownRecords: IViewRenderer['records'] = [];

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

  /** Handles property-sheet edits and propagates config upstream. */
  public OnPropSheetConfigChange(updated: ChartViewConfig): void {
    this._config = { ...updated, drilldownCategory: null };
    this.configChanged.emit(this._config);
    this.ClearDrilldown(true);
    this.rebuildProjection();
  }

  /** Handles click on bar/area/line chart segments. */
  public OnCategoryPointClick(event: ChartPointEvent): void {
    this.selectDrilldownCategory(event.Category);
  }

  /** Handles click on donut/pie slice. */
  public OnDonutSliceClick(event: ChartSliceEvent): void {
    this.selectDrilldownCategory(event.Label);
  }

  /** Handles click on scatter point. */
  public OnScatterPointClick(point: ChartScatterPoint): void {
    this.DrilldownCategory = `${point.Series}: (${point.X}, ${point.Y})`;
    this.DrilldownRecords = [point.Record];
    this.recordSelected.emit(point.Record);
    this.Cdr.markForCheck();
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

  /** Switches the workspace to Grid mode filtered to the active drill-down category. */
  public OnOpenDrilldownAsGridFilter(): void {
    if (this.DrilldownCategory === null || !this.EffectiveCategoryField) {
      return;
    }
    const isBlank = this.DrilldownCategory === '(Blank)';
    this.DrilldownToGridRequested.emit({
      Filters: [
        {
          Field: this.EffectiveCategoryField,
          Value: isBlank ? null : this.DrilldownCategory,
          IsBlank: isBlank,
        },
      ],
      Label: `${this.EffectiveCategoryFieldLabel}: ${this.DrilldownCategory}`,
    });
  }

  /** Closes the active drilldown panel. */
  public ClearDrilldown(persist = false): void {
    this.DrilldownCategory = null;
    this.DrilldownRecords = [];
    if (persist) {
      this.persistDrilldownState(null);
      if (this._config.drilldownCategory) {
        this._config = { ...this._config, drilldownCategory: null };
        this.configChanged.emit(this._config);
      }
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

  private selectDrilldownCategory(categoryLabel: string): void {
    this.DrilldownCategory = categoryLabel;
    this.refreshDrilldownRecords(categoryLabel);
    this.persistDrilldownState(categoryLabel);
    this._config = { ...this._config, drilldownCategory: categoryLabel };
    this.configChanged.emit(this._config);
    if (this.DrilldownRecords.length > 0) {
      this.recordSelected.emit(this.DrilldownRecords[0]);
    }
    this.Cdr.markForCheck();
  }

  private refreshDrilldownRecords(categoryLabel: string): void {
    const fieldName = this.EffectiveCategoryField;
    this.DrilldownRecords = fieldName
      ? this._records.filter((rec) => {
          const raw = rec[fieldName];
          const formatted = raw == null || String(raw).trim() === '' ? '(Blank)' : String(raw).trim();
          return formatted === categoryLabel;
        })
      : [];
  }

  private refreshSmartDefaults(): void {
    if (!this._entity) {
      this._smartCategoryField = null;
      return;
    }
    const defaults = ResolveSmartViewDefaults(this._entity, this.currentUser);
    this._smartCategoryField = defaults.ChartCategoryField;
  }

  private persistDrilldownState(categoryLabel: string | null): void {
    if (!this._entity?.ID) {
      return;
    }
    try {
      const key = `${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      UserInfoEngine.Instance.SetSettingDebounced(key, categoryLabel ?? '');
    } catch {
      // Safe fallback in unit tests without UserInfoEngine
    }
  }

  private restorePersistedDrilldown(): void {
    if (this._config.drilldownCategory) {
      this.DrilldownCategory = this._config.drilldownCategory;
      this.refreshDrilldownRecords(this.DrilldownCategory);
      return;
    }
    if (!this._entity?.ID) {
      return;
    }
    try {
      const saved = UserInfoEngine.Instance.GetSetting(`${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (saved && saved.trim().length > 0) {
        this.DrilldownCategory = saved.trim();
        this.refreshDrilldownRecords(this.DrilldownCategory);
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
