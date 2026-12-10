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
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { ChartPointEvent, ChartSeries, ChartSliceEvent, DonutSlice } from '@memberjunction/ng-charts';
import {
  BuildPkString,
  ChartProjection,
  ChartScatterPoint,
  ChartSeriesEngine,
  ChartType,
} from '@memberjunction/viewing-core';
import { IViewRenderer, ViewDataRequest } from '../view-type.contracts';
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
 * Aggregates records through `@memberjunction/viewing-core`'s {@link ChartSeriesEngine}
 * (respecting field-level security, date bucketing, and category caps) and renders via
 * `@memberjunction/ng-charts` (`<mj-bar-chart>`, `<mj-area-chart>`, `<mj-donut-chart>`)
 * using `--mj-viz-1`..`--mj-viz-8` palette tokens with interactive category drilldown.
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
        <div class="chart-canvas-wrap">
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

        @if (DrilldownCategory) {
          <div class="chart-drilldown-panel" data-testid="chart-drilldown-panel">
            <div class="chart-drilldown-header">
              <span>Drilldown: <strong>{{ DrilldownCategory }}</strong> ({{ DrilldownRecords.length }})</span>
              <button
                mjButton
                type="button"
                Variant="icon"
                Size="sm"
                AriaLabel="Close drilldown"
                (click)="ClearDrilldown()">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
            <div class="chart-drilldown-list">
              @for (rec of DrilldownRecords.slice(0, 25); track $index) {
                <button
                  mjButton
                  type="button"
                  Variant="flat"
                  Size="sm"
                  (click)="recordSelected.emit(rec)"
                  (dblclick)="recordOpened.emit(rec)">
                  {{ DescribeRecord(rec) }}
                </button>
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
      max-height: 180px;
      overflow: auto;
      border-top: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      padding: 8px 12px;
    }
    .chart-drilldown-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      color: var(--mj-text-secondary);
      margin-bottom: 6px;
    }
    .chart-drilldown-list {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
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

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this.ClearDrilldown();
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

  ngOnInit(): void {
    this.rebuildProjection();
    this.maybeRequestLoadAll();
  }

  /** Effective chart visualization type. */
  get EffectiveChartType(): ChartType {
    return this._config.chartType ?? 'bar';
  }

  /** Effective category / X-axis field name. */
  get EffectiveCategoryField(): string {
    if (this._config.categoryField) {
      return this._config.categoryField;
    }
    const candidate = this._entity?.Fields.find((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'));
    return candidate?.Name ?? '';
  }

  /** Human-readable chart title derived from entity & configured fields. */
  get ChartTitle(): string {
    const entityLabel = this._entity?.DisplayNameOrName ?? 'Entity';
    const cat = this.EffectiveCategoryField || 'Category';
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
    this._config = { ...updated };
    this.configChanged.emit(this._config);
    this.ClearDrilldown();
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

  /** Closes the active drilldown panel. */
  public ClearDrilldown(): void {
    this.DrilldownCategory = null;
    this.DrilldownRecords = [];
  }

  /** Toggles the inline Chart property sheet cleanly under OnPush. */
  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  /** Readable record summary label for drilldown buttons. */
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
    const fieldName = this.EffectiveCategoryField;
    this.DrilldownCategory = categoryLabel;
    this.DrilldownRecords = fieldName
      ? this._records.filter((rec) => String(rec[fieldName] ?? '(Blank)') === categoryLabel)
      : [];
    if (this.DrilldownRecords.length > 0) {
      this.recordSelected.emit(this.DrilldownRecords[0]);
    }
    this.Cdr.markForCheck();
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
