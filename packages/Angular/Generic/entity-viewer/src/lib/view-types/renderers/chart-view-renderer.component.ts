import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ComponentRef,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  ViewContainerRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, IsDateOnlySQLType, RunViewParams, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartPointEvent,
  ChartSeries,
  ChartSliceEvent,
  ChartValueFormatter,
  ComboChartPointEvent,
  DonutSlice,
  MJComboChartComponent,
  MJScatterChartComponent,
  ScatterChartPoint,
  ScatterChartPointEvent,
} from '@memberjunction/ng-charts';
import {
  BuildDateBucketRange,
  BuildDateBucketSqlPredicate,
  BuildPkString,
  ChartCategorySort,
  ChartDateBucket,
  ChartProjection,
  ChartScatterPoint,
  ChartSeriesEngine,
  ChartType,
  DateBucketRange,
  FormatDateBucket,
  PivotAggregatorEngine,
  ResolveSmartViewDefaults,
  ViewingFieldValue,
} from '@memberjunction/viewing-core';
import { Subscription } from 'rxjs';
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

/** Normalized SVG coordinate for scatter-mode rendering (kept for backward compatibility). */
export interface ChartScatterSvgPoint {
  XPercent: number;
  YPercent: number;
  Color: string;
  Tooltip: string;
  Source: ChartScatterPoint;
}

/** Interactive legend entry rendered alongside pie/donut charts. */
export interface ChartLegendEntry {
  Label: string;
  Color: string;
  Value: number;
  FormattedValue: string;
  PercentLabel: string;
  IsOther: boolean;
  CategoryIndex?: number;
}

/** Forward-compatible projection shape exposing index-aligned overflow flags from `@memberjunction/viewing-core`. */
type ChartProjectionWithOverflow = ChartProjection & {
  CategoryIsOverflow?: readonly boolean[];
  OverflowCategoryIndex?: number;
};

/** Clickable series visibility toggle pill rendered above cartesian / combo / scatter charts. */
export interface ChartSeriesPill {
  Name: string;
  Color: string;
  IsHidden: boolean;
  IsSecondaryLine: boolean;
}

/** Date-bucket range metadata attached to a Chart drill-down grid filter request. */
export interface ChartDrilldownDateRange extends DateBucketRange {
  Field: string;
  Bucket: ChartDateBucket;
  Negate?: boolean;
}

/** Chart drill-down grid filter payload carrying prebuilt SQL range predicates for date-bucketed slices. */
export interface ChartDrilldownFilterRequest extends ViewDrilldownFilterRequest {
  SqlFilter?: string;
  DateRanges?: ChartDrilldownDateRange[];
}

/**
 * Next-Gen Chart Studio renderer (`ChartViewType`) implementing {@link IViewRenderer}.
 * Supports 9 visual chart styles (Bar, Stacked, H-Bar, Line, Area, Donut w/ center KPI,
 * Pie, Dual-Axis Combo Bar+Line, and Cartesian Scatter w/ OLS Trendline & R²), sleek
 * floating Chart Studio popover (zero vertical canvas squeeze), clickable series-toggle
 * legend pills, SVG/PNG export, color-matched multi-tab `<mj-drilldown-tabs-pane>`,
 * and zero-chrome Compact Dashboard Card Mode.
 */
@Component({
  standalone: false,
  selector: 'mj-chart-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="chart-view-shell" [class.chart-view-shell--compact]="IsCompactCardMode">
      @if (!IsCompactCardMode) {
        <div class="chart-view-toolbar" data-testid="chart-toolbar">
          <div class="chart-toolbar-left">
            <i class="fa-solid fa-chart-column chart-toolbar-icon" aria-hidden="true"></i>
            <span class="chart-summary-label">{{ ChartTitle }}</span>
            <span class="chart-meta-pill">{{ Projection.TotalRecords }} records</span>
            @if (config.dateBucket) {
              <span class="chart-meta-pill" data-testid="chart-date-bucket-pill">Bucket: {{ config.dateBucket }}</span>
            }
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
              AriaLabel="Toggle data labels"
              data-testid="chart-data-labels-btn"
              [Toggleable]="true"
              [Selected]="EffectiveShowDataLabels"
              (click)="ToggleDataLabels()">
              <span>Data Labels: {{ EffectiveShowDataLabels ? 'On' : 'Off' }}</span>
            </button>

            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              AriaLabel="Export chart as SVG"
              data-testid="chart-export-svg-btn"
              (click)="ExportChart('svg')">
              <i class="fa-solid fa-download" aria-hidden="true"></i>
              <span>SVG</span>
            </button>

            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              AriaLabel="Export chart as PNG"
              data-testid="chart-export-png-btn"
              (click)="ExportChart('png')">
              <span>PNG</span>
            </button>

            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              AriaLabel="Chart studio settings"
              data-testid="chart-studio-btn"
              [Toggleable]="true"
              [(Selected)]="ShowSettings"
              (click)="cdr.markForCheck()">
              <i class="fa-solid fa-sliders" aria-hidden="true"></i>
              <span>Chart Studio</span>
            </button>
          </div>
        </div>
      }

      <ng-template #chartCanvas>
        <div class="chart-stage-outer" #chartStageOuter>
          @if (ShowSeriesPillBar) {
            <div class="chart-series-bar" data-testid="chart-series-legend" role="group" aria-label="Toggle chart series">
              @for (pill of SeriesPills; track pill.Name) {
                <button
                  type="button"
                  class="chart-series-pill"
                  data-testid="chart-series-pill"
                  [class.chart-series-pill--hidden]="pill.IsHidden"
                  [attr.aria-pressed]="!pill.IsHidden"
                  (click)="ToggleSeriesVisibility(pill.Name)">
                  <span
                    class="chart-series-pill-swatch"
                    [class.chart-series-pill-swatch--line]="pill.IsSecondaryLine"
                    [style.background]="pill.Color"
                    aria-hidden="true">
                  </span>
                  <span>{{ pill.Name }}</span>
                </button>
              }
            </div>
          }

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
                    [ShowDataLabels]="EffectiveShowDataLabels"
                    [ShowLegend]="false"
                    [ValueFormatter]="ActiveValueFormatter"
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
                    [ShowDataLabels]="EffectiveShowDataLabels"
                    [ShowLegend]="false"
                    [ValueFormatter]="ActiveValueFormatter"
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
                    [ShowDataLabels]="EffectiveShowDataLabels"
                    [ValueFormatter]="ActiveValueFormatter"
                    [ShowLegend]="false"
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
                    [ShowDataLabels]="EffectiveShowDataLabels"
                    [ValueFormatter]="ActiveValueFormatter"
                    [ShowLegend]="false"
                    [Height]="'fill'"
                    (PointClick)="OnCategoryPointClick($event)">
                  </mj-area-chart>
                }
                @case ('combo') {
                  <ng-container #dynamicChartHost></ng-container>
                }
                @case ('scatter') {
                  <ng-container #dynamicChartHost></ng-container>
                }
                @default {
                  <mj-bar-chart
                    [AriaLabel]="ChartTitle"
                    [Categories]="Projection.Categories"
                    [Series]="ThemedChartSeries"
                    [Orientation]="config.orientation ?? 'vertical'"
                    [Stacked]="config.stacked ?? false"
                    [ShowDataLabels]="EffectiveShowDataLabels"
                    [ValueFormatter]="ActiveValueFormatter"
                    [ShowLegend]="false"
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
                @for (item of LegendEntries; track $index) {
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
        </div>
      </ng-template>

      <div class="chart-workspace-body">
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
              Message="Configure a category field in Chart Studio." />
          </div>
        } @else if (HydratedDrilldownTabs.length > 0 && !IsCompactCardMode) {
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
                  (RowDoubleClicked)="OnDrilldownRowDoubleClick($event)"
                  (OpenRelatedRecordRequested)="OpenRelatedRecordRequested.emit($event)">
                </mj-drilldown-tabs-pane>
              </div>
            </mj-split-pane>
          </div>
        } @else {
          <div class="chart-canvas-wrap">
            <ng-container *ngTemplateOutlet="chartCanvas"></ng-container>
          </div>
        }

        <!-- FLOATING CHART STUDIO POPOVER (ZERO VERTICAL CANVAS SQUEEZE) -->
        @if (ShowSettings && !IsCompactCardMode) {
          <aside class="chart-studio-popover" data-testid="chart-studio-popover" aria-label="Chart Configuration">
            <div class="chart-popover-header">
              <span class="chart-popover-title">Chart Configuration</span>
              <button
                type="button"
                class="chart-popover-close"
                aria-label="Close Chart Configuration"
                (click)="ToggleSettings()">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
            <div class="chart-popover-body">
              <mj-chart-view-prop-sheet
                [PopoverMode]="true"
                [Provider]="Provider"
                [entity]="entity"
                [config]="config"
                (configChange)="OnPropSheetConfigChange($event)">
              </mj-chart-view-prop-sheet>
            </div>
          </aside>
        }
      </div>
    </div>
  `,
  styles: [`
    .chart-view-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
      container-type: inline-size;
      --mj-chart-axis-color: var(--mj-text-secondary);
      --mj-chart-label-color: var(--mj-text-primary);
      --mj-chart-value-color: var(--mj-text-primary);
      --mj-chart-legend-color: var(--mj-text-primary);
      --mj-chart-grid-color: var(--mj-border-default);
    }
    .chart-view-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .chart-toolbar-left,
    .chart-toolbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chart-toolbar-icon {
      color: var(--mj-brand-primary);
    }
    .chart-summary-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .chart-meta-pill,
    .chart-truncated-badge {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }
    .chart-workspace-body {
      position: relative;
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    .chart-studio-popover {
      position: absolute;
      top: 10px;
      right: 12px;
      width: 324px;
      max-height: calc(100% - 20px);
      display: flex;
      flex-direction: column;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
      box-shadow: var(--mj-shadow-lg);
      z-index: 20;
      overflow: hidden;
    }
    .chart-popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      flex-shrink: 0;
    }
    .chart-popover-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .chart-popover-close {
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      width: 24px;
      height: 24px;
      border-radius: 4px;
      cursor: pointer;
    }
    .chart-popover-close:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .chart-popover-body {
      flex: 1 1 auto;
      overflow-y: auto;
      min-height: 0;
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
      min-height: 360px;
      overflow: hidden;
      padding: 12px 16px;
      box-sizing: border-box;
    }
    .chart-canvas-wrap--split {
      height: 100%;
      min-height: 0;
    }
    .chart-stage-outer {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
      height: 100%;
    }
    .chart-series-bar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      flex-shrink: 0;
    }
    .chart-series-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: opacity 120ms ease, background-color 120ms ease;
    }
    .chart-series-pill:hover {
      background: var(--mj-bg-surface-hover);
    }
    .chart-series-pill--hidden {
      opacity: 0.45;
      text-decoration: line-through;
    }
    .chart-series-pill-swatch {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .chart-series-pill-swatch--line {
      width: 12px;
      height: 3px;
      border-radius: 999px;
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
    .chart-plot-stage > mj-area-chart,
    .chart-plot-stage > mj-combo-chart,
    .chart-plot-stage > mj-scatter-chart {
      display: block;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .chart-plot-stage .mj-chart-data-label {
      fill: var(--mj-text-primary);
      paint-order: stroke fill;
      stroke: var(--mj-bg-surface);
      stroke-width: 3px;
      stroke-linejoin: round;
    }
    .chart-plot-stage .mj-chart-axis-label,
    .chart-plot-stage .mj-chart-axis-title {
      fill: var(--mj-text-secondary);
    }
    .chart-plot-stage .mj-chart-combo-dot {
      fill: var(--mj-bg-surface);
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
      color: var(--mj-text-secondary);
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
    .chart-empty-wrap {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }

    /* Compact Dashboard Card Mode */
    .chart-view-shell--compact .chart-canvas-wrap {
      padding: 8px 10px;
    }
    .chart-view-shell--compact .chart-legend--right {
      width: 165px;
    }
    @container (max-width: 420px) {
      .chart-view-toolbar,
      .chart-studio-popover {
        display: none;
      }
      .chart-canvas-wrap {
        padding: 8px 10px;
      }
      .chart-plot-layout--legend-right {
        flex-direction: column;
      }
      .chart-legend--right {
        width: 100%;
        flex-direction: row;
        flex-wrap: wrap;
        border-left: none;
        border-top: 1px solid var(--mj-border-subtle);
        padding: 6px 0 0;
      }
      .chart-legend--right .chart-legend-item {
        width: auto;
      }
    }
  `],
})
export class ChartViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<ChartViewConfig>, OnInit, OnDestroy {
  protected readonly cdr = inject(ChangeDetectorRef);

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

  private dynamicHost: ViewContainerRef | null = null;
  private dynamicRef: ComponentRef<MJComboChartComponent | MJScatterChartComponent> | null = null;
  private dynamicKind: 'combo' | 'scatter' | null = null;
  private dynamicSubs = new Subscription();

  @ViewChild('chartStageOuter') private chartStageOuter?: ElementRef<HTMLElement>;

  @ViewChild('dynamicChartHost', { read: ViewContainerRef })
  set DynamicChartHost(vcr: ViewContainerRef | undefined) {
    if (this.dynamicHost !== (vcr ?? null)) {
      this.destroyDynamicChart();
      this.dynamicHost = vcr ?? null;
    }
    this.syncDynamicChart();
  }

  /** ID of the persisted `MJ: User Views` record backing the active view, or `null` for Default/unsaved views. */
  @Input()
  set SavedViewID(value: string | null) {
    const normalized = value?.trim() || null;
    const changed = !UUIDsEqual(this._savedViewId, normalized);
    this._savedViewId = normalized;
    if (changed && normalized && !this.hasExplicitDrilldownConfig) {
      this.clearDrilldownInMemory(false);
      this.applyDrilldownFromConfig(this._config);
      this.cdr.markForCheck();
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
    if (this.drilldownTabs.length > 0 && !Array.isArray(this._config.drilldownTabs) && !this._config.drilldownCategory) {
      this.rehydrateDrilldownTabs();
    }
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
  /** NAVIGATION: a drill-down grid foreign-key click asks the outer app to open the related record. */
  @Output() OpenRelatedRecordRequested: NonNullable<IViewRenderer['OpenRelatedRecordRequested']> = new EventEmitter();

  /** Latest projection built by `@memberjunction/viewing-core`'s {@link ChartSeriesEngine}. */
  public Projection: ChartProjection = {
    Categories: [],
    CategoryIsOverflow: [],
    OverflowCategoryIndex: -1,
    Series: [],
    AllSeriesNames: [],
    GrandTotal: 0,
    TotalRecords: 0,
    TruncatedCategoryCount: 0,
    RestrictedByFls: false,
  };

  /** Semantic-token-colored primary series bound into `@memberjunction/ng-charts` components. */
  public ThemedChartSeries: ChartSeries[] = [];

  /** Secondary overlay line series bound into `<mj-combo-chart>`. */
  public ThemedComboLineSeries: ChartSeries[] = [];

  /** Semantic-token-colored slices bound into `<mj-donut-chart>`. */
  public ThemedDonutSlices: DonutSlice[] = [];

  /** Clickable legend entries aligned 1:1 with {@link ThemedDonutSlices}. */
  public LegendEntries: ChartLegendEntry[] = [];

  /** Clickable series visibility toggle pills rendered above cartesian/combo/scatter charts. */
  public SeriesPills: ChartSeriesPill[] = [];

  /** Scatter points formatted for `<mj-scatter-chart>`. */
  public ScatterChartPoints: ScatterChartPoint[] = [];

  /** Backward-compatible normalized scatter SVG points. */
  public ScatterSvgPoints: ChartScatterSvgPoint[] = [];

  /** True when the floating Chart Studio popover is open. */
  public ShowSettings = false;

  /** Open hydrated drill-down tabs rendered inside `<mj-drilldown-tabs-pane>`. */
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];

  /** Currently focused drill-down tab ID. */
  public ActiveDrilldownTabId: string | null = null;

  /** Current bottom pane percentage for the vertical `<mj-split-pane>`. */
  public DrilldownSplitSize: number = DEFAULT_DRILLDOWN_SPLIT_SIZE;

  get IsCompactCardMode(): boolean {
    return Boolean(this._config.compactCardMode);
  }

  get EffectiveShowDataLabels(): boolean {
    return Boolean(this._config.showDataLabels);
  }

  get EffectiveShowTrendline(): boolean {
    return this._config.showTrendline !== false;
  }

  get DrilldownTabs(): PersistedDrilldownTab[] {
    return this.drilldownTabs;
  }

  get DrilldownCategory(): string | null {
    return this.activeHydratedTab?.Tab.label ?? null;
  }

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

  ngOnDestroy(): void {
    this.destroyDynamicChart();
  }

  get EffectiveChartType(): ChartType {
    return this._config.chartType ?? 'bar';
  }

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

  get EffectiveGroupOther(): boolean {
    return this._config.groupOther !== false;
  }

  get OverflowLabel(): string {
    return typeof this._config.groupOverflowLabel === 'string' && this._config.groupOverflowLabel.trim()
      ? this._config.groupOverflowLabel.trim()
      : 'Other';
  }

  get EffectiveSortBy(): ChartCategorySort {
    if (this._config.sortBy) {
      return this._config.sortBy;
    }
    if (this.EffectiveTopN != null || this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut') {
      return 'value_desc';
    }
    return 'category';
  }

  get EffectiveLegendPosition(): ChartLegendPosition {
    if (this._config.legendPosition) {
      return this._config.legendPosition;
    }
    return this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut' ? 'right' : 'bottom';
  }

  get ShowCustomLegend(): boolean {
    return (
      (this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut') &&
      this.EffectiveLegendPosition !== 'hidden' &&
      this.LegendEntries.length > 0
    );
  }

  get ShowSeriesPillBar(): boolean {
    return (
      this.EffectiveChartType !== 'pie' &&
      this.EffectiveChartType !== 'donut' &&
      this.EffectiveLegendPosition !== 'hidden' &&
      this.SeriesPills.length > 0
    );
  }

  get EffectiveCategoryField(): string {
    if (this._config.categoryField) return this._config.categoryField;
    if (this._smartCategoryField) return this._smartCategoryField;
    const candidate = this._entity?.Fields.find((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'));
    return candidate?.Name ?? '';
  }

  get EffectiveCategoryFieldLabel(): string {
    const fieldName = this.EffectiveCategoryField;
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  get EffectiveValueFieldLabel(): string {
    const fieldName = this._config.valueField ?? '';
    if (!fieldName) return 'Count';
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  get ChartTitle(): string {
    const entityLabel = this._entity?.DisplayNameOrName ?? 'Entity';
    const cat = this.EffectiveCategoryFieldLabel || 'Category';
    return `${entityLabel} by ${cat}`;
  }

  /** Value formatter function respecting `config.valueFormat`. */
  public readonly ActiveValueFormatter: ChartValueFormatter = (value: number): string => {
    return PivotAggregatorEngine.FormatValue(value, {
      Field: this._config.valueField ?? '*',
      Op: 'sum',
      Format: this._config.valueFormat ?? 'number',
    });
  };

  /** Formatted grand total displayed inside donut center KPI. */
  get FormattedTotal(): string {
    const sum = this.ThemedDonutSlices.reduce(
      (acc, s) => acc + (s.Value != null && s.Value > 0 ? s.Value : 0),
      0
    );
    return this.ActiveValueFormatter(sum);
  }

  /** Toggles data labels visibility and persists in config. */
  public ToggleDataLabels(): void {
    this._config = { ...this._config, showDataLabels: !this.EffectiveShowDataLabels };
    this.configChanged.emit(this._config);
    this.syncDynamicChart();
    this.cdr.markForCheck();
  }

  /** Toggles a series on or off via the interactive legend pill bar and persists `hiddenSeries`. */
  public ToggleSeriesVisibility(seriesName: string): void {
    const lower = seriesName.trim().toLowerCase();
    const current = [...this.getSafeHiddenSeries()];
    const idx = current.findIndex((s) => s.trim().toLowerCase() === lower);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      current.push(seriesName);
    }
    this._config = { ...this._config, hiddenSeries: current };
    this.rebuildProjection();
    this.configChanged.emit(this._config);
  }

  /** Exports the rendered chart SVG as `.svg` or rasterized `.png`. */
  public ExportChart(format: 'svg' | 'png'): void {
    const svgEl = this.chartStageOuter?.nativeElement.querySelector('svg');
    if (!svgEl || typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const serialized = this.serializeSvgWithComputedTokens(svgEl);
    const baseName = `${(this._entity?.Name ?? 'chart').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-chart`;
    if (format === 'svg') {
      const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
      this.downloadBlob(blob, `${baseName}.svg`);
      return;
    }
    this.exportSvgAsPng(serialized, svgEl, `${baseName}.png`);
  }

  public OnPropSheetConfigChange(updated: ChartViewConfig): void {
    const bucketChanged =
      updated.categoryField !== this._config.categoryField ||
      updated.dateBucket !== this._config.dateBucket;
    if (bucketChanged) {
      this.clearDrilldownInMemory(false);
    }
    this._config = {
      ...updated,
      drilldownCategory: null,
      drilldownTabs: bucketChanged ? [] : this.drilldownTabs,
      activeDrilldownTabId: bucketChanged ? null : this.ActiveDrilldownTabId,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.rebuildProjection();
    this.rehydrateDrilldownTabs();
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
  }

  public OnCategoryPointClick(event: ChartPointEvent | ComboChartPointEvent): void {
    this.openOrFocusCategoryTab(event.Category, event.CategoryIndex);
  }

  public OnDonutSliceClick(event: ChartSliceEvent): void {
    this.openOrFocusCategoryTab(event.Label, event.SliceIndex);
  }

  public OnLegendItemClick(entry: ChartLegendEntry): void {
    this.openOrFocusCategoryTab(entry.Label, entry.CategoryIndex);
  }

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

  public OnDrilldownRowClick(event: AfterRowClickEventArgs): void {
    if (event.row) this.recordSelected.emit(event.row);
  }

  public OnDrilldownRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) this.recordOpened.emit(event.row);
  }

  public OnDrilldownTabSelected(tabId: string): void {
    if (tabId === this.ActiveDrilldownTabId || !this.drilldownTabs.some((t) => t.id === tabId)) return;
    this.ActiveDrilldownTabId = tabId;
    this.commitDrilldownConfigChange();
    this.cdr.markForCheck();
  }

  public OnDrilldownTabClosed(tabId: string): void {
    const result = CloseDrilldownTab(this.drilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.cdr.markForCheck();
  }

  public OnDrilldownSplitSizeChange(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.cdr.markForCheck();
  }

  public OnDrilldownSplitResizeEnd(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.commitDrilldownConfigChange();
    this.cdr.markForCheck();
  }

  /**
   * Builds a SQL `WHERE` predicate for a drill-down tab, emitting half-open date range clauses
   * via {@link BuildDateBucketSqlPredicate} when `config.dateBucket` is active.
   */
  public BuildGridFilterSqlForTab(tab: PersistedDrilldownTab): string {
    if (!tab || tab.filterPredicates.length === 0) {
      return '';
    }
    return tab.filterPredicates
      .map((pred) => this.buildSqlClauseForPredicate(pred))
      .filter((clause) => clause.length > 0)
      .join(' AND ');
  }

  public OnOpenDrilldownTabAsGridFilter(tab: PersistedDrilldownTab): void {
    if (!tab || tab.filterPredicates.length === 0) return;
    const sqlFilter = this.BuildGridFilterSqlForTab(tab);
    const dateRanges = this.buildDateRangesForTab(tab);
    const payload: ChartDrilldownFilterRequest = {
      Filters: tab.filterPredicates.map((p) => {
        const bucket = this.resolveDateBucketForField(p.Field);
        const dateOnly = this.isDateOnlyField(p.Field);
        if (bucket && Array.isArray(p.ExcludeValues) && p.ExcludeValues.length > 0) {
          // Top-N date-bucket exclusions are expressed as negated half-open DateRanges; only keep
          // non-range exclusions (such as '(Blank)') as scalar ExcludeValues.
          const remainingExcludes = p.ExcludeValues.filter(
            (val) => val === '(Blank)' || !BuildDateBucketRange(val, bucket, { DateOnly: dateOnly })
          );
          return {
            Field: p.Field,
            Value: null,
            IsBlank: Boolean(p.IsBlank),
            ...(remainingExcludes.length > 0 ? { ExcludeValues: remainingExcludes } : {}),
          };
        }
        return {
          Field: p.Field,
          Value: p.IsBlank || (p.ExcludeValues && p.ExcludeValues.length > 0) ? null : p.Value,
          IsBlank: Boolean(p.IsBlank),
          ...(p.ExcludeValues && p.ExcludeValues.length > 0 ? { ExcludeValues: [...p.ExcludeValues] } : {}),
        };
      }),
      Label: tab.label,
      SqlFilter: sqlFilter,
      ...(dateRanges.length > 0 ? { DateRanges: dateRanges } : {}),
    };
    this.DrilldownToGridRequested.emit(payload);
  }

  public OnOpenDrilldownAsGridFilter(): void {
    const active = this.activeHydratedTab;
    if (active) this.OnOpenDrilldownTabAsGridFilter(active.Tab);
  }

  public ClearDrilldown(persist = false): void {
    this.clearDrilldownInMemory(false);
    if (persist) this.commitDrilldownConfigChange();
    this.cdr.markForCheck();
  }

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
    if (hadTabs) this.persistDefaultDrilldownState();
    this.cdr.markForCheck();
  }

  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.cdr.markForCheck();
  }

  public DescribeRecord(record: IViewRenderer['records'][number]): string {
    const nameField = this._entity?.NameField?.Name;
    if (nameField && record[nameField] != null) return String(record[nameField]);
    if (this._entity) {
      const pk = BuildPkString(record, this._entity);
      if (pk) return pk;
    }
    return 'Record';
  }

  private syncDynamicChart(): void {
    const kind = this.EffectiveChartType;
    if ((kind !== 'combo' && kind !== 'scatter') || !this.dynamicHost) {
      this.destroyDynamicChart();
      return;
    }
    if (this.dynamicKind !== kind || !this.dynamicRef) {
      this.destroyDynamicChart();
      this.dynamicHost.clear();
      this.dynamicKind = kind;
      if (kind === 'combo') {
        const ref = this.dynamicHost.createComponent(MJComboChartComponent);
        this.dynamicRef = ref;
        this.dynamicSubs.add(ref.instance.SegmentClick.subscribe((e) => this.OnCategoryPointClick(e)));
      } else {
        const ref = this.dynamicHost.createComponent(MJScatterChartComponent);
        this.dynamicRef = ref;
        this.dynamicSubs.add(
          ref.instance.PointClick.subscribe((e: ScatterChartPointEvent) => {
            const match = this.Projection.ScatterPoints?.[e.PointIndex];
            if (match) this.OnScatterPointClick(match);
          })
        );
        this.dynamicSubs.add(
          ref.instance.PointDoubleClick.subscribe((e: ScatterChartPointEvent) => {
            const match = this.Projection.ScatterPoints?.[e.PointIndex];
            if (match) this.recordOpened.emit(match.Record);
          })
        );
      }
    }
    this.applyDynamicChartInputs();
  }

  private applyDynamicChartInputs(): void {
    if (!this.dynamicRef) return;
    if (this.dynamicKind === 'combo') {
      const ref = this.dynamicRef as ComponentRef<MJComboChartComponent>;
      ref.setInput('AriaLabel', this.ChartTitle);
      ref.setInput('Categories', this.Projection.Categories);
      ref.setInput('BarSeries', this.ThemedChartSeries);
      ref.setInput('LineSeries', this.ThemedComboLineSeries);
      ref.setInput('Stacked', this._config.stacked ?? true);
      ref.setInput('ShowDataLabels', this.EffectiveShowDataLabels);
      ref.setInput('ShowLegend', false);
      ref.setInput('ValueFormatter', this.ActiveValueFormatter);
      ref.setInput('SecondaryValueFormatter', this.ActiveValueFormatter);
      ref.setInput('Height', 'fill');
    } else if (this.dynamicKind === 'scatter') {
      const ref = this.dynamicRef as ComponentRef<MJScatterChartComponent>;
      ref.setInput('AriaLabel', this.ChartTitle);
      ref.setInput('Points', this.ScatterChartPoints);
      ref.setInput('Trendline', this.Projection.Trendline ?? null);
      ref.setInput('ShowTrendline', this.EffectiveShowTrendline);
      ref.setInput('ShowDataLabels', this.EffectiveShowDataLabels);
      ref.setInput('ShowLegend', false);
      ref.setInput('XAxisLabel', this.EffectiveCategoryFieldLabel);
      ref.setInput('YAxisLabel', this.EffectiveValueFieldLabel);
      ref.setInput('XValueFormatter', this.ActiveValueFormatter);
      ref.setInput('YValueFormatter', this.ActiveValueFormatter);
      ref.setInput('Height', 'fill');
    }
    this.dynamicRef.changeDetectorRef.markForCheck();
  }

  private destroyDynamicChart(): void {
    this.dynamicSubs.unsubscribe();
    this.dynamicSubs = new Subscription();
    this.dynamicRef?.destroy();
    this.dynamicRef = null;
    this.dynamicKind = null;
  }

  private serializeSvgWithComputedTokens(svgEl: SVGSVGElement): string {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    if (!clone.getAttribute('xmlns')) {
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    return new XMLSerializer().serializeToString(clone);
  }

  private exportSvgAsPng(svgMarkup: string, svgEl: SVGSVGElement, fileName: string): void {
    const width = Number(svgEl.getAttribute('width')) || svgEl.clientWidth || 640;
    const height = Number(svgEl.getAttribute('height')) || svgEl.clientHeight || 360;
    const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * 2;
      canvas.height = height * 2;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) this.downloadBlob(pngBlob, fileName);
        }, 'image/png');
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  private downloadBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  private get activeHydratedTab(): HydratedDrilldownTab | null {
    if (this.HydratedDrilldownTabs.length === 0) return null;
    if (this.ActiveDrilldownTabId) {
      const match = this.HydratedDrilldownTabs.find((entry) => entry.Tab.id === this.ActiveDrilldownTabId);
      if (match) return match;
    }
    return this.HydratedDrilldownTabs[0];
  }

  private getSafeHiddenSeries(): string[] {
    return Array.isArray(this._config.hiddenSeries)
      ? this._config.hiddenSeries.filter((h): h is string => typeof h === 'string')
      : [];
  }

  private getSafeSecondarySeriesLabel(): string | undefined {
    return typeof this._config.secondarySeriesLabel === 'string' && this._config.secondarySeriesLabel.trim().length > 0
      ? this._config.secondarySeriesLabel.trim()
      : undefined;
  }

  private isOverflowCategoryIndex(categoryIndex: number | undefined, categoryLabel: string): boolean {
    const proj = this.Projection as ChartProjectionWithOverflow | null;
    if (!proj) {
      return false;
    }
    if (categoryIndex !== undefined && categoryIndex >= 0) {
      if (Array.isArray(proj.CategoryIsOverflow) && categoryIndex < proj.CategoryIsOverflow.length) {
        return proj.CategoryIsOverflow[categoryIndex] === true;
      }
      if (typeof proj.OverflowCategoryIndex === 'number') {
        return proj.OverflowCategoryIndex >= 0 && categoryIndex === proj.OverflowCategoryIndex;
      }
      return (
        this.hasOtherRollupSlice &&
        proj.TruncatedCategoryCount > 0 &&
        categoryIndex === proj.Categories.length - 1
      );
    }
    return (
      this.hasOtherRollupSlice &&
      categoryLabel === this.OverflowLabel &&
      !this.keptTopNCategories.includes(categoryLabel)
    );
  }

  private resolveCategoryColor(categoryLabel: string, isOverflow = false): string {
    if (isOverflow) {
      return CHART_OTHER_SLICE_COLOR;
    }
    return (
      this.sliceColorByCategory.get(categoryLabel.trim().toLowerCase()) ??
      CHART_VIZ_TOKENS[0]
    );
  }

  private openOrFocusCategoryTab(categoryLabel: string, categoryIndex?: number): void {
    const fieldName = this.EffectiveCategoryField;
    if (!fieldName) return;
    const resolvedCategory =
      categoryLabel ||
      (categoryIndex !== undefined ? this.Projection.Categories[categoryIndex] ?? '' : '');
    if (!resolvedCategory) return;

    const fieldLabel = this.EffectiveCategoryFieldLabel;
    const isOtherRollup =
      this.isOverflowCategoryIndex(categoryIndex, resolvedCategory) &&
      this.keptTopNCategories.length > 0;

    let predicates: DrilldownTabPredicate[];
    if (isOtherRollup) {
      predicates = [{ Field: fieldName, FieldLabel: fieldLabel, Value: null, IsBlank: false, ExcludeValues: [...this.keptTopNCategories] }];
    } else {
      const isBlank = resolvedCategory === '(Blank)';
      predicates = [{ Field: fieldName, FieldLabel: fieldLabel, Value: isBlank ? null : resolvedCategory, IsBlank: isBlank }];
    }

    this.openOrFocusTab({
      id: BuildDrilldownTabId(predicates),
      label: `${fieldLabel}: ${resolvedCategory}`,
      filterPredicates: predicates,
      accentColor: this.resolveCategoryColor(resolvedCategory, isOtherRollup),
    });
  }

  private openOrFocusTab(candidate: PersistedDrilldownTab): void {
    const result = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.cdr.markForCheck();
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
    if (cfg.drilldownCategory && this.EffectiveCategoryField) {
      this.hasExplicitDrilldownConfig = true;
      const isBlank = cfg.drilldownCategory === '(Blank)';
      const predicates: DrilldownTabPredicate[] = [{
        Field: this.EffectiveCategoryField,
        FieldLabel: this.EffectiveCategoryFieldLabel,
        Value: isBlank ? null : cfg.drilldownCategory,
        IsBlank: isBlank,
      }];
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
    this.drilldownTabs = this.drilldownTabs.map((tab) => {
      const liveColor = this.resolveAccentColorForTab(tab);
      return liveColor && liveColor !== tab.accentColor ? { ...tab, accentColor: liveColor } : tab;
    });
    this.HydratedDrilldownTabs = this.drilldownTabs.map((tab) => ({
      Tab: tab,
      Records: this.filterRecordsForDrilldownTab(tab.filterPredicates),
    }));
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, this.ActiveDrilldownTabId);
  }

  private filterRecordsForDrilldownTab(predicates: readonly DrilldownTabPredicate[]): IViewRenderer['records'] {
    if (predicates.length === 0) {
      return [];
    }
    return this._records.filter((rec) =>
      predicates.every((pred) => this.recordMatchesPredicate(rec, pred))
    );
  }

  private recordMatchesPredicate(rec: Record<string, unknown>, pred: DrilldownTabPredicate): boolean {
    const raw = rec[pred.Field] as ViewingFieldValue;
    const activeBucket = this.resolveDateBucketForField(pred.Field);
    const formatted = activeBucket
      ? FormatDateBucket(raw, activeBucket, this.isDateOnlyField(pred.Field))
      : this.formatNonBucketedValue(raw);

    if (Array.isArray(pred.ExcludeValues) && pred.ExcludeValues.length > 0) {
      return !pred.ExcludeValues.some((excluded) => excluded.trim() === formatted);
    }
    if (pred.IsBlank || pred.Value == null) {
      return formatted === '(Blank)';
    }
    return formatted === String(pred.Value).trim();
  }

  private resolveDateBucketForField(fieldName: string): ChartDateBucket | undefined {
    const bucket = this._config.dateBucket;
    if (!bucket) return undefined;
    return fieldName.trim().toLowerCase() === this.EffectiveCategoryField.trim().toLowerCase()
      ? bucket
      : undefined;
  }

  private isDateOnlyField(fieldName: string): boolean {
    const field = this._entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase());
    return Boolean(field && IsDateOnlySQLType(field.Type));
  }

  private formatNonBucketedValue(raw: ViewingFieldValue): string {
    if (raw === null || raw === undefined) return '(Blank)';
    if (raw instanceof Date) return raw.toISOString().split('T')[0];
    const str = String(raw).trim();
    return str.length > 0 ? str : '(Blank)';
  }

  private buildSqlClauseForPredicate(pred: DrilldownTabPredicate): string {
    const safeField = pred.Field.trim().replace(/\]/g, ']]');
    const bucket = this.resolveDateBucketForField(pred.Field);
    const dateOnly = this.isDateOnlyField(pred.Field);

    if (Array.isArray(pred.ExcludeValues) && pred.ExcludeValues.length > 0) {
      if (bucket) {
        const excludedClauses = pred.ExcludeValues.map((val) =>
          BuildDateBucketSqlPredicate(pred.Field, val, bucket, { DateOnly: dateOnly })
        );
        return `NOT (${excludedClauses.join(' OR ')})`;
      }
      const nonBucketed = pred.ExcludeValues.map((val) =>
        val === '(Blank)' ? `[${safeField}] IS NOT NULL` : `[${safeField}] <> '${val.replace(/'/g, "''")}'`
      );
      return nonBucketed.length > 1 ? `(${nonBucketed.join(' AND ')})` : (nonBucketed[0] ?? '');
    }

    if (pred.IsBlank || pred.Value == null) {
      return bucket
        ? BuildDateBucketSqlPredicate(pred.Field, '(Blank)', bucket, { DateOnly: dateOnly })
        : `[${safeField}] IS NULL`;
    }
    if (bucket) {
      return BuildDateBucketSqlPredicate(pred.Field, pred.Value, bucket, { DateOnly: dateOnly });
    }
    return `[${safeField}] = '${String(pred.Value).replace(/'/g, "''")}'`;
  }

  private buildDateRangesForTab(tab: PersistedDrilldownTab): ChartDrilldownDateRange[] {
    const ranges: ChartDrilldownDateRange[] = [];
    for (const pred of tab.filterPredicates) {
      const bucket = this.resolveDateBucketForField(pred.Field);
      if (!bucket) continue;
      const dateOnly = this.isDateOnlyField(pred.Field);
      if (Array.isArray(pred.ExcludeValues) && pred.ExcludeValues.length > 0) {
        for (const excluded of pred.ExcludeValues) {
          if (excluded === '(Blank)') continue;
          const range = BuildDateBucketRange(excluded, bucket, { DateOnly: dateOnly });
          if (range) {
            ranges.push({ Field: pred.Field, Bucket: bucket, ...range, Negate: true });
          }
        }
        continue;
      }
      if (pred.IsBlank || pred.Value == null) {
        continue;
      }
      const range = BuildDateBucketRange(pred.Value, bucket, { DateOnly: dateOnly });
      if (range) {
        ranges.push({ Field: pred.Field, Bucket: bucket, ...range });
      }
    }
    return ranges;
  }

  private resolveAccentColorForTab(tab: PersistedDrilldownTab): string | undefined {
    const primary = tab.filterPredicates[0];
    if (!primary) return tab.accentColor;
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
    if (this.SavedViewID || !this._entity?.ID) return;
    try {
      const key = `${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      const payload: PersistedDrilldownState = {
        drilldownTabs: this.drilldownTabs,
        activeDrilldownTabId: this.ActiveDrilldownTabId,
        drilldownSplitSize: this.DrilldownSplitSize,
      };
      const serialized = JSON.stringify(payload);
      if (typeof UserInfoEngine.Instance.SetSetting === 'function') {
        void UserInfoEngine.Instance.SetSetting(key, serialized);
      } else {
        UserInfoEngine.Instance.SetSettingDebounced(key, serialized);
      }
    } catch {
      // Safe fallback in unit tests
    }
  }

  private restorePersistedDrilldown(): void {
    if (this.hasExplicitDrilldownConfig || Array.isArray(this._config.drilldownTabs) || this._config.drilldownCategory) {
      this.applyDrilldownFromConfig(this._config);
      return;
    }
    if (this.SavedViewID || !this._entity?.ID) return;
    try {
      const raw = UserInfoEngine.Instance.GetSetting(`${CHART_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (!raw || raw.trim().length === 0) return;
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
        const predicates: DrilldownTabPredicate[] = [{
          Field: this.EffectiveCategoryField,
          FieldLabel: this.EffectiveCategoryFieldLabel,
          Value: isBlank ? null : trimmed,
          IsBlank: isBlank,
        }];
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
      this.resetEmptyProjection();
      return;
    }

    const baseConfig = {
      ChartType: this.EffectiveChartType,
      CategoryField: categoryField,
      ValueField: this._config.valueField,
      SecondaryValueField: this._config.secondaryValueField ?? (this.EffectiveChartType === 'combo' ? this._config.valueField : undefined),
      SecondaryOp: this._config.secondaryOp ?? 'avg',
      SecondarySeriesLabel: this.getSafeSecondarySeriesLabel(),
      SeriesField: this._config.seriesField,
      Op: this._config.op ?? 'count',
      DateBucket: this._config.dateBucket,
      SortBy: this.EffectiveSortBy,
      HiddenSeries: this.getSafeHiddenSeries(),
      ComputeTrendline: this.EffectiveChartType === 'scatter' && this.EffectiveShowTrendline,
    };

    // Group the tail while the engine still has the original bucket statistics.
    // The renderer only needs the kept labels for drill-down, not a second full projection.
    const topN = this.EffectiveChartType === 'scatter' ? null : this.EffectiveTopN;
    const config = topN != null && this.EffectiveGroupOther
      ? { ...baseConfig, MaxCategories: topN, GroupOverflowLabel: this.OverflowLabel }
      : baseConfig;
    const projection = ChartSeriesEngine.Build(this._records, config, this._entity, this.currentUser);
    this.Projection = this.applyTopNRollup(projection, topN);
    this.buildVisualSeriesModels();
    this.syncDynamicChart();
    this.cdr.markForCheck();
  }

  private resetEmptyProjection(): void {
    this.Projection = {
      Categories: [],
      CategoryIsOverflow: [],
      OverflowCategoryIndex: -1,
      Series: [],
      AllSeriesNames: [],
      GrandTotal: 0,
      TotalRecords: 0,
      TruncatedCategoryCount: 0,
      RestrictedByFls: false,
    };
    this.ThemedChartSeries = [];
    this.ThemedComboLineSeries = [];
    this.ThemedDonutSlices = [];
    this.LegendEntries = [];
    this.SeriesPills = [];
    this.ScatterChartPoints = [];
    this.ScatterSvgPoints = [];
    this.keptTopNCategories = [];
    this.hasOtherRollupSlice = false;
    this.sliceColorByCategory.clear();
    this.syncDynamicChart();
    this.cdr.markForCheck();
  }

  private applyTopNRollup(projection: ChartProjection, topN: number | null): ChartProjection {
    if (projection.RestrictedByFls || topN == null || projection.Categories.length <= topN) {
      this.keptTopNCategories = [];
      this.hasOtherRollupSlice = false;
      return projection;
    }

    const keptCats = projection.Categories.slice(0, topN);
    this.keptTopNCategories = keptCats;
    this.hasOtherRollupSlice = projection.OverflowCategoryIndex >= 0;
    if (this.hasOtherRollupSlice) return projection;

    // With grouping disabled, hide the tail and retain the original grand total.
    return {
      ...projection,
      Categories: keptCats,
      CategoryIsOverflow: keptCats.map(() => false),
      OverflowCategoryIndex: -1,
      Series: projection.Series.map((s) => ({ ...s, Data: s.Data.slice(0, topN) })),
      TruncatedCategoryCount: projection.Categories.length - topN,
    };
  }

  private buildVisualSeriesModels(): void {
    const allNames = this.Projection.AllSeriesNames ?? this.Projection.Series.map((s) => s.Name);
    const colorByName = new Map<string, string>();
    allNames.forEach((name, idx) => {
      colorByName.set(name.toLowerCase(), CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length]);
    });

    const primarySeriesList = this.Projection.Series.filter((s) => s.AxisIndex !== 1);
    const secondarySeriesList = this.Projection.Series.filter((s) => s.AxisIndex === 1);

    this.ThemedChartSeries = primarySeriesList.map((s, idx) => ({
      Name: s.Name,
      Values: s.Data,
      Color: colorByName.get(s.Name.toLowerCase()) ?? CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
    }));

    this.ThemedComboLineSeries = secondarySeriesList.map((s) => ({
      Name: s.Name,
      Values: s.Data,
      Color: 'var(--mj-text-primary)',
    }));

    const hiddenLower = new Set(this.getSafeHiddenSeries().map((h) => h.trim().toLowerCase()));
    const secondaryNamesLower = new Set(secondarySeriesList.map((s) => s.Name.toLowerCase()));
    const comboSecLabel = this.getSafeSecondarySeriesLabel()?.toLowerCase();
    this.SeriesPills = allNames.map((name, idx) => {
      const lower = name.toLowerCase();
      const isSecondary =
        this.EffectiveChartType === 'combo' &&
        (secondaryNamesLower.has(lower) ||
          (comboSecLabel != null && lower === comboSecLabel) ||
          idx === allNames.length - 1 && allNames.length > 1);
      return {
        Name: name,
        Color: isSecondary ? 'var(--mj-text-primary)' : (colorByName.get(lower) ?? CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length]),
        IsHidden: hiddenLower.has(lower),
        IsSecondaryLine: isSecondary,
      };
    });

    this.buildDonutAndLegendModels();
    this.buildScatterModels(colorByName);
  }

  private buildDonutAndLegendModels(): void {
    this.sliceColorByCategory.clear();
    const primarySeries = this.Projection.Series[0];
    this.ThemedDonutSlices = this.Projection.Categories.map((label, idx) => {
      const isOther = this.isOverflowCategoryIndex(idx, label);
      const color = isOther ? CHART_OTHER_SLICE_COLOR : CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length];
      if (!isOther) {
        this.sliceColorByCategory.set(label.trim().toLowerCase(), color);
      }
      return { Label: label, Value: Number(primarySeries?.Data[idx] ?? 0), Color: color };
    });

    const total = this.ThemedDonutSlices.reduce((acc, s) => acc + (s.Value != null && s.Value > 0 ? s.Value : 0), 0);
    this.LegendEntries = this.ThemedDonutSlices.map((slice, idx) => {
      const val = slice.Value != null && Number.isFinite(slice.Value) ? slice.Value : 0;
      const pct = total > 0 ? Math.round((val / total) * 100) : 0;
      const isOther = this.isOverflowCategoryIndex(idx, slice.Label);
      return {
        Label: slice.Label,
        Color: slice.Color ?? CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
        Value: val,
        FormattedValue: this.ActiveValueFormatter(val),
        PercentLabel: `${pct}%`,
        IsOther: isOther,
        CategoryIndex: idx,
      };
    });
  }

  private buildScatterModels(colorByName: ReadonlyMap<string, string>): void {
    const points = this.Projection.ScatterPoints ?? [];
    this.ScatterChartPoints = points.map((p, idx) => ({
      X: p.X,
      Y: p.Y,
      Series: p.Series,
      Label: this.DescribeRecord(p.Record),
      Color: colorByName.get(p.Series.toLowerCase()) ?? CHART_VIZ_TOKENS[idx % CHART_VIZ_TOKENS.length],
      Data: p.Record as Record<string, unknown>,
    }));
    this.ScatterSvgPoints = this.buildScatterPoints(points);
  }

  private buildScatterPoints(points: ChartScatterPoint[]): ChartScatterSvgPoint[] {
    if (points.length === 0) return [];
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
    if (!this._entity) return;
    if (this._requestedLoadAllForEntityId === this._entity.ID) return;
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
