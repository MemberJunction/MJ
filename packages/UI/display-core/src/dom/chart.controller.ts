/**
 * Pure L1 Vanilla DOM Chart Controller (`MJChartController`).
 * Wraps L0 `ChartSeriesEngine` with real D3 (`scaleBand`, `scaleLinear`, `scalePoint`,
 * `axisBottom`, `axisLeft`, `axisRight`, `line`, `area`, `pie`, `arc`, `curveMonotoneX`, `select`)
 * rendering all **9 chart variants**:
 * `bar`, `stacked-bar`, `horizontal-bar`, `line`, `area`, `pie`, `donut`, `combo`, `scatter`
 * (with OLS regression trendline & R² badge).
 *
 * Includes responsive ResizeObserver sizing, crisp axes & dashed gridlines, smart tick
 * formatting and non-overlapping rotated/ellipsized category labels, interactive floating
 * tooltips, clickable legend series toggles (`BeforeSeriesToggle` / `AfterSeriesToggle`),
 * keyboard point selection, and a mandatory screen-reader `<table>` fallback.
 */

import * as d3 from 'd3';
import { ChartSeriesEngine, type ChartDataSeries, type ChartProjection, type OrderedChartSeries } from '../engines/chart-series.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ChartViewConfigSpec } from '../types/display-config.js';
import {
  SchemaFieldsToExportColumns,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';

/** Extended chart controller config supporting responsive `auto` or explicit pixel `height`. */
export interface ChartControllerConfig extends ChartViewConfigSpec {
  height?: number | 'auto'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}
import {
  CreateHtmlElement,
  CreateSvgElement,
  FocusElementWithClearance,
  NextA11yId,
  MoveRovingFocus,
  SetRovingTabIndex,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterChartPointSelectEventArgs,
  AfterSeriesToggleEventArgs,
  BeforeChartPointSelectEventArgs,
  BeforeSeriesToggleEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** All 9 supported chart variants. */
export type ChartVariant =
  | 'bar'
  | 'stacked-bar'
  | 'horizontal-bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'donut'
  | 'combo'
  | 'scatter';

/** Persisted chart controller state. */
export interface ChartControllerState extends BaseDisplayControllerState<ChartControllerConfig> {
  chartVariant: ChartVariant; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Chart controller event map. */
export interface ChartEventMap extends BaseDisplayEventMap<ChartControllerState> {
  BeforeSeriesToggle: BeforeSeriesToggleEventArgs;
  AfterSeriesToggle: AfterSeriesToggleEventArgs;
  BeforeChartPointSelect: BeforeChartPointSelectEventArgs;
  AfterChartPointSelect: AfterChartPointSelectEventArgs;
}

/** Constructor options for {@link MJChartController}. */
export interface MJChartControllerOptions extends BaseDisplayControllerOptions<ChartControllerConfig> {
  ChartVariant?: ChartVariant;
  HideSummaryVisually?: boolean;
  ValueFormatter?: (value: number) => string;
  SecondaryValueFormatter?: (value: number) => string;
  /** CSS custom properties keyed by raw series name, or by category for pie and donut slices. */
  SeriesColors?: ReadonlyMap<string, string>;
  /** One row per observation. Raw entity/query records omit these bindings and aggregate normally. */
  OrderedSeries?: readonly OrderedChartSeries[];
  /** Per-measure overrides for mixed-unit labels, tooltips and accessible values. */
  SeriesFormatters?: ReadonlyMap<string, (value: number) => string>;
}

interface ChartMargins {
  Top: number;
  Right: number;
  Bottom: number;
  Left: number;
}

interface TooltipRow {
  Label: string;
  ValueText: string;
  Color: string;
  Active?: boolean;
}

const DEFAULT_WIDTH = 640; // Fallback SVG width when container has not yet laid out
const DEFAULT_HEIGHT = 340; // Fallback SVG height when container has not yet laid out
const LABEL_PITCH = 15; // 11px value text with 2px clearance on each side.
const LABEL_CLEARANCE = 4; // Separate the 3px text halos and leave a pixel of visible space.
const MIN_CHART_WIDTH = 260; // Minimum responsive SVG width to prevent collapsed axes
const MIN_CHART_HEIGHT = 200; // Minimum responsive SVG height to keep plot area legible
const RESIZE_EPSILON_PX = 1; // Threshold preventing resize loops from sub-pixel jitter
const CHART_VERTICAL_PADDING_PX = 24; // Matches .mj-chart top + bottom padding (12px * 2)
const CHART_BOTTOM_LEGEND_RESERVE_PX = 44; // Space reserved for bottom legend row + top margin
const PAD_TOP = 24; // Top headroom above highest tick or data label
const PAD_RIGHT = 24; // Default right gutter for cartesian charts
const PAD_LEFT_CARTESIAN = 56; // Left Y-axis tick label gutter
const PAD_LEFT_HORIZONTAL = 112; // Wider left gutter for horizontal bar category labels
const PAD_BOTTOM_FLAT = 36; // Bottom X-axis gutter when labels fit horizontally
const PAD_BOTTOM_ROTATED = 88; // Expanded bottom gutter when category labels rotate -35deg
const BAND_PADDING_INNER = 0.24; // Bar group spacing ratio
const BAND_PADDING_OUTER = 0.14; // Outer edge spacing ratio
const SUB_BAR_PADDING = 0.08; // Gap between grouped bars inside a category band
const BAR_CORNER_RADIUS = 2.5; // Subtle rounded top corners on vertical bars
const POINT_RADIUS = 4.5; // Data point circle radius on line/area/combo charts
const SCATTER_RADIUS = 5.5; // Data point circle radius on scatter plots
const PIE_PADDING_PX = 24; // Outer margin around pie/donut radius
const DONUT_INNER_RATIO = 0.58; // Inner cutout ratio relative to outer radius
const MIN_SLICE_LABEL_PCT = 7; // Minimum slice percentage before printing an inline percent label
const MAX_LABEL_CHARS = 16; // Maximum category label characters before ellipsis truncation
const AVG_CHAR_WIDTH_PX = 6.8; // Estimated glyph advance width at 11px axis font size
const ROTATE_DEG = -35; // Slant angle for dense/long category tick labels
const Y_TICK_COUNT = 5; // Target number of horizontal gridlines and Y-axis ticks
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_BUCKET = /^\d{4}-(0[1-9]|1[0-2])$/;
const PAD_BOTTOM_MONTHS = 48; // Two 11px baselines with tick marks and clearance below the year.
const PEAK_HEIGHT = 18; // 11px bold value with vertical padding.
const PEAK_GAP = 7; // Clear the marker outline below a callout.
const CHART_SURFACE = 'var(--mj-display-bg, var(--mj-bg-surface))';
type ChartGroup = d3.Selection<SVGGElement, unknown, null, undefined>;
type ChartReference = NonNullable<ChartViewConfigSpec['referenceLine']>;
interface PeakLabel {
  X: number;
  Y: number;
  Text: string;
  Color: string;
  Series: string;
}

const TOOLTIP_OFFSET_PX = 14; // Cursor offset keeping tooltip clear of hovered mark

const DEFAULT_SERIES_TOKENS: readonly string[] = [
  'var(--mj-chart-series-1, var(--mj-brand-primary))',
  'var(--mj-chart-series-2, var(--mj-status-warning))',
  'var(--mj-chart-series-3, var(--mj-status-success))',
  'var(--mj-chart-series-4, var(--mj-agent-accent-violet, var(--mj-viz-5)))',
  'var(--mj-chart-series-5, var(--mj-status-info))',
  'var(--mj-chart-series-6, var(--mj-status-error))',
  'var(--mj-chart-series-7, var(--mj-agent-accent-tertiary, var(--mj-viz-6)))',
];

const DEFAULT_CHART_CONFIG: ChartControllerConfig = {
  chartType: 'bar',
  categoryField: 'Category',
  op: 'count',
  legendPosition: 'bottom',
  showTrendline: true,
};

/** Pure L1 vanilla DOM Chart controller powered by D3 supporting all 9 chart variants. */
export class MJChartController extends BaseDisplayController<
  ChartControllerConfig,
  ChartControllerState,
  ChartEventMap
> {
  public readonly Modality = 'Chart';
  private chartVariant: ChartVariant;
  private hiddenSeries: Set<string>;
  private lastProjection: ChartProjection | null = null;
  private measuredWidth: number = DEFAULT_WIDTH;
  private measuredHeight: number = DEFAULT_HEIGHT;
  private resizeObserver: ResizeObserver | null = null;
  private tooltipElement: HTMLElement | null = null;
  private tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly patternPrefix = NextA11yId('chart-pat');
  private currentFocusMarks: Array<HTMLElement | SVGElement> = [];
  private plotHostElement: HTMLElement | null = null;

  private hideSummaryVisually?: boolean;
  private valueFormatter?: MJChartControllerOptions['ValueFormatter'];
  private secondaryValueFormatter?: MJChartControllerOptions['SecondaryValueFormatter'];
  private orderedSeries?: MJChartControllerOptions['OrderedSeries'];
  private seriesFormatters?: MJChartControllerOptions['SeriesFormatters'];
  private seriesColors?: ReadonlyMap<string, string>;
  private primary = ChartSeriesEngine.BuildChartValueFormatter();
  private secondary = this.primary;
  private reference?: ChartReference;
  private textMetrics?: CanvasRenderingContext2D;

  constructor(options: MJChartControllerOptions = {}) {
    super(DEFAULT_CHART_CONFIG, options);
    this.applyOptions(options);
    this.chartVariant = options.ChartVariant ?? this.deriveVariantFromConfig(this.config);
    this.hiddenSeries = new Set(this.config.hiddenSeries ?? []);
    this.MountIfProvided(options.Container);
  }

  public override Update(patch: Partial<MJChartControllerOptions>): void {
    this.applyOptions(patch);
    if (patch.ChartVariant) {
      this.chartVariant = patch.ChartVariant;
      patch = { ...patch, Config: this.applyVariantToConfig(patch.ChartVariant, patch.Config ?? this.config) };
    }
    super.Update(patch);
  }

  private applyOptions(options: Partial<MJChartControllerOptions>): void {
    if ('HideSummaryVisually' in options) this.hideSummaryVisually = options.HideSummaryVisually;
    if ('ValueFormatter' in options) this.valueFormatter = options.ValueFormatter;
    if ('SecondaryValueFormatter' in options) this.secondaryValueFormatter = options.SecondaryValueFormatter;
    if ('OrderedSeries' in options) this.orderedSeries = options.OrderedSeries;
    if ('SeriesFormatters' in options) this.seriesFormatters = options.SeriesFormatters;
    if ('SeriesColors' in options) this.seriesColors = options.SeriesColors;
  }

  public get ChartVariant(): ChartVariant {
    return this.chartVariant;
  }

  public set ChartVariant(value: ChartVariant) {
    this.chartVariant = value;
    this.config = this.applyVariantToConfig(value, this.config);
    if (this.IsMounted) this.Refresh();
  }

  public get Projection(): ChartProjection | null {
    return this.lastProjection;
  }

  public override get SupportsImageExport(): boolean {
    return true;
  }

  public override GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  public override GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    const visibleFields = this.GetVisibleFields();
    const seriesField = this.config.seriesField;
    const filtered = this.FilterRecords(records).filter((rec) => {
      if (this.hiddenSeries.size === 0 || !seriesField) return true;
      const raw = rec[seriesField];
      const seriesKey = raw === null || raw === undefined ? '' : String(raw);
      return !this.hiddenSeries.has(seriesKey);
    });
    return {
      Columns: SchemaFieldsToExportColumns(visibleFields),
      Rows: filtered.map((r) => this.StripDeniedFields(r)),
    };
  }

  /** Toggles series visibility via the legend; cancelable via `BeforeSeriesToggle`. */
  public ToggleSeries(seriesName: string): boolean {
    if (this.destroyed) return false;
    const nextHidden = !this.hiddenSeries.has(seriesName);
    const before = new BeforeSeriesToggleEventArgs(this, seriesName, nextHidden);
    if (!this.EmitBefore('BeforeSeriesToggle', before)) return false;

    if (nextHidden) this.hiddenSeries.add(seriesName);
    else this.hiddenSeries.delete(seriesName);
    this.config = { ...this.config, hiddenSeries: Array.from(this.hiddenSeries) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter(
      'AfterSeriesToggle',
      new AfterSeriesToggleEventArgs(this, seriesName, nextHidden, Array.from(this.hiddenSeries)),
    );
    this.Announce(`Series ${seriesName} ${nextHidden ? 'hidden' : 'shown'}.`);
    return true;
  }

  /** Selects a plotted data point/bar; cancelable via `BeforeChartPointSelect`. */
  public SelectPoint(category: string, seriesName: string, value: number | null, categoryIndex?: number): boolean {
    if (this.destroyed) return false;
    const before = new BeforeChartPointSelectEventArgs(this, category, seriesName, value, categoryIndex);
    if (!this.EmitBefore('BeforeChartPointSelect', before)) return false;
    this.EmitAfter('AfterChartPointSelect', new AfterChartPointSelectEventArgs(this, category, seriesName, value, categoryIndex));
    const format = this.seriesFormatter(seriesName);
    this.Announce(`Selected ${this.displayName(seriesName)} at ${category}: ${value === null ? 'no value' : format(value)}.`);
    return true;
  }

  public override GetState(): ChartControllerState {
    return {
      ...super.GetState(),
      chartVariant: this.chartVariant,
    };
  }

  protected override OnConfigChange(): void {
    this.chartVariant = this.deriveVariantFromConfig(this.config);
    this.hiddenSeries = new Set(this.config.hiddenSeries ?? []);
  }

  protected override OnStateApply(state: Partial<ChartControllerState>): void {
    if (state.chartVariant) {
      this.chartVariant = state.chartVariant;
    }
    if (state.config?.hiddenSeries) {
      this.hiddenSeries = new Set(state.config.hiddenSeries);
    }
  }

  protected override CleanupBeforeRender(): void {
    this.cancelTooltipHide();
    this.tooltipElement = null;
    this.plotHostElement = null;
    this.currentFocusMarks = [];
  }

  protected override OnDestroyInstance(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.tooltipElement = null;
    this.plotHostElement = null;
  }

  protected override GetRootRole(): 'figure' {
    return 'figure';
  }

  protected override OnEventSubscriptionChanged(eventName: keyof ChartEventMap): void {
    if (
      eventName === 'BeforeChartPointSelect' ||
      eventName === 'AfterChartPointSelect' ||
      eventName === 'BeforeItemActivate' ||
      eventName === 'AfterItemActivate'
    ) {
      this.syncMarkFocusability();
    }
  }

  private hasPointClickAction(): boolean {
    return (
      this.HasEventListeners('BeforeChartPointSelect') ||
      this.HasEventListeners('AfterChartPointSelect') ||
      this.HasEventListeners('BeforeItemActivate') ||
      this.HasEventListeners('AfterItemActivate')
    );
  }

  private syncMarkFocusability(): void {
    const interactive = this.hasPointClickAction();
    const svgEl = this.contentElement?.querySelector('svg.mj-chart-svg');
    if (svgEl) {
      svgEl.setAttribute('role', interactive ? 'group' : 'img');
    }
    if (interactive) {
      for (const mark of this.currentFocusMarks) {
        mark.removeAttribute('aria-hidden');
        mark.setAttribute('role', 'button');
      }
      SetRovingTabIndex(this.currentFocusMarks, 0);
    } else {
      for (const mark of this.currentFocusMarks) {
        mark.removeAttribute('tabindex');
        mark.setAttribute('aria-hidden', 'true');
      }
    }
  }

  private buildChartSummary(projection: ChartProjection): string {
    const seriesList = projection.Series.map((s) => this.displayName(s.Name)).join(', ');
    return `${this.ariaLabel} (${this.chartVariant} chart): ${projection.TotalRecords} record(s) across ${projection.Categories.length} categories${seriesList ? `; series: ${seriesList}` : ''}.`;
  }

  private appendPatternDefs(svgEl: SVGSVGElement, doc: Document): void {
    const defs = CreateSvgElement(doc, 'defs');
    const patterns: ReadonlyArray<{ Id: string; Draw: (pat: SVGPatternElement) => void }> = [
      {
        Id: `${this.patternPrefix}-0`,
        Draw: (p) => {
          p.appendChild(CreateSvgElement(doc, 'path', { d: 'M0,8 L8,0', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-opacity': '0.35' }));
        },
      },
      {
        Id: `${this.patternPrefix}-1`,
        Draw: (p) => {
          p.appendChild(CreateSvgElement(doc, 'circle', { cx: '4', cy: '4', r: '1.6', fill: 'currentColor', 'fill-opacity': '0.35' }));
        },
      },
      {
        Id: `${this.patternPrefix}-2`,
        Draw: (p) => {
          p.appendChild(CreateSvgElement(doc, 'path', { d: 'M0,4 L8,4 M4,0 L4,8', stroke: 'currentColor', 'stroke-width': '1', 'stroke-opacity': '0.35' }));
        },
      },
      {
        Id: `${this.patternPrefix}-3`,
        Draw: (p) => {
          p.appendChild(CreateSvgElement(doc, 'path', { d: 'M0,0 L8,8', stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-opacity': '0.35' }));
        },
      },
    ];
    for (const spec of patterns) {
      const pat = CreateSvgElement(doc, 'pattern', {
        id: spec.Id,
        width: '8',
        height: '8',
        patternUnits: 'userSpaceOnUse',
      });
      spec.Draw(pat);
      defs.appendChild(pat);
    }
    svgEl.appendChild(defs);
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    this.ensureResizeObserver(content);
    if (!this.textMetrics && doc.defaultView?.CanvasRenderingContext2D) {
      this.textMetrics = doc.createElement('canvas').getContext('2d') ?? undefined;
      if (this.textMetrics) this.textMetrics.font = '600 11px system-ui, sans-serif';
    }

    const resolvedConfig = this.applyVariantToConfig(this.chartVariant, this.config);
    const projection = ChartSeriesEngine.Build(
      records,
      {
        OrderedSeries: this.orderedSeries,
        ChartType: resolvedConfig.chartType ?? 'bar',
        CategoryField: resolvedConfig.categoryField ?? 'Category',
        ValueField: resolvedConfig.valueField,
        SecondaryValueField: resolvedConfig.secondaryValueField,
        SecondaryOp: resolvedConfig.secondaryOp,
        SecondarySeriesLabel: resolvedConfig.secondarySeriesLabel ?? resolvedConfig.secondaryLabel,
        SeriesField: resolvedConfig.seriesField,
        Op: resolvedConfig.op,
        DateBucket: resolvedConfig.dateBucket,
        SortBy: resolvedConfig.sortBy,
        MaxCategories: resolvedConfig.maxCategories ?? resolvedConfig.topN ?? undefined,
        GroupOther: resolvedConfig.groupOther,
        GroupOverflowLabel: resolvedConfig.groupOverflowLabel,
        HiddenSeries: Array.from(this.hiddenSeries),
        ComputeTrendline: Boolean(resolvedConfig.showTrendline),
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
    this.lastProjection = projection;
    this.primary = this.valueFormatter ?? ChartSeriesEngine.BuildChartValueFormatter(
      this.config.valueFormat, this.config.op === 'count' && this.chartVariant !== 'scatter' ? undefined : this.config.valueField, this.schema,
    );
    this.secondary = this.secondaryValueFormatter ?? ChartSeriesEngine.BuildChartValueFormatter(
      this.config.secondaryValueFormat, this.config.secondaryOp === 'count' ? undefined : this.config.secondaryValueField, this.schema,
    );
    this.reference = this.resolveReference(projection);

    const legendPos = this.config.legendPosition ?? 'bottom';
    const wrap = CreateHtmlElement(doc, 'div', {
      class: `mj-chart${legendPos === 'right' ? ' mj-chart-legend-right' : ''}`,
      'data-mj-chart': 'true',
      'data-chart-variant': this.chartVariant,
    });

    if (projection.RestrictedByFls) {
      wrap.appendChild(
        CreateHtmlElement(doc, 'div', { class: 'mj-chart-restricted' }, 'Chart fields are restricted.'),
      );
      content.appendChild(wrap);
      return;
    }

    const plotHost = CreateHtmlElement(doc, 'div', { class: 'mj-chart-plot' });
    const explicitHeight = this.resolveConfiguredHeight();
    if (explicitHeight !== null) {
      plotHost.style.height = `${explicitHeight}px`;
      plotHost.style.flex = '0 1 auto';
    }
    this.plotHostElement = plotHost;

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-chart-svg',
      preserveAspectRatio: 'xMidYMid meet',
      role: this.hasPointClickAction() ? 'group' : 'img',
      'aria-label': `${this.ariaLabel} (${this.chartVariant} chart)`,
    });
    svg.appendChild(
      CreateSvgElement(
        doc,
        'desc',
        undefined,
        `${projection.TotalRecords} records across ${projection.Categories.length} categories.`,
      ),
    );

    const tooltip = CreateHtmlElement(doc, 'div', {
      class: 'mj-chart-tooltip',
      role: 'tooltip',
      'aria-hidden': 'true',
    });
    this.tooltipElement = tooltip;

    this.appendPatternDefs(svg, doc);
    // V4: Keep tooltip open while pointer hovers over tooltip itself
    this.Listen(tooltip, 'mouseenter', () => {
      this.cancelTooltipHide();
      tooltip.classList.add('visible');
      tooltip.setAttribute('aria-hidden', 'false');
    });
    this.Listen(tooltip, 'mouseleave', () => {
      this.scheduleTooltipHide();
    });

    plotHost.appendChild(svg);
    plotHost.appendChild(tooltip);
    wrap.appendChild(plotHost);

    const isPieLike = this.chartVariant === 'pie' || this.chartVariant === 'donut';
    const hasLegendItems = isPieLike ? projection.Categories.length > 0 : projection.AllSeriesNames.length > 0;
    if (hasLegendItems && legendPos !== 'hidden') {
      const legend = this.renderLegend(doc, projection);
      if (legendPos === 'top') {
        wrap.classList.add('mj-chart-legend-top');
        wrap.prepend(legend);
      } else wrap.appendChild(legend);
    }

    const headers = ['Category', ...projection.Series.map((s) => this.displayName(s.Name))];
    const rows = projection.Categories.map((cat, idx) => [
      cat,
      ...projection.Series.map((s) => {
        const v = s.Data[idx];
        if (v == null) return '—';
        // Keep the full value available in the table unless the host supplied its own formatter.
        const customFormat = this.seriesFormatters?.get(s.Name) ??
          (s.AxisIndex === 1 ? this.secondaryValueFormatter : this.valueFormatter);
        return customFormat ? customFormat(v) : String(v);
      }),
    ]);

    this.RenderVisualA11yHost(doc, content, {
      SummaryText: this.buildChartSummary(projection),
      HideSummaryVisually: this.hideSummaryVisually ?? this.config.hideSummaryVisually,
      TableCaption: `${this.ariaLabel} data table`,
      Headers: headers,
      Rows: rows,
      RenderVisual: (visualHost) => {
        visualHost.appendChild(wrap);
      },
    });

    // Measure after inserting the actual summary and wrapping legend, including right-side legends.
    if (!content.contains(plotHost)) return;
    const measured = this.measureDimensions(content);
    const height = Math.max(measured.height, this.horizontalPlotHeight(projection));
    if (this.isHorizontal()) svg.style.height = `${height}px`;
    // A non-overlay scrollbar can reduce the usable viewport.
    const width = plotHost.clientWidth || measured.width;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.currentFocusMarks = [];
    this.drawChartVariant(svg, projection, width, height, this.currentFocusMarks);
    this.syncMarkFocusability();
  }

  private isHorizontal(): boolean {
    return this.chartVariant === 'horizontal-bar' ||
      (this.chartVariant === 'stacked-bar' && this.config.orientation === 'horizontal');
  }

  private horizontalPlotHeight(projection: ChartProjection): number {
    if (!this.isHorizontal()) return 0;
    // Invert the outer category band and inner series band padding to guarantee label pitch.
    const rows = projection.Categories.length - BAND_PADDING_INNER + 2 * BAND_PADDING_OUTER;
    const lanes = this.chartVariant === 'stacked-bar' || !this.config.showDataLabels ? 1 : projection.Series.length;
    return PAD_TOP + PAD_BOTTOM_FLAT + Math.ceil(rows * (lanes + SUB_BAR_PADDING) * LABEL_PITCH / (1 - BAND_PADDING_INNER));
  }

  private drawChartVariant(
    svgEl: SVGSVGElement,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const svg = d3.select(svgEl);
    if (this.isHorizontal()) {
      this.drawHorizontalBars(svg, projection, width, height, focusMarks);
      return;
    }
    switch (this.chartVariant) {
      case 'pie':
      case 'donut':
        this.drawPieOrDonut(svg, projection, width, height, this.chartVariant === 'donut', focusMarks);
        return;
      case 'scatter':
        this.drawScatter(svg, projection, width, height, focusMarks);
        return;
      case 'stacked-bar':
        this.drawVerticalBars(svg, projection, width, height, true, focusMarks);
        return;
      case 'line':
      case 'area':
        this.drawLineOrArea(svg, projection, width, height, this.chartVariant === 'area', focusMarks);
        return;
      case 'combo':
      case 'bar':
        this.drawVerticalBars(svg, projection, width, height, this.chartVariant === 'combo' && !!this.config.stacked, focusMarks);
        return;
    }
  }

  private resolveReference(projection: ChartProjection): ChartReference | undefined {
    if (this.chartVariant !== 'combo' || this.config.showReferenceLine === false) return;
    const explicit = this.config.referenceLine;
    if (explicit && Number.isFinite(explicit.value)) return explicit;
    if (!this.config.showReferenceLine) return;
    const values = projection.Series.filter((s) => s.AxisIndex === 0).flatMap((s) => s.Data);
    const mean = d3.mean(values);
    if (mean !== undefined) return { value: mean, label: `Average ${this.primary(mean)}` };
    return;
  }

  private valueScale(series: ChartDataSeries[], stacked: boolean, right = false): d3.ScaleLinear<number, number> {
    const benchmark = this.reference && (this.reference.axis === 'right') === right ? this.reference.value : 0;
    let min = Math.min(0, benchmark);
    let max = Math.max(0, benchmark);
    for (let i = 0; i < (series[0]?.Data.length ?? 0); i++) {
      this.forEachSegment(series, i, stacked, (_series, _value, _base, end) => {
        min = Math.min(min, end);
        max = Math.max(max, end);
      });
    }
    return d3.scaleLinear().domain([min, min === max ? 1 : max]).nice(Y_TICK_COUNT);
  }

  /** Compute the same signed endpoints for scale extents and for drawing either orientation. */
  private forEachSegment(
    series: readonly ChartDataSeries[], index: number, stacked: boolean,
    visit: (series: ChartDataSeries, value: number, base: number, end: number) => void,
  ): void {
    let posAcc = 0;
    let negAcc = 0;
    for (const item of series) {
      const value = item.Data[index];
      if (value == null) continue;
      const base = value < 0 ? negAcc : posAcc;
      visit(item, value, base, base + value);
      if (!stacked) continue;
      if (value < 0) negAcc += value;
      else posAcc += value;
    }
  }

  private drawZeroLine(g: ChartGroup, scale: d3.ScaleLinear<number, number>, length: number, vertical = false): void {
    const domain = scale.domain();
    if (domain[0]! >= 0 || domain[1]! <= 0) return;
    const zero = scale(0);
    g.append('line').attr('class', 'mj-chart-zero-line').attr('aria-hidden', 'true')
      .attr('x1', vertical ? zero : 0).attr('x2', vertical ? zero : length)
      .attr('y1', vertical ? 0 : zero).attr('y2', vertical ? length : zero);
  }

  /** A dual-axis chart needs one unambiguous baseline, even if only one measure is signed. */
  private alignComboZero(left: d3.ScaleLinear<number, number>, right: d3.ScaleLinear<number, number>): void {
    const [leftMin, leftMax] = left.domain();
    const [rightMin, rightMax] = right.domain();
    if (Math.min(leftMin!, rightMin!) >= 0 || Math.max(leftMax!, rightMax!) <= 0) return;
    for (const axis of [left, right]) {
      const limit = Math.max(...axis.domain().map(Math.abs));
      axis.domain([-limit, limit]);
    }
  }

  private axisGutter(scale: d3.ScaleLinear<number, number>, format: (value: number) => string): number {
    const widest = d3.max(scale.ticks(Y_TICK_COUNT), (v) => this.labelWidth(format(v))) ?? 0;
    return Math.max(34, widest + 14);
  }

  private labelWidth(text: string): number {
    // Canvas measurement is unavailable in headless DOM adapters.
    return Math.ceil(this.textMetrics?.measureText(text).width ?? text.length * AVG_CHAR_WIDTH_PX);
  }

  private categoryBottom(categories: string[], rotate: boolean): number {
    return categories.every((c) => MONTH_BUCKET.test(c)) ? PAD_BOTTOM_MONTHS
      : rotate ? PAD_BOTTOM_ROTATED : PAD_BOTTOM_FLAT;
  }

  private drawVerticalBars(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    stacked: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const bars = projection.Series.filter((s) => s.SeriesRenderType !== 'line');
    const lines = projection.Series.filter((s) => s.SeriesRenderType === 'line');
    const categories = projection.Categories;
    if (!categories.length || (!bars.length && !lines.length && !this.reference)) return;
    const left = this.valueScale(bars, stacked);
    const right = this.valueScale(lines, false, true);
    const hasRight = lines.length > 0 || this.reference?.axis === 'right';
    if (hasRight) this.alignComboZero(left, right);
    const leftPad = this.axisGutter(left, this.primary);
    const rightPad = hasRight ? this.axisGutter(right, this.secondary) : PAD_RIGHT;
    const plotW = Math.max(40, width - leftPad - rightPad);
    const rotate = this.shouldRotateCategoryLabels(categories, plotW);
    const peaks = this.chartVariant === 'combo' && this.config.showPeakCallouts !== false &&
      categories.length >= 3 && plotW >= 340;
    // Reserve a second lane for coincident maxima, including an exact top tick.
    const top = peaks ? 2 * (PEAK_HEIGHT + PEAK_GAP) : PAD_TOP;
    const plotH = Math.max(40, height - top - this.categoryBottom(categories, rotate));
    const g = svg.append('g').attr('transform', `translate(${leftPad},${top})`);
    const x = d3.scaleBand<number>().domain(d3.range(categories.length)).range([0, plotW])
      .paddingInner(BAND_PADDING_INNER).paddingOuter(BAND_PADDING_OUTER);
    left.range([plotH, 0]);
    right.range([plotH, 0]);
    this.renderHorizontalGrid(g, left, plotW);
    this.drawZeroLine(g, left, plotW);
    this.renderYAxis(g, left);
    this.renderCategoryXAxis(g, x, categories, plotH, rotate, leftPad);
    const colors = this.buildSeriesColorMap(projection.AllSeriesNames);
    const barPeak = this.drawBarGroups(g, x, left, categories, bars, colors, stacked, focusMarks);
    if (this.chartVariant === 'combo') {
      this.drawCombo(g, x, left, right, lines, colors, focusMarks, hasRight, peaks, barPeak);
    }
    if (this.config.showDataLabels) this.placeValueLabels(g, plotW, plotH);
  }

  private drawBarGroups(
    g: ChartGroup, x: d3.ScaleBand<number>, y: d3.ScaleLinear<number, number>,
    categories: string[], bars: ChartDataSeries[], colors: Map<string, string>, stacked: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): PeakLabel | undefined {
    const sub = d3.scaleBand<string>().domain(bars.map((s) => s.Name)).range([0, x.bandwidth()]).padding(SUB_BAR_PADDING);
    const max = d3.max(bars, (s) => d3.max(s.Data, (v) => v ?? undefined));
    let peak: PeakLabel | undefined;
    categories.forEach((category, cIdx) => {
      this.forEachSegment(bars, cIdx, stacked, (series, value, from, to) => {
        const color = colors.get(series.Name)!;
        const start = x(cIdx)! + (stacked ? 0 : sub(series.Name) ?? 0);
        const width = stacked ? x.bandwidth() : sub.bandwidth();
        const base = y(from);
        const end = y(to);
        const center = start + width / 2;
        const text = this.seriesFormatter(series.Name)(value);
        const isPeak = value === max && !peak;
        if (isPeak) peak = { X: center, Y: Math.min(base, end), Text: text, Color: color, Series: series.Name };
        this.drawBar(g, series.Name, category, cIdx, value, color, isPeak,
          { X: start, Y: Math.min(base, end), Width: width, Height: Math.abs(base - end) }, focusMarks);
        if (this.config.showDataLabels) {
          const labelY = stacked ? (base + end) / 2 + 4 : end - 6;
          this.drawValueLabel(g, center, labelY, text);
        }
      });
    });
    return peak;
  }

  private drawValueLabel(g: ChartGroup, x: number, y: number, text: string): void {
    g.append('text').attr('class', 'mj-chart-data-label').attr('x', x)
      .attr('y', y).attr('text-anchor', 'middle').text(text);
  }

  /** Measure in a single pass, sharing the same occupied space across all series and combo axes. */
  private placeValueLabels(g: ChartGroup, plotWidth: number, plotHeight: number): void {
    const labels = g.selectAll<SVGTextElement, never>('text.mj-chart-data-label').nodes().map(node => {
      const x = Number(node.getAttribute('x'));
      const y = Number(node.getAttribute('y'));
      // Detached SVGs and headless DOM adapters may have no font metrics.
      const box = node.getBBox?.();
      const width = box?.width || this.labelWidth(node.textContent ?? '');
      const height = box?.height || LABEL_PITCH;
      const top = box?.height ? box.y : y - 11;
      return { node, x, y, width, height, top };
    });
    // Combo peak callouts have priority over optional values.
    const placed = g.selectAll<SVGRectElement, never>('.mj-chart-peak-callout rect').nodes().map(rect => {
      const x1 = Number(rect.getAttribute('x'));
      const y1 = Number(rect.getAttribute('y'));
      return { x1, y1, x2: x1 + Number(rect.getAttribute('width')), y2: y1 + PEAK_HEIGHT };
    });
    for (const { node, x, y, width, height, top } of labels) {
      const x1 = Math.max(0, Math.min(plotWidth - width, x - width / 2));
      const x2 = x1 + width;
      const pitch = height + LABEL_CLEARANCE;
      // Prefer the original baseline, then one lane above or just below the mark.
      const offset = [0, -pitch, pitch + 2 * POINT_RADIUS].find(delta => {
        const y1 = top + delta;
        const y2 = y1 + height;
        if (x2 > plotWidth || y1 < -PAD_TOP || y2 > plotHeight) return false;
        return !placed.some(b => x1 < b.x2 + LABEL_CLEARANCE && x2 > b.x1 - LABEL_CLEARANCE &&
          y1 < b.y2 + LABEL_CLEARANCE && y2 > b.y1 - LABEL_CLEARANCE);
      });
      if (offset == null) {
        node.remove();
        continue;
      }
      placed.push({ x1, x2, y1: top + offset, y2: top + offset + height });
      node.setAttribute('x', String(x1 + width / 2));
      node.setAttribute('y', String(y + offset));
      g.node()?.appendChild(node);
    }
  }

  private drawBar(
    g: ChartGroup, name: string, category: string, categoryIndex: number, value: number, color: string, isPeak: boolean,
    box: { X: number; Y: number; Width: number; Height: number }, focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const direction = this.isHorizontal() ? (value < 0 ? 'left' : 'right') : (value < 0 ? 'down' : 'up');
    const rect = () => g.append('rect').attr('data-bar-direction', direction).attr('x', box.X).attr('y', box.Y)
      .attr('width', box.Width).attr('height', box.Height).attr('rx', BAR_CORNER_RADIUS);
    const label = this.displayName(name);
    const text = this.seriesFormatter(name)(value);
    const mark = rect().attr('class', 'mj-chart-mark mj-chart-bar')
      .attr('fill', color).attr('fill-opacity', isPeak ? 1 : 0.88)
      .attr('stroke', this.markOutline(color)).attr('stroke-width', 0.9)
      .attr('data-category', category).attr('data-series', name)
      .attr('role', 'button').attr('aria-label', `${label}, ${category}: ${text}`).node();
    const index = this.lastProjection?.AllSeriesNames.indexOf(name) ?? 0;
    if (index > 0) {
      rect().attr('class', 'mj-chart-pattern-overlay').attr('fill', `url(#${this.patternPrefix}-${(index - 1) % 4})`)
        .attr('pointer-events', 'none').attr('aria-hidden', 'true');
    }
    if (mark) this.bindInteractiveMark(mark, focusMarks, category, name, value,
      [{ Label: label, ValueText: text, Color: color, Active: true }], categoryIndex);
  }

  private drawHorizontalBars(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const { Categories: categories, Series: bars } = projection;
    if (!categories.length || !bars.length) return;
    const stacked = this.chartVariant === 'stacked-bar';
    const categoryGutter = Math.min(PAD_LEFT_HORIZONTAL, Math.floor(width * 0.32));
    const labelWidth = this.config.showDataLabels
      ? d3.max(bars, (s) => d3.max(s.Data, (v) => this.labelWidth(this.seriesFormatter(s.Name)(v ?? 0)))) ?? 0 : 0;
    const x = this.valueScale(bars, stacked);
    const labelPad = labelWidth && !stacked ? labelWidth + 14 : 0;
    const left = categoryGutter + (x.domain()[0]! < 0 ? labelPad : 0);
    const tickWidth = this.axisGutter(x, this.primary);
    const right = Math.max(PAD_RIGHT, tickWidth / 2, x.domain()[1]! > 0 ? labelPad : 0);
    const plotW = Math.max(40, width - left - right);
    const plotH = Math.max(40, height - PAD_TOP - PAD_BOTTOM_FLAT);
    x.range([0, plotW]);
    const g = svg.append('g').attr('transform', `translate(${left},${PAD_TOP})`);
    const y = d3.scaleBand<number>().domain(d3.range(categories.length)).range([0, plotH])
      .paddingInner(BAND_PADDING_INNER).paddingOuter(BAND_PADDING_OUTER);
    const ticks = Math.max(1, Math.min(Y_TICK_COUNT, Math.floor(plotW / tickWidth)));
    g.append('g').attr('class', 'mj-chart-grid').attr('aria-hidden', 'true')
      .call(d3.axisBottom(x).ticks(ticks).tickSize(plotH).tickFormat(() => ''));
    g.append('g').attr('class', 'mj-chart-axis').attr('transform', `translate(0,${plotH})`)
      .call(d3.axisBottom(x).ticks(ticks).tickFormat((d) => this.primary(Number(d))));
    this.drawZeroLine(g, x, plotH, true);
    g.append('g').attr('class', 'mj-chart-axis').attr('transform', `translate(${categoryGutter - left},0)`)
      .call(d3.axisLeft(y).tickSizeOuter(0).tickFormat((d) => this.fitLabel(categories[d]!, categoryGutter - 12)));
    const sub = d3.scaleBand<string>().domain(bars.map((s) => s.Name)).range([0, y.bandwidth()]).padding(SUB_BAR_PADDING);
    const colors = this.buildSeriesColorMap(projection.AllSeriesNames);
    const max = d3.max(bars, (s) => d3.max(s.Data, (v) => v ?? undefined));
    categories.forEach((cat, i) => {
      this.forEachSegment(bars, i, stacked, (series, value, from, to) => {
        const base = x(from);
        const end = x(to);
        const box = {
          X: Math.min(base, end), Y: y(i)! + (stacked ? 0 : sub(series.Name)!),
          Width: Math.abs(end - base), Height: stacked ? y.bandwidth() : sub.bandwidth(),
        };
        this.drawBar(g, series.Name, cat, i, value, colors.get(series.Name)!, value === max, box, focusMarks);
        if (this.config.showDataLabels) {
          const text = this.seriesFormatter(series.Name)(value);
          if (stacked && this.labelWidth(text) + 4 > box.Width) return;
          const labelX = stacked ? (base + end) / 2 : end + (value < 0 ? -6 : 6);
          g.append('text').attr('class', 'mj-chart-data-label').attr('x', labelX)
            .attr('text-anchor', stacked ? 'middle' : value < 0 ? 'end' : 'start')
            .attr('y', box.Y + box.Height / 2).attr('dy', '0.35em').text(text);
        }
      });
    });
  }

  private drawLineOrArea(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    isArea: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const categories = projection.Categories;
    const seriesList = projection.Series;
    if (categories.length === 0 || seriesList.length === 0) return;

    const yScale = this.valueScale(seriesList, false);
    const left = this.axisGutter(yScale, this.primary);
    const shouldRotate = this.shouldRotateCategoryLabels(categories, width - left - PAD_RIGHT);
    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: PAD_RIGHT,
      Bottom: this.categoryBottom(categories, shouldRotate),
      Left: left,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    const xScale = d3.scalePoint<number>().domain(d3.range(categories.length)).range([0, plotW]).padding(0.25);
    yScale.range([plotH, 0]);

    this.renderHorizontalGrid(g, yScale, plotW);
    this.drawZeroLine(g, yScale, plotW);
    this.renderYAxis(g, yScale);
    this.renderCategoryXAxis(g, xScale, categories, plotH, shouldRotate, margins.Left);

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);

    seriesList.forEach((series) => {
      const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[0]!;
      const pts = categories.map((cat, idx) => ({
        Cat: cat,
        Val: series.Data[idx],
        X: xScale(idx)!,
        Y: yScale(series.Data[idx] ?? 0),
      }));

      if (isArea && pts.length > 0) {
        const areaGen = d3
          .area<typeof pts[number]>()
          .defined((p) => p.Val != null)
          .x((d) => d.X)
          .y0(yScale(0))
          .y1((d) => d.Y)
          .curve(d3.curveMonotoneX);
        const areaPath = areaGen(pts);
        if (areaPath) {
          g.append('path').attr('class', 'mj-chart-area-fill').attr('d', areaPath).attr('fill', color);
        }
      }

      const lineGen = d3
        .line<typeof pts[number]>()
        .defined((p) => p.Val != null)
        .x((d) => d.X)
        .y((d) => d.Y)
        .curve(d3.curveMonotoneX);
      const linePath = lineGen(pts);
      if (linePath) {
        g.append('path')
          .attr('class', 'mj-chart-line')
          .attr('d', linePath)
          .attr('stroke', color)
          .attr('data-series', series.Name);
      }

      pts.forEach((p, index) => {
        if (p.Val == null) return;
        const text = this.seriesFormatter(series.Name)(p.Val);
        if (this.config.showDataLabels) this.drawValueLabel(g, p.X, p.Y - POINT_RADIUS - 4, text);
        const dotSel = g
          .append('circle')
          .attr('class', 'mj-chart-mark mj-chart-point')
          .attr('cx', p.X.toFixed(2))
          .attr('cy', p.Y.toFixed(2))
          .attr('r', String(POINT_RADIUS))
          .attr('stroke', color)
          .attr('data-point-mark', 'true')
          .attr('data-category', p.Cat)
          .attr('data-series', series.Name)
          .attr('role', 'button')
          .attr('aria-label', `${this.displayName(series.Name)}, ${p.Cat}: ${text}`);

        const node = dotSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, p.Cat, series.Name, p.Val, [
            { Label: this.displayName(series.Name), ValueText: text, Color: color, Active: true },
          ], index);
        }
      });
    });
    if (this.config.showDataLabels) this.placeValueLabels(g, plotW, plotH);
  }

  private drawCombo(
    g: ChartGroup, x: d3.ScaleBand<number>, left: d3.ScaleLinear<number, number>,
    right: d3.ScaleLinear<number, number>, lines: ChartDataSeries[], colors: Map<string, string>,
    focusMarks: Array<HTMLElement | SVGElement>, hasRight: boolean, peaks: boolean, barPeak?: PeakLabel,
  ): void {
    const plotW = x.range()[1]!;
    if (hasRight) {
      g.append('g').attr('class', 'mj-chart-axis mj-chart-axis-right')
        .attr('transform', `translate(${plotW},0)`)
        .call(d3.axisRight(right).ticks(Y_TICK_COUNT).tickFormat((v) => this.secondary(Number(v))));
    }
    if (this.reference) {
      const scale = this.reference.axis === 'right' ? right : left;
      const y = scale(this.reference.value);
      g.append('line').attr('class', 'mj-chart-reference-line')
        .attr('x1', 0).attr('x2', plotW).attr('y1', y).attr('y2', y)
        .attr('stroke-dasharray', '3 4').attr('aria-hidden', 'true');
    }
    const labels: PeakLabel[] = barPeak ? [barPeak] : [];
    for (const series of lines) {
      const peak = this.drawComboLine(g, series, colors.get(series.Name)!, x, right, focusMarks);
      if (peak) labels.push(peak);
    }
    if (peaks) this.renderPeakLabels(g, labels, plotW);
  }

  private drawComboLine(
    g: ChartGroup, series: ChartDataSeries, color: string, x: d3.ScaleBand<number>,
    y: d3.ScaleLinear<number, number>, focusMarks: Array<HTMLElement | SVGElement>,
  ): PeakLabel | undefined {
    const points = x.domain().map((i) => ({
      Index: i, Category: this.lastProjection!.Categories[i]!, Value: series.Data[i], X: x(i)! + x.bandwidth() / 2,
      Y: y(series.Data[i] ?? 0),
    }));
    const path = d3.line<typeof points[number]>().defined((p) => p.Value != null)
      .x((p) => p.X).y((p) => p.Y).curve(d3.curveMonotoneX)(points);
    if (path) {
      g.append('path').attr('class', 'mj-chart-combo-halo').attr('d', path).attr('stroke', CHART_SURFACE);
      g.append('path').attr('class', 'mj-chart-combo-outline').attr('d', path).attr('stroke', this.markOutline(color));
      g.append('path').attr('class', 'mj-chart-combo-line').attr('d', path)
        .attr('stroke', color).attr('data-series', series.Name);
    }
    const label = this.displayName(series.Name);
    let peak: PeakLabel | undefined;
    for (const p of points) {
      if (p.Value == null) continue;
      const text = this.seriesFormatter(series.Name)(p.Value);
      if (this.config.showDataLabels) this.drawValueLabel(g, p.X, p.Y - POINT_RADIUS - 4, text);
      const mark = g.append('circle').attr('class', 'mj-chart-mark mj-chart-combo-dot')
        .attr('cx', p.X).attr('cy', p.Y).attr('r', POINT_RADIUS - 1)
        .attr('fill', color).attr('stroke', this.markOutline(color))
        .attr('data-point-mark', 'true').attr('data-category', p.Category).attr('data-series', series.Name)
        .attr('role', 'button').attr('aria-label', `${label}, ${p.Category}: ${text}`).node();
      if (mark) this.bindInteractiveMark(mark, focusMarks, p.Category, series.Name, p.Value,
        [{ Label: label, ValueText: text, Color: color, Active: true }], p.Index);
      if (!peak || p.Y < peak.Y) peak = { X: p.X, Y: p.Y, Text: text, Color: color, Series: series.Name };
    }
    return peak;
  }

  private renderPeakLabels(g: ChartGroup, labels: PeakLabel[], width: number): void {
    // Place the lower peak first. The upper one can move into the reserved second lane.
    let previous: { X: number; Y: number; Width: number } | undefined;
    for (const label of labels.sort((a, b) => b.Y - a.Y)) {
      const w = Math.min(width, this.labelWidth(label.Text) + 14);
      const x = Math.max(0, Math.min(width - w, label.X - w / 2));
      let y = label.Y - PEAK_HEIGHT - PEAK_GAP;
      if (previous && x < previous.X + previous.Width + 3 && x + w + 3 > previous.X) {
        y = Math.min(y, previous.Y - PEAK_HEIGHT - 3);
      }
      previous = { X: x, Y: y, Width: w };
      const group = g.append('g').attr('class', 'mj-chart-peak-callout')
        .attr('data-series', label.Series).attr('aria-hidden', 'true');
      group.append('rect').attr('x', x).attr('y', y).attr('width', w).attr('height', PEAK_HEIGHT)
        .attr('rx', 6).attr('fill', CHART_SURFACE);
      group.append('text').attr('x', x + w / 2).attr('y', y + PEAK_HEIGHT / 2)
        .attr('dy', '0.35em').attr('text-anchor', 'middle')
        .attr('fill', `color-mix(in srgb, ${label.Color} 28%, var(--mj-text-primary))`).text(label.Text);
    }
  }

  private drawPieOrDonut(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    isDonut: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const cx = width / 2;
    const cy = height / 2;
    const outerRadius = Math.max(40, Math.min(width, height) / 2 - PIE_PADDING_PX);
    const innerRadius = isDonut ? outerRadius * DONUT_INNER_RATIO : 0;

    interface SliceDatum {
      Category: string;
      Value: number;
      Index: number;
    }

    const slices: SliceDatum[] = projection.Categories.map((cat, idx) => ({
      Category: cat,
      Value: Math.max(0, projection.Series[0]?.Data[idx] ?? 0),
      Index: idx,
    }));
    const total = slices.reduce((acc, s) => acc + s.Value, 0);
    const seriesName = projection.Series[0]?.Name ?? 'Value';

    const pieGen = d3
      .pie<SliceDatum>()
      .value((d) => d.Value)
      .sort(null);
    const arcGen = d3
      .arc<d3.PieArcDatum<SliceDatum>>()
      .innerRadius(innerRadius)
      .outerRadius(outerRadius)
      .cornerRadius(isDonut ? 3 : 1);
    const labelArcGen = d3
      .arc<d3.PieArcDatum<SliceDatum>>()
      .innerRadius(isDonut ? (innerRadius + outerRadius) / 2 : outerRadius * 0.62)
      .outerRadius(isDonut ? (innerRadius + outerRadius) / 2 : outerRadius * 0.62);

    const g = svg.append('g').attr('transform', `translate(${cx.toFixed(1)},${cy.toFixed(1)})`);
    const arcs = pieGen(slices);

    for (const datum of arcs) {
      const color = this.seriesColor(datum.data.Category, datum.data.Index);
      const pct = total > 0 ? (datum.data.Value / total) * 100 : 0;
      const dPath = arcGen(datum) ?? '';

      const pathSel = g
        .append('path')
        .attr('class', 'mj-chart-mark mj-chart-slice')
        .attr('d', dPath)
        .attr('fill', color)
        .attr('data-category', datum.data.Category)
        .attr('data-series', seriesName)
        .attr('role', 'button')
        .attr(
          'aria-label',
          `${datum.data.Category}: ${this.primary(datum.data.Value)} (${pct.toFixed(1)}%)`,
        );

      const node = pathSel.node();
      if (node) {
        this.bindInteractiveMark(node, focusMarks, datum.data.Category, seriesName, datum.data.Value, [
          {
            Label: this.displayName(seriesName),
            ValueText: `${this.primary(datum.data.Value)} (${pct.toFixed(1)}%)`,
            Color: color,
            Active: true,
          },
        ], datum.data.Index);
      }

      if (this.config.showDataLabels !== false && pct >= MIN_SLICE_LABEL_PCT) {
        const [lx, ly] = labelArcGen.centroid(datum);
        g.append('text')
          .attr('class', 'mj-chart-percent-label')
          .attr('x', lx.toFixed(1))
          .attr('y', ly.toFixed(1))
          .attr('dy', '0.35em')
          .text(`${Math.round(pct)}%`);
      }
    }

    if (isDonut) {
      g.append('text')
        .attr('class', 'mj-chart-center-value')
        .attr('dy', '-0.05em')
        .text(this.primary(total));
      g.append('text')
        .attr('class', 'mj-chart-center-label')
        .attr('dy', '1.35em')
        .text('Total');
    }
  }

  private drawScatter(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const pts = projection.ScatterPoints ?? [];
    if (pts.length === 0) return;

    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: PAD_RIGHT,
      Bottom: PAD_BOTTOM_FLAT,
      Left: PAD_LEFT_CARTESIAN,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const formatX = ChartSeriesEngine.BuildChartValueFormatter(undefined, this.config.categoryField, this.schema);
    const xExtent = d3.extent(pts, (p) => p.X);
    const yExtent = d3.extent(pts, (p) => p.Y);
    const xMin = xExtent[0] ?? 0;
    const xMax = xExtent[1] ?? 1;
    const yMin = yExtent[0] ?? 0;
    const yMax = yExtent[1] ?? 1;
    const xPad = xMax === xMin ? 1 : (xMax - xMin) * 0.08;
    const yPad = yMax === yMin ? 1 : (yMax - yMin) * 0.08;

    const xScale = d3.scaleLinear().domain([xMin - xPad, xMax + xPad]).nice(Y_TICK_COUNT).range([0, plotW]);
    const yScale = d3.scaleLinear().domain([yMin - yPad, yMax + yPad]).nice(Y_TICK_COUNT).range([plotH, 0]);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    this.renderHorizontalGrid(g, yScale, plotW);
    this.renderYAxis(g, yScale);
    g.append('g')
      .attr('class', 'mj-chart-axis')
      .attr('transform', `translate(0,${plotH})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(Y_TICK_COUNT)
          .tickFormat((d) => formatX(Number(d))),
      );

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);

    pts.forEach((p, idx) => {
      const cat = String(p.X);
      const color = seriesColorMap.get(p.Series) ?? DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length]!;
      const dotSel = g
        .append('circle')
        .attr('class', 'mj-chart-mark mj-chart-scatter-dot')
        .attr('cx', xScale(p.X).toFixed(2))
        .attr('cy', yScale(p.Y).toFixed(2))
        .attr('r', String(SCATTER_RADIUS))
        .attr('fill', color)
        .attr('data-scatter-point', String(idx))
        .attr('data-category', cat)
        .attr('data-series', p.Series)
        .attr('role', 'button')
        .attr('aria-label', `${p.Series}: (${p.X}, ${p.Y})`);

      const node = dotSel.node();
      if (node) {
        this.bindInteractiveMark(
          node,
          focusMarks,
          `(${String(p.X)}, ${this.primary(p.Y)})`,
          p.Series,
          p.Y,
          [{ Label: this.displayName(p.Series), ValueText: `Y = ${this.primary(p.Y)}`, Color: color, Active: true }],
        );
      }
    });

    if (projection.Trendline) {
      const t = projection.Trendline;
      g.append('line')
        .attr('class', 'mj-chart-trendline')
        .attr('x1', xScale(t.StartX).toFixed(2))
        .attr('y1', yScale(t.StartY).toFixed(2))
        .attr('x2', xScale(t.EndX).toFixed(2))
        .attr('y2', yScale(t.EndY).toFixed(2))
        .attr('data-mj-trendline', 'true');

      const r2Text = `R² = ${t.R2.toFixed(2)}`;
      const badgeW = 74;
      const badgeH = 22;
      const badgeG = g.append('g').attr('transform', `translate(${Math.max(4, plotW - badgeW - 6)}, 4)`);
      badgeG
        .append('rect')
        .attr('class', 'mj-chart-r2-bg')
        .attr('width', String(badgeW))
        .attr('height', String(badgeH))
        .attr('rx', '4');
      badgeG
        .append('text')
        .attr('class', 'mj-chart-r2-text')
        .attr('x', String(badgeW / 2))
        .attr('y', '15')
        .attr('text-anchor', 'middle')
        .text(r2Text);
    }
  }

  private renderHorizontalGrid(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    yScale: d3.ScaleLinear<number, number>,
    plotW: number,
  ): void {
    g.append('g')
      .attr('class', 'mj-chart-grid')
      .attr('aria-hidden', 'true')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(Y_TICK_COUNT)
          .tickSize(-plotW)
          .tickFormat(() => ''),
      );
  }

  private renderYAxis(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    yScale: d3.ScaleLinear<number, number>,
  ): void {
    g.append('g')
      .attr('class', 'mj-chart-axis')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(Y_TICK_COUNT)
          .tickFormat((d) => this.primary(Number(d))),
      );
  }

  private renderCategoryXAxis(
    g: ChartGroup, x: d3.ScaleBand<number> | d3.ScalePoint<number>, categories: string[], plotH: number, rotate: boolean, left: number,
  ): void {
    const monthly = categories.every((category) => MONTH_BUCKET.test(category));
    // Leave room for the widest abbreviation or a rotated line of 11px text.
    const spacing = monthly ? 23 : rotate ? 26 : 1;
    const stride = Math.max(1, Math.ceil(spacing / x.step()));
    const ticks = x.domain().filter((i) => i % stride === 0);
    const axis = g.append('g').attr('class', 'mj-chart-axis mj-chart-axis-x')
      .attr('transform', `translate(0,${plotH})`)
      .call(d3.axisBottom(x).tickValues(ticks).tickSizeOuter(0));
    if (monthly) {
      axis.selectAll<SVGTextElement, number>('.tick text').text((d) => MONTHS[Number(categories[d]!.slice(-2)) - 1]!);
      this.renderYearGroups(axis, x, categories, plotH);
      return;
    }
    const text = axis.selectAll<SVGTextElement, number>('.tick text');
    // Limit the projected width of the first rotated labels to the actual available gutter.
    text.text((d) => {
      const center = x(d)! + x.bandwidth() / 2;
      const room = rotate ? Math.min(108, (left + center - 10) / Math.cos(ROTATE_DEG * Math.PI / 180))
        : Math.min(x.step() - 4, 2 * (x.range()[1]! - center + PAD_RIGHT - 4));
      return this.fitLabel(categories[d]!, room);
    });
    if (rotate) text.attr('transform', `rotate(${ROTATE_DEG})`).attr('text-anchor', 'end')
      .attr('dx', '-0.5em').attr('dy', '0.15em');
  }

  private renderYearGroups(
    axis: ChartGroup, x: d3.ScaleBand<number> | d3.ScalePoint<number>, categories: string[], plotH: number,
  ): void {
    const center = (index: number) => x(index)! + x.bandwidth() / 2;
    let lastLabel = -Infinity;
    for (let start = 0; start < categories.length;) {
      const year = categories[start]!.slice(0, 4);
      let end = start + 1;
      while (categories[end]?.startsWith(year)) end++;
      if (start > 0) {
        const boundary = (center(start - 1) + center(start)) / 2;
        axis.append('line').attr('class', 'mj-chart-year-boundary')
          .attr('x1', boundary).attr('x2', boundary).attr('y1', -plotH).attr('y2', 38)
          .attr('stroke-dasharray', '3 4');
      }
      const middle = (center(start) + center(end - 1)) / 2;
      if (middle - lastLabel > 30) {
        axis.append('text').attr('class', 'mj-chart-year-label').attr('x', middle)
          .attr('y', 37).attr('text-anchor', 'middle').text(year);
        lastLabel = middle;
      }
      start = end;
    }
  }

  private fitLabel(label: string, room: number): string {
    let limit = Math.min(label.length, MAX_LABEL_CHARS);
    while (limit > 1 && this.labelWidth(this.truncateLabel(label, limit)) > room) limit--;
    return this.truncateLabel(label, limit);
  }

  private bindInteractiveMark(
    mark: SVGElement,
    focusMarks: Array<HTMLElement | SVGElement>,
    category: string,
    seriesName: string,
    value: number | null,
    tooltipRows: readonly TooltipRow[],
    categoryIndex?: number,
  ): void {
    mark.setAttribute('data-mj-roving-group', 'chart-marks');
    this.Listen(mark, 'click', () => this.SelectPoint(category, seriesName, value, categoryIndex));
    this.Listen(mark, 'mouseenter', (ev) => this.showTooltip(category, tooltipRows, ev as MouseEvent));
    this.Listen(mark, 'mousemove', (ev) => this.positionTooltip(ev as MouseEvent));
    this.Listen(mark, 'mouseleave', () => this.scheduleTooltipHide());
    this.Listen(mark, 'keydown', (ev) => {
      if (!this.keyboardNavigation) return;
      const ke = ev as KeyboardEvent;
      const pos = focusMarks.indexOf(mark);
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        this.SelectPoint(category, seriesName, value, categoryIndex);
      } else if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') {
        ke.preventDefault();
        MoveRovingFocus(focusMarks, pos, 1);
      } else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') {
        ke.preventDefault();
        MoveRovingFocus(focusMarks, pos, -1);
      } else if (ke.key === 'Home') {
        ke.preventDefault();
        SetRovingTabIndex(focusMarks, 0);
        (focusMarks[0] as HTMLElement | undefined)?.focus?.();
      } else if (ke.key === 'End') {
        ke.preventDefault();
        SetRovingTabIndex(focusMarks, focusMarks.length - 1);
        FocusElementWithClearance(focusMarks[focusMarks.length - 1]);
      } else if (ke.key === 'Escape') {
        ke.preventDefault();
        ke.stopPropagation();
        this.hideTooltip();
      }
    });
    this.Listen(mark, 'focus', () => {
      const bounds = mark.getBoundingClientRect();
      this.showTooltip(category, tooltipRows, { clientX: bounds.right, clientY: bounds.top });
    });
    this.Listen(mark, 'blur', () => {
      this.hideTooltip();
    });
    focusMarks.push(mark);
  }

  private showTooltip(title: string, rows: readonly TooltipRow[], ev: Pick<MouseEvent, 'clientX' | 'clientY'>): void {
    this.cancelTooltipHide();
    const tt = this.tooltipElement;
    if (!tt) return;
    const doc = tt.ownerDocument;
    tt.textContent = '';
    tt.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-chart-tooltip-title' }, title));
    for (const row of rows) {
      const rowEl = CreateHtmlElement(doc, 'div', {
        class: `mj-chart-tooltip-row${row.Active ? ' mj-chart-tooltip-row-active' : ''}`,
      });
      const swatch = CreateHtmlElement(doc, 'span', { class: 'mj-chart-swatch' });
      swatch.style.backgroundColor = row.Color;
      rowEl.appendChild(swatch);
      rowEl.appendChild(CreateHtmlElement(doc, 'span', undefined, row.Label));
      rowEl.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-chart-tooltip-value' }, row.ValueText));
      tt.appendChild(rowEl);
    }
    tt.classList.add('visible');
    tt.setAttribute('aria-hidden', 'false');
    this.positionTooltip(ev);
  }

  private positionTooltip(ev: Pick<MouseEvent, 'clientX' | 'clientY'>): void {
    const tt = this.tooltipElement;
    const host = this.plotHostElement;
    if (!tt || !host) return;
    const hostRect = host.getBoundingClientRect();
    const ttWidth = tt.offsetWidth || 160;
    const ttHeight = tt.offsetHeight || 56;
    let x = ev.clientX - hostRect.left + TOOLTIP_OFFSET_PX;
    let y = ev.clientY - hostRect.top - ttHeight / 2;
    if (x + ttWidth > hostRect.width && hostRect.width > 0) {
      x = Math.max(4, ev.clientX - hostRect.left - ttWidth - TOOLTIP_OFFSET_PX);
    }
    if (y < 4) y = 4;
    if (hostRect.height > 0 && y + ttHeight > hostRect.height - 4) {
      y = Math.max(4, hostRect.height - ttHeight - 4);
    }
    tt.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y + host.scrollTop)}px, 0)`;
  }

  private cancelTooltipHide(): void {
    if (this.tooltipHideTimer !== null) {
      clearTimeout(this.tooltipHideTimer);
      this.tooltipHideTimer = null;
    }
  }

  private scheduleTooltipHide(): void {
    this.cancelTooltipHide();
    this.tooltipHideTimer = setTimeout(() => {
      this.tooltipHideTimer = null;
      this.hideTooltip();
    }, 120); // Grace window allowing pointer to travel from chart mark into hoverable tooltip (WCAG 1.4.13)
  }

  private hideTooltip(): void {
    this.cancelTooltipHide();
    if (!this.tooltipElement) return;
    this.tooltipElement.classList.remove('visible');
    this.tooltipElement.setAttribute('aria-hidden', 'true');
  }

  private renderLegend(doc: Document, projection: ChartProjection): HTMLElement {
    const legend = CreateHtmlElement(doc, 'div', {
      class: 'mj-chart-legend',
      role: 'group',
      'aria-label': 'Chart legend',
      'data-mj-chart-legend': 'true',
    });
    const buttons: HTMLButtonElement[] = [];


    // Pie & Donut charts map colors to category slices, not a single "Value" series.
    if (this.chartVariant === 'pie' || this.chartVariant === 'donut') {
      const seriesName = projection.Series[0]?.Name ?? 'Value';
      projection.Categories.forEach((category, idx) => {
        const color = this.seriesColor(category, idx);
        const value = projection.Series[0]?.Data[idx] ?? null;
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-chart-legend-btn',
          'data-category-legend': category,
          'aria-label': `${category}${typeof value === 'number' ? `: ${this.primary(value)}` : ''}`,
        });
        const swatch = CreateHtmlElement(doc, 'span', {
          class: 'mj-chart-swatch',
          'aria-hidden': 'true',
        });
        swatch.style.backgroundColor = color;
        btn.appendChild(swatch);
        btn.appendChild(CreateHtmlElement(doc, 'span', undefined, category));

        this.Listen(btn, 'click', () => this.SelectPoint(category, seriesName, value, idx));
        this.Listen(btn, 'keydown', (ev) => {
          const key = (ev as KeyboardEvent).key;
          const pos = buttons.indexOf(btn);
          if (key === 'ArrowRight') {
            ev.preventDefault();
            MoveRovingFocus(buttons, pos, 1);
          } else if (key === 'ArrowLeft') {
            ev.preventDefault();
            MoveRovingFocus(buttons, pos, -1);
          }
        });
        buttons.push(btn);
        legend.appendChild(btn);
      });
      SetRovingTabIndex(buttons, 0);
      return legend;
    }

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);
    const isLineStyle = this.chartVariant === 'line' || this.chartVariant === 'area';

    projection.AllSeriesNames.forEach((name, sIdx) => {
      const hidden = this.hiddenSeries.has(name);
      const color = seriesColorMap.get(name) ?? DEFAULT_SERIES_TOKENS[0]!;
      const line = isLineStyle || this.isSecondary(name);
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-chart-legend-btn${hidden ? ' mj-chart-legend-btn-muted' : ''}`,
        'aria-pressed': String(!hidden),
        'data-series-toggle': name,
      });
      const swatch = CreateHtmlElement(doc, 'span', {
        class: `mj-chart-swatch${line ? ' mj-chart-swatch-line' : ''}`,
        'aria-hidden': 'true',
      });
      swatch.style.backgroundColor = color;
      swatch.style.borderColor = this.markOutline(color);
      if (line) swatch.style.color = color;
      else if (sIdx > 0) swatch.classList.add('mj-chart-swatch-pattern', `mj-chart-pattern-${(sIdx - 1) % 4}`);
      btn.appendChild(swatch);
      btn.appendChild(CreateHtmlElement(doc, 'span', undefined, this.displayName(name)));

      this.Listen(btn, 'click', () => this.ToggleSeries(name));
      this.Listen(btn, 'keydown', (ev) => {
        const key = (ev as KeyboardEvent).key;
        const pos = buttons.indexOf(btn);
        if (key === 'ArrowRight') {
          ev.preventDefault();
          MoveRovingFocus(buttons, pos, 1);
        } else if (key === 'ArrowLeft') {
          ev.preventDefault();
          MoveRovingFocus(buttons, pos, -1);
        }
      });
      buttons.push(btn);
      legend.appendChild(btn);
    });
    if (this.reference) {
      const format = this.reference.axis === 'right' ? this.secondary : this.primary;
      const item = CreateHtmlElement(doc, 'span', { class: 'mj-chart-legend-reference' });
      item.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-chart-swatch-reference', 'aria-hidden': 'true' }));
      item.appendChild(CreateHtmlElement(doc, 'span', undefined,
        this.reference.label || `${format(this.reference.value)} benchmark`));
      legend.appendChild(item);
    }
    SetRovingTabIndex(buttons, 0);
    return legend;
  }

  private resolveConfiguredHeight(): number | null {
    const h = this.config.height;
    return typeof h === 'number' && Number.isFinite(h) && h >= MIN_CHART_HEIGHT ? Math.round(h) : null;
  }

  private resolveLegendReservePx(): number {
    const legendPos = this.config.legendPosition ?? 'bottom';
    return legendPos === 'bottom' || legendPos === 'top'
      ? CHART_VERTICAL_PADDING_PX + CHART_BOTTOM_LEGEND_RESERVE_PX
      : CHART_VERTICAL_PADDING_PX;
  }

  private resolveA11yBarReservePx(content: HTMLElement | null): number {
    const bar = content?.querySelector<HTMLElement>('.mj-a11y-visual-bar');
    if (!bar) return 0;
    const h = bar.getBoundingClientRect?.().height ?? 0;
    return Number.isFinite(h) && h > 0 ? Math.ceil(h) : 0;
  }

  private ensureResizeObserver(target: HTMLElement): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      if (this.destroyed) return;
      const entry = entries[0];
      if (!entry) return;
      const explicitH = this.resolveConfiguredHeight();
      const nextW = Math.max(MIN_CHART_WIDTH, Math.round(entry.contentRect.width - 32));
      const overheadPx = this.resolveLegendReservePx() + this.resolveA11yBarReservePx(target);
      const availableH = Math.round(entry.contentRect.height - overheadPx);
      const nextH = availableH > 0 ? availableH : explicitH ?? DEFAULT_HEIGHT;
      if (
        Math.abs(nextW - this.measuredWidth) >= RESIZE_EPSILON_PX ||
        Math.abs(nextH - this.measuredHeight) >= RESIZE_EPSILON_PX
      ) {
        this.measuredWidth = nextW;
        this.measuredHeight = nextH;
        if (this.IsMounted) this.Refresh();
      }
    });
    this.resizeObserver.observe(target);
  }

  private measureDimensions(content: HTMLElement): { width: number; height: number } {
    const rect = content.getBoundingClientRect?.();
    const explicitH = this.resolveConfiguredHeight();
    const rawW = rect && rect.width > MIN_CHART_WIDTH ? Math.round(rect.width - 32) : this.measuredWidth;
    const overheadPx = this.resolveLegendReservePx() + this.resolveA11yBarReservePx(content);
    const measuredAvailH =
      rect && rect.height > overheadPx
        ? Math.round(rect.height - overheadPx)
        : this.measuredHeight;
    const width = Math.max(MIN_CHART_WIDTH, rawW || DEFAULT_WIDTH);
    const height = explicitH ?? Math.max(MIN_CHART_HEIGHT, measuredAvailH || DEFAULT_HEIGHT);
    const plot = this.plotHostElement?.getBoundingClientRect();
    return {
      width: plot?.width ? Math.round(plot.width) : width,
      // Scale down as a whole below the space required for ticks, two peak lanes and rotated labels.
      height: plot?.height ? Math.max(MIN_CHART_HEIGHT, Math.round(plot.height)) : height,
    };
  }

  private shouldRotateCategoryLabels(categories: readonly string[], plotWidth: number): boolean {
    if (categories.every((c) => MONTH_BUCKET.test(c))) return false;
    const slotWidth = plotWidth / categories.length;
    const longest = d3.max(categories, (c) => this.labelWidth(this.truncateLabel(c, MAX_LABEL_CHARS))) ?? 0;
    return longest > slotWidth * 0.92;
  }

  private truncateLabel(label: string, maxChars: number): string {
    if (label.length <= maxChars) return label;
    return `${label.slice(0, Math.max(1, maxChars - 1))}…`;
  }

  private seriesFormatter(name: string): (value: number) => string {
    return this.seriesFormatters?.get(name) ?? (this.isSecondary(name) ? this.secondary : this.primary);
  }

  private isSecondary(name: string): boolean {
    if (this.orderedSeries) return this.orderedSeries.some((s) => s.Name === name && s.AxisIndex === 1);
    return this.chartVariant === 'combo' && name === this.lastProjection?.AllSeriesNames.at(-1);
  }

  private displayName(name: string): string {
    if (this.isSecondary(name)) {
      const configured = this.config.secondarySeriesLabel ?? this.config.secondaryLabel;
      if (configured && !/^(AVG|SUM|MIN|MAX|COUNT)\(.+\)$/.test(configured)) return configured;
    }
    return ChartSeriesEngine.SeriesDisplayName(name, this.schema);
  }

  /** A contrasting edge preserves the warm series hue even where the fill alone blends into a light surface. */
  private markOutline(color: string): string {
    return `color-mix(in srgb, ${color} 55%, var(--mj-text-primary))`;
  }

  private seriesColor(name: string, index: number): string {
    const token = this.seriesColors?.get(name)?.trim();
    // Accept a custom property with optional nested var() fallbacks, never arbitrary SVG paint URLs.
    if (token) {
      let expression = token;
      while (/^var\(\s*--[\w-]+\s*,\s*var\(/.test(expression) && expression.endsWith(')')) {
        expression = expression.slice(expression.indexOf(',') + 1, -1).trim();
      }
      if (/^var\(\s*--[\w-]+\s*\)$/.test(expression)) return token;
    }
    return DEFAULT_SERIES_TOKENS[index % DEFAULT_SERIES_TOKENS.length]!;
  }

  private buildSeriesColorMap(seriesNames: readonly string[]): Map<string, string> {
    const map = new Map<string, string>();
    seriesNames.forEach((name, idx) => {
      map.set(name, this.seriesColor(name, idx));
    });
    return map;
  }

  private deriveVariantFromConfig(config: ChartViewConfigSpec): ChartVariant {
    if (config.chartType === 'bar') {
      if (config.stacked) return 'stacked-bar';
      if (config.orientation === 'horizontal') return 'horizontal-bar';
    }
    return config.chartType ?? 'bar';
  }

  private applyVariantToConfig(variant: ChartVariant, config: ChartViewConfigSpec): ChartViewConfigSpec {
    switch (variant) {
      case 'stacked-bar':
        return { ...config, chartType: 'bar', stacked: true };
      case 'combo':
        return { ...config, chartType: 'combo' };
      case 'horizontal-bar':
        return { ...config, chartType: 'bar', stacked: false, orientation: 'horizontal' };
      default:
        return { ...config, chartType: variant, stacked: false, orientation: 'vertical' };
    }
  }
}
