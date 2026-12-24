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
import { ChartSeriesEngine, type ChartDataSeries, type ChartProjection } from '../engines/chart-series.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ChartViewConfigSpec } from '../types/display-config.js';

/** Extended chart controller config supporting responsive `auto` or explicit pixel `height`. */
export interface ChartControllerConfig extends ChartViewConfigSpec {
  height?: number | 'auto'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}
import {
  BuildAccessibleDataTable,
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
const MIN_CHART_WIDTH = 260; // Minimum responsive SVG width to prevent collapsed axes
const MIN_CHART_HEIGHT = 200; // Minimum responsive SVG height to keep plot area legible
const RESIZE_EPSILON_PX = 8; // Threshold preventing resize loops from sub-pixel jitter
const CHART_VERTICAL_PADDING_PX = 24; // Matches .mj-chart top + bottom padding (12px * 2)
const CHART_BOTTOM_LEGEND_RESERVE_PX = 44; // Space reserved for bottom legend row + top margin
const PAD_TOP = 24; // Top headroom above highest tick or data label
const PAD_RIGHT = 24; // Default right gutter for cartesian charts
const PAD_RIGHT_COMBO = 56; // Extra right gutter for secondary Y-axis in combo charts
const PAD_LEFT_CARTESIAN = 56; // Left Y-axis tick label gutter
const PAD_LEFT_HORIZONTAL = 112; // Wider left gutter for horizontal bar category labels
const PAD_BOTTOM_FLAT = 36; // Bottom X-axis gutter when labels fit horizontally
const PAD_BOTTOM_ROTATED = 68; // Expanded bottom gutter when category labels rotate -35deg
const BAND_PADDING_INNER = 0.24; // Bar group spacing ratio
const BAND_PADDING_OUTER = 0.14; // Outer edge spacing ratio
const SUB_BAR_PADDING = 0.08; // Gap between grouped bars inside a category band
const BAR_CORNER_RADIUS = 3; // Subtle rounded top corners on vertical bars
const POINT_RADIUS = 4.5; // Data point circle radius on line/area/combo charts
const SCATTER_RADIUS = 5.5; // Data point circle radius on scatter plots
const PIE_PADDING_PX = 24; // Outer margin around pie/donut radius
const DONUT_INNER_RATIO = 0.58; // Inner cutout ratio relative to outer radius
const MIN_SLICE_LABEL_PCT = 7; // Minimum slice percentage before printing an inline percent label
const MAX_LABEL_CHARS = 16; // Maximum category label characters before ellipsis truncation
const AVG_CHAR_WIDTH_PX = 6.8; // Estimated glyph advance width at 11px axis font size
const ROTATE_DEG = -35; // Slant angle for dense/long category tick labels
const Y_TICK_COUNT = 5; // Target number of horizontal gridlines and Y-axis ticks
const MILLION_THRESHOLD = 1_000_000; // Compact suffix threshold for millions (M)
const THOUSAND_THRESHOLD = 1_000; // Compact suffix threshold for thousands (K)
const TOOLTIP_OFFSET_PX = 14; // Cursor offset keeping tooltip clear of hovered mark

const DEFAULT_SERIES_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-color-accent-purple, var(--mj-brand-primary))',
  'var(--mj-color-accent-teal, var(--mj-status-info))',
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

  constructor(options: MJChartControllerOptions = {}) {
    super(DEFAULT_CHART_CONFIG, options);
    this.chartVariant = options.ChartVariant ?? this.deriveVariantFromConfig(this.config);
    this.hiddenSeries = new Set(this.config.hiddenSeries ?? []);
    this.MountIfProvided(options.Container);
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
  public SelectPoint(category: string, seriesName: string, value: number | null): boolean {
    if (this.destroyed) return false;
    const before = new BeforeChartPointSelectEventArgs(this, category, seriesName, value);
    if (!this.EmitBefore('BeforeChartPointSelect', before)) return false;
    this.EmitAfter('AfterChartPointSelect', new AfterChartPointSelectEventArgs(this, category, seriesName, value));
    this.Announce(`Selected ${seriesName} at ${category}: ${value ?? 'no value'}.`);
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
    const seriesList = projection.Series.map((s) => s.Name).join(', ');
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
    const { width, height } = this.measureDimensions(content);

    const resolvedConfig = this.applyVariantToConfig(this.chartVariant, this.config);
    const projection = ChartSeriesEngine.Build(
      records,
      {
        ChartType: resolvedConfig.chartType ?? 'bar',
        CategoryField: resolvedConfig.categoryField ?? 'Category',
        ValueField: resolvedConfig.valueField,
        SecondaryValueField: resolvedConfig.secondaryValueField,
        SecondaryOp: resolvedConfig.secondaryOp,
        SecondarySeriesLabel: resolvedConfig.secondarySeriesLabel,
        SeriesField: resolvedConfig.seriesField,
        Op: resolvedConfig.op,
        DateBucket: resolvedConfig.dateBucket,
        SortBy: resolvedConfig.sortBy,
        MaxCategories: resolvedConfig.maxCategories ?? undefined,
        GroupOverflowLabel: resolvedConfig.groupOverflowLabel,
        HiddenSeries: Array.from(this.hiddenSeries),
        ComputeTrendline: Boolean(resolvedConfig.showTrendline),
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
    this.lastProjection = projection;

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
      plotHost.style.minHeight = `${explicitHeight}px`;
      plotHost.style.flex = '0 0 auto';
    }
    this.plotHostElement = plotHost;

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-chart-svg',
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: this.hasPointClickAction() ? 'group' : 'img',
      'aria-label': `${this.ariaLabel} (${this.chartVariant} chart)`,
    });
    svg.appendChild(CreateSvgElement(doc, 'title', undefined, `${this.ariaLabel} (${this.chartVariant})`));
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
    const focusMarks: Array<HTMLElement | SVGElement> = [];
    this.drawChartVariant(svg, projection, width, height, focusMarks);
    this.currentFocusMarks = focusMarks;
    this.syncMarkFocusability();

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
      wrap.appendChild(this.renderLegend(doc, projection));
    }

    const headers = ['Category', ...projection.Series.map((s) => s.Name)];
    const rows = projection.Categories.map((cat, idx) => [
      cat,
      ...projection.Series.map((s) => {
        const v = s.Data[idx];
        return v === null || v === undefined ? '—' : String(v);
      }),
    ]);

    const zoomInBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-label': 'Zoom in chart',
      'data-mj-chart-zoom-in': 'true',
    }, 'Zoom in');
    this.Listen(zoomInBtn, 'click', () => this.ZoomIn());

    const zoomOutBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-label': 'Zoom out chart',
      'data-mj-chart-zoom-out': 'true',
    }, 'Zoom out');
    this.Listen(zoomOutBtn, 'click', () => this.ZoomOut());

    const resetBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-label': 'Reset chart zoom',
      'data-mj-chart-zoom-reset': 'true',
    }, 'Reset');
    this.Listen(resetBtn, 'click', () => this.ResetViewport());

    this.RenderVisualA11yHost(doc, content, {
      SummaryText: this.buildChartSummary(projection),
      TableCaption: `${this.ariaLabel} data table`,
      Headers: headers,
      Rows: rows,
      ExtraActions: [zoomInBtn, zoomOutBtn, resetBtn],
      RenderVisual: (visualHost) => {
        visualHost.appendChild(wrap);
      },
    });
  }

  private drawChartVariant(
    svgEl: SVGSVGElement,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const svg = d3.select(svgEl);
    switch (this.chartVariant) {
      case 'pie':
      case 'donut':
        this.drawPieOrDonut(svg, projection, width, height, this.chartVariant === 'donut', focusMarks);
        return;
      case 'scatter':
        this.drawScatter(svg, projection, width, height, focusMarks);
        return;
      case 'horizontal-bar':
        this.drawHorizontalBars(svg, projection, width, height, focusMarks);
        return;
      case 'stacked-bar':
        this.drawVerticalBars(svg, projection, width, height, true, focusMarks);
        return;
      case 'line':
      case 'area':
        this.drawLineOrArea(svg, projection, width, height, this.chartVariant === 'area', focusMarks);
        return;
      case 'combo':
        this.drawCombo(svg, projection, width, height, focusMarks);
        return;
      case 'bar':
        this.drawVerticalBars(svg, projection, width, height, false, focusMarks);
        return;
    }
  }

  private drawVerticalBars(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    stacked: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const categories = projection.Categories;
    const barSeries = projection.Series.filter((s) => s.SeriesRenderType !== 'line');
    if (categories.length === 0 || barSeries.length === 0) return;

    const shouldRotate = this.shouldRotateCategoryLabels(categories, width - PAD_LEFT_CARTESIAN - PAD_RIGHT);
    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: PAD_RIGHT,
      Bottom: shouldRotate ? PAD_BOTTOM_ROTATED : PAD_BOTTOM_FLAT,
      Left: PAD_LEFT_CARTESIAN,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    const xScale = d3
      .scaleBand<string>()
      .domain(categories)
      .range([0, plotW])
      .paddingInner(BAND_PADDING_INNER)
      .paddingOuter(BAND_PADDING_OUTER);

    const maxVal = this.computeMaxValue(barSeries, stacked);
    const yScale = d3.scaleLinear().domain([0, maxVal]).nice(Y_TICK_COUNT).range([plotH, 0]);

    this.renderHorizontalGrid(g, yScale, plotW);
    this.renderYAxis(g, yScale);
    this.renderCategoryXAxis(g, xScale, plotH, shouldRotate);

    const subScale = d3
      .scaleBand<string>()
      .domain(barSeries.map((s) => s.Name))
      .range([0, xScale.bandwidth()])
      .padding(SUB_BAR_PADDING);

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);

    categories.forEach((cat, cIdx) => {
      const bandX = xScale(cat) ?? 0;
      let stackAccumulator = 0;

      barSeries.forEach((series, sIdx) => {
        const rawVal = series.Data[cIdx] ?? 0;
        const val = Math.max(0, rawVal);
        const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[0]!;
        const x = stacked ? bandX : bandX + (subScale(series.Name) ?? 0);
        const barW = Math.max(2, stacked ? xScale.bandwidth() : subScale.bandwidth());
        const y0 = yScale(stacked ? stackAccumulator : 0);
        const y1 = yScale(stacked ? stackAccumulator + val : val);
        if (stacked) stackAccumulator += val;
        const barH = Math.max(0, y0 - y1);

        const rectSel = g
          .append('rect')
          .attr('class', 'mj-chart-mark mj-chart-bar')
          .attr('x', x.toFixed(2))
          .attr('y', y1.toFixed(2))
          .attr('width', barW.toFixed(2))
          .attr('height', barH.toFixed(2))
          .attr('rx', stacked ? '1' : String(BAR_CORNER_RADIUS))
          .attr('fill', color)
          .attr('data-category', cat)
          .attr('data-series', series.Name)
          .attr('role', 'button')
          .attr('aria-label', `${series.Name}, ${cat}: ${this.formatCompactNumber(rawVal)}`);

        if (barSeries.length > 1) {
          g.append('rect')
            .attr('class', 'mj-chart-pattern-overlay')
            .attr('x', x.toFixed(2))
            .attr('y', y1.toFixed(2))
            .attr('width', barW.toFixed(2))
            .attr('height', barH.toFixed(2))
            .attr('rx', stacked ? '1' : String(BAR_CORNER_RADIUS))
            .attr('fill', `url(#${this.patternPrefix}-${sIdx % 4})`)
            .attr('pointer-events', 'none')
            .attr('aria-hidden', 'true');
        }

        const node = rectSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, cat, series.Name, rawVal, [
            { Label: series.Name, ValueText: this.formatNumber(rawVal), Color: color, Active: true },
          ]);
        }
      });
    });
  }

  private drawHorizontalBars(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const categories = projection.Categories;
    const barSeries = projection.Series;
    if (categories.length === 0 || barSeries.length === 0) return;

    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: PAD_RIGHT + 16,
      Bottom: PAD_BOTTOM_FLAT,
      Left: PAD_LEFT_HORIZONTAL,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    const yScale = d3
      .scaleBand<string>()
      .domain(categories)
      .range([0, plotH])
      .paddingInner(BAND_PADDING_INNER)
      .paddingOuter(BAND_PADDING_OUTER);

    const maxVal = this.computeMaxValue(barSeries, false);
    const xScale = d3.scaleLinear().domain([0, maxVal]).nice(Y_TICK_COUNT).range([0, plotW]);

    g.append('g')
      .attr('class', 'mj-chart-grid')
      .attr('aria-hidden', 'true')
      .call(
        d3
          .axisBottom(xScale)
          .ticks(Y_TICK_COUNT)
          .tickSize(plotH)
          .tickFormat(() => ''),
      );

    g.append('g')
      .attr('class', 'mj-chart-axis')
      .attr('transform', `translate(0,${plotH})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(Y_TICK_COUNT)
          .tickFormat((d) => this.formatCompactNumber(Number(d))),
      );

    const yAxisG = g.append('g').attr('class', 'mj-chart-axis').call(d3.axisLeft(yScale).tickSizeOuter(0));
    yAxisG.selectAll<SVGTextElement, string>('text').each((datum, idx, nodes) => {
      const textEl = nodes[idx];
      if (!textEl) return;
      textEl.textContent = this.truncateLabel(String(datum), MAX_LABEL_CHARS);
    });

    const subScale = d3
      .scaleBand<string>()
      .domain(barSeries.map((s) => s.Name))
      .range([0, yScale.bandwidth()])
      .padding(SUB_BAR_PADDING);
    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);

    categories.forEach((cat, cIdx) => {
      const bandY = yScale(cat) ?? 0;
      barSeries.forEach((series) => {
        const rawVal = series.Data[cIdx] ?? 0;
        const val = Math.max(0, rawVal);
        const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[0]!;
        const barW = Math.max(1, xScale(val));
        const barY = bandY + (subScale(series.Name) ?? 0);
        const barH = Math.max(2, subScale.bandwidth());

        const rectSel = g
          .append('rect')
          .attr('class', 'mj-chart-mark mj-chart-bar')
          .attr('x', '0')
          .attr('y', barY.toFixed(2))
          .attr('width', barW.toFixed(2))
          .attr('height', barH.toFixed(2))
          .attr('rx', String(BAR_CORNER_RADIUS))
          .attr('fill', color)
          .attr('data-category', cat)
          .attr('data-series', series.Name)
          .attr('role', 'button')
          .attr('aria-label', `${series.Name}, ${cat}: ${this.formatCompactNumber(rawVal)}`);

        const node = rectSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, cat, series.Name, rawVal, [
            { Label: series.Name, ValueText: this.formatNumber(rawVal), Color: color, Active: true },
          ]);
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

    const shouldRotate = this.shouldRotateCategoryLabels(categories, width - PAD_LEFT_CARTESIAN - PAD_RIGHT);
    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: PAD_RIGHT,
      Bottom: shouldRotate ? PAD_BOTTOM_ROTATED : PAD_BOTTOM_FLAT,
      Left: PAD_LEFT_CARTESIAN,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    const xScale = d3.scalePoint<string>().domain(categories).range([0, plotW]).padding(0.25);
    const maxVal = this.computeMaxValue(seriesList, false);
    const yScale = d3.scaleLinear().domain([0, maxVal]).nice(Y_TICK_COUNT).range([plotH, 0]);

    this.renderHorizontalGrid(g, yScale, plotW);
    this.renderYAxis(g, yScale);
    this.renderPointXAxis(g, xScale, plotH, shouldRotate);

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);

    seriesList.forEach((series) => {
      const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[0]!;
      const pts = categories.map((cat, idx) => ({
        Cat: cat,
        Val: series.Data[idx] ?? 0,
        X: xScale(cat) ?? 0,
        Y: yScale(Math.max(0, series.Data[idx] ?? 0)),
      }));

      if (isArea && pts.length > 0) {
        const areaGen = d3
          .area<{ X: number; Y: number }>()
          .x((d) => d.X)
          .y0(plotH)
          .y1((d) => d.Y)
          .curve(d3.curveMonotoneX);
        const areaPath = areaGen(pts);
        if (areaPath) {
          g.append('path').attr('class', 'mj-chart-area-fill').attr('d', areaPath).attr('fill', color);
        }
      }

      const lineGen = d3
        .line<{ X: number; Y: number }>()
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

      pts.forEach((p) => {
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
          .attr('aria-label', `${series.Name}, ${p.Cat}: ${this.formatCompactNumber(p.Val)}`);

        const node = dotSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, p.Cat, series.Name, p.Val, [
            { Label: series.Name, ValueText: this.formatNumber(p.Val), Color: color, Active: true },
          ]);
        }
      });
    });
  }

  private drawCombo(
    svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    projection: ChartProjection,
    width: number,
    height: number,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const categories = projection.Categories;
    const barSeries = projection.Series.filter((s) => s.SeriesRenderType !== 'line');
    const lineSeries = projection.Series.filter((s) => s.SeriesRenderType === 'line');
    if (categories.length === 0) return;

    const shouldRotate = this.shouldRotateCategoryLabels(categories, width - PAD_LEFT_CARTESIAN - PAD_RIGHT_COMBO);
    const margins: ChartMargins = {
      Top: PAD_TOP,
      Right: lineSeries.length > 0 ? PAD_RIGHT_COMBO : PAD_RIGHT,
      Bottom: shouldRotate ? PAD_BOTTOM_ROTATED : PAD_BOTTOM_FLAT,
      Left: PAD_LEFT_CARTESIAN,
    };
    const plotW = Math.max(40, width - margins.Left - margins.Right);
    const plotH = Math.max(40, height - margins.Top - margins.Bottom);

    const g = svg.append('g').attr('transform', `translate(${margins.Left},${margins.Top})`);
    const xScale = d3
      .scaleBand<string>()
      .domain(categories)
      .range([0, plotW])
      .paddingInner(BAND_PADDING_INNER)
      .paddingOuter(BAND_PADDING_OUTER);

    const maxBar = this.computeMaxValue(barSeries.length > 0 ? barSeries : projection.Series, false);
    const yLeft = d3.scaleLinear().domain([0, maxBar]).nice(Y_TICK_COUNT).range([plotH, 0]);

    const maxLine = this.computeMaxValue(lineSeries.length > 0 ? lineSeries : barSeries, false);
    const yRight = d3.scaleLinear().domain([0, maxLine]).nice(Y_TICK_COUNT).range([plotH, 0]);

    this.renderHorizontalGrid(g, yLeft, plotW);
    this.renderYAxis(g, yLeft);
    if (lineSeries.length > 0) {
      g.append('g')
        .attr('class', 'mj-chart-axis')
        .attr('transform', `translate(${plotW},0)`)
        .call(
          d3
            .axisRight(yRight)
            .ticks(Y_TICK_COUNT)
            .tickFormat((d) => this.formatCompactNumber(Number(d))),
        );
    }
    this.renderCategoryXAxis(g, xScale, plotH, shouldRotate);

    const seriesColorMap = this.buildSeriesColorMap(projection.AllSeriesNames);
    const subScale = d3
      .scaleBand<string>()
      .domain(barSeries.map((s) => s.Name))
      .range([0, xScale.bandwidth()])
      .padding(SUB_BAR_PADDING);

    categories.forEach((cat, cIdx) => {
      const bandX = xScale(cat) ?? 0;
      barSeries.forEach((series) => {
        const rawVal = series.Data[cIdx] ?? 0;
        const val = Math.max(0, rawVal);
        const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[0]!;
        const x = bandX + (subScale(series.Name) ?? 0);
        const barW = Math.max(2, subScale.bandwidth());
        const y1 = yLeft(val);
        const barH = Math.max(0, plotH - y1);

        const rectSel = g
          .append('rect')
          .attr('class', 'mj-chart-mark mj-chart-bar')
          .attr('x', x.toFixed(2))
          .attr('y', y1.toFixed(2))
          .attr('width', barW.toFixed(2))
          .attr('height', barH.toFixed(2))
          .attr('rx', String(BAR_CORNER_RADIUS))
          .attr('fill', color)
          .attr('data-category', cat)
          .attr('data-series', series.Name)
          .attr('role', 'button')
          .attr('aria-label', `${series.Name}, ${cat}: ${this.formatCompactNumber(rawVal)}`);

        const node = rectSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, cat, series.Name, rawVal, [
            { Label: series.Name, ValueText: this.formatNumber(rawVal), Color: color, Active: true },
          ]);
        }
      });
    });

    lineSeries.forEach((series) => {
      const color = seriesColorMap.get(series.Name) ?? DEFAULT_SERIES_TOKENS[1]!;
      const pts = categories.map((cat, idx) => ({
        Cat: cat,
        Val: series.Data[idx] ?? 0,
        X: (xScale(cat) ?? 0) + xScale.bandwidth() / 2,
        Y: yRight(Math.max(0, series.Data[idx] ?? 0)),
      }));

      const lineGen = d3
        .line<{ X: number; Y: number }>()
        .x((d) => d.X)
        .y((d) => d.Y)
        .curve(d3.curveMonotoneX);
      const pathData = lineGen(pts);
      if (pathData) {
        g.append('path')
          .attr('class', 'mj-chart-combo-line')
          .attr('d', pathData)
          .attr('stroke', color)
          .attr('data-series', series.Name);
      }

      pts.forEach((p) => {
        const dotSel = g
          .append('circle')
          .attr('class', 'mj-chart-mark mj-chart-combo-dot')
          .attr('cx', p.X.toFixed(2))
          .attr('cy', p.Y.toFixed(2))
          .attr('r', String(POINT_RADIUS))
          .attr('stroke', color)
          .attr('data-point-mark', 'true')
          .attr('data-category', p.Cat)
          .attr('data-series', series.Name)
          .attr('role', 'button')
          .attr('aria-label', `${series.Name}, ${p.Cat}: ${this.formatCompactNumber(p.Val)}`);

        const node = dotSel.node();
        if (node) {
          this.bindInteractiveMark(node, focusMarks, p.Cat, series.Name, p.Val, [
            { Label: series.Name, ValueText: this.formatNumber(p.Val), Color: color, Active: true },
          ]);
        }
      });
    });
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
      const color = DEFAULT_SERIES_TOKENS[datum.data.Index % DEFAULT_SERIES_TOKENS.length]!;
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
          `${datum.data.Category}: ${this.formatCompactNumber(datum.data.Value)} (${pct.toFixed(1)}%)`,
        );

      const node = pathSel.node();
      if (node) {
        this.bindInteractiveMark(node, focusMarks, datum.data.Category, seriesName, datum.data.Value, [
          {
            Label: seriesName,
            ValueText: `${this.formatNumber(datum.data.Value)} (${pct.toFixed(1)}%)`,
            Color: color,
            Active: true,
          },
        ]);
      }

      if (pct >= MIN_SLICE_LABEL_PCT) {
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
        .text(this.formatCompactNumber(total));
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
          .tickFormat((d) => this.formatCompactNumber(Number(d))),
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
          `(${this.formatNumber(p.X)}, ${this.formatNumber(p.Y)})`,
          p.Series,
          p.Y,
          [{ Label: p.Series, ValueText: `Y = ${this.formatNumber(p.Y)}`, Color: color, Active: true }],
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
          .tickFormat((d) => this.formatCompactNumber(Number(d))),
      );
  }

  private renderCategoryXAxis(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    xScale: d3.ScaleBand<string>,
    plotH: number,
    rotate: boolean,
  ): void {
    const axisG = g
      .append('g')
      .attr('class', 'mj-chart-axis')
      .attr('transform', `translate(0,${plotH})`)
      .call(d3.axisBottom(xScale).tickSizeOuter(0));
    this.styleCategoryTickLabels(axisG, rotate);
  }

  private renderPointXAxis(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    xScale: d3.ScalePoint<string>,
    plotH: number,
    rotate: boolean,
  ): void {
    const axisG = g
      .append('g')
      .attr('class', 'mj-chart-axis')
      .attr('transform', `translate(0,${plotH})`)
      .call(d3.axisBottom(xScale).tickSizeOuter(0));
    this.styleCategoryTickLabels(axisG, rotate);
  }

  private styleCategoryTickLabels(
    axisG: d3.Selection<SVGGElement, unknown, null, undefined>,
    rotate: boolean,
  ): void {
    axisG.selectAll<SVGTextElement, string>('text').each((datum, idx, nodes) => {
      const textEl = nodes[idx];
      if (!textEl) return;
      textEl.textContent = this.truncateLabel(String(datum), MAX_LABEL_CHARS);
      if (rotate) {
        textEl.setAttribute('transform', `rotate(${ROTATE_DEG})`);
        textEl.setAttribute('text-anchor', 'end');
        textEl.setAttribute('dx', '-0.5em');
        textEl.setAttribute('dy', '0.15em');
      }
    });
  }

  private bindInteractiveMark(
    mark: SVGElement,
    focusMarks: Array<HTMLElement | SVGElement>,
    category: string,
    seriesName: string,
    value: number | null,
    tooltipRows: readonly TooltipRow[],
  ): void {
    mark.setAttribute('data-mj-roving-group', 'chart-marks');
    this.Listen(mark, 'click', () => this.SelectPoint(category, seriesName, value));
    this.Listen(mark, 'mouseenter', (ev) => this.showTooltip(category, tooltipRows, ev as MouseEvent));
    this.Listen(mark, 'mousemove', (ev) => this.positionTooltip(ev as MouseEvent));
    this.Listen(mark, 'mouseleave', () => this.scheduleTooltipHide());
    this.Listen(mark, 'keydown', (ev) => {
      if (!this.keyboardNavigation) return;
      const ke = ev as KeyboardEvent;
      const pos = focusMarks.indexOf(mark);
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        this.SelectPoint(category, seriesName, value);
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
      const tt = this.tooltipElement;
      if (!tt) return;
      const doc = tt.ownerDocument;
      tt.textContent = '';
      tt.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-chart-tooltip-title' }, category));
      const rowEl = CreateHtmlElement(doc, 'div', { class: 'mj-chart-tooltip-row mj-chart-tooltip-row-active' });
      rowEl.appendChild(CreateHtmlElement(doc, 'span', undefined, seriesName));
      rowEl.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-chart-tooltip-value' }, value === null ? '0' : this.formatCompactNumber(value)));
      tt.appendChild(rowEl);
      tt.classList.add('visible');
      tt.setAttribute('aria-hidden', 'false');
    });
    this.Listen(mark, 'blur', () => {
      this.hideTooltip();
    });
    focusMarks.push(mark);
  }

  private showTooltip(title: string, rows: readonly TooltipRow[], ev: MouseEvent): void {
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

  private positionTooltip(ev: MouseEvent): void {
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
    tt.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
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
    const seriesSymbols = ['●', '■', '▲', '◆', '✚', '★'];

    // Pie & Donut charts map colors to category slices, not a single "Value" series.
    if (this.chartVariant === 'pie' || this.chartVariant === 'donut') {
      const seriesName = projection.Series[0]?.Name ?? 'Value';
      projection.Categories.forEach((category, idx) => {
        const color = DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length]!;
        const value = projection.Series[0]?.Data[idx] ?? null;
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-chart-legend-btn',
          'data-category-legend': category,
          'aria-label': `${category}${typeof value === 'number' ? `: ${this.formatCompactNumber(value)}` : ''}`,
        });
        const swatch = CreateHtmlElement(doc, 'span', {
          class: 'mj-chart-swatch',
          'aria-hidden': 'true',
        });
        swatch.style.backgroundColor = color;
        btn.appendChild(swatch);
        btn.appendChild(CreateHtmlElement(doc, 'span', undefined, category));

        this.Listen(btn, 'click', () => this.SelectPoint(category, seriesName, value));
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
      const symbol = seriesSymbols[sIdx % seriesSymbols.length]!;
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-chart-legend-btn${hidden ? ' mj-chart-legend-btn-muted' : ''}`,
        'aria-pressed': String(!hidden),
        'data-series-toggle': name,
      });
      const swatch = CreateHtmlElement(doc, 'span', {
        class: `mj-chart-swatch${isLineStyle ? ' mj-chart-swatch-line' : ''}`,
        'aria-hidden': 'true',
      });
      swatch.style.backgroundColor = color;
      btn.appendChild(swatch);
      btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-chart-legend-symbol', 'aria-hidden': 'true' }, symbol));
      btn.appendChild(CreateHtmlElement(doc, 'span', undefined, name));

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
    SetRovingTabIndex(buttons, 0);
    return legend;
  }

  private renderAccessibleTable(doc: Document, projection: ChartProjection): HTMLTableElement {
    const headers = ['Category', ...projection.Series.map((s) => s.Name)];
    const rows = projection.Categories.map((cat, idx) => [
      cat,
      ...projection.Series.map((s) => String(s.Data[idx] ?? 0)),
    ]);
    return BuildAccessibleDataTable(doc, `${this.ariaLabel} data table`, headers, rows);
  }

  private resolveConfiguredHeight(): number | null {
    const h = this.config.height;
    return typeof h === 'number' && Number.isFinite(h) && h >= MIN_CHART_HEIGHT ? Math.round(h) : null;
  }

  private resolveLegendReservePx(): number {
    const legendPos = this.config.legendPosition ?? 'bottom';
    return legendPos === 'bottom'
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
      const nextH = explicitH ?? Math.max(MIN_CHART_HEIGHT, availableH > 0 ? availableH : DEFAULT_HEIGHT);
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
    return { width, height };
  }

  private shouldRotateCategoryLabels(categories: readonly string[], plotWidth: number): boolean {
    if (categories.length <= 1) return false;
    const slotWidth = plotWidth / categories.length;
    const longest = categories.reduce((max, c) => Math.max(max, Math.min(c.length, MAX_LABEL_CHARS)), 0);
    return longest * AVG_CHAR_WIDTH_PX > slotWidth * 0.92;
  }

  private truncateLabel(label: string, maxChars: number): string {
    if (label.length <= maxChars) return label;
    return `${label.slice(0, Math.max(1, maxChars - 1))}…`;
  }

  private formatCompactNumber(value: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    if (abs >= MILLION_THRESHOLD) {
      return `${(value / MILLION_THRESHOLD).toFixed(abs >= 10 * MILLION_THRESHOLD ? 0 : 1)}M`;
    }
    if (abs >= THOUSAND_THRESHOLD) {
      return `${(value / THOUSAND_THRESHOLD).toFixed(abs >= 10 * THOUSAND_THRESHOLD ? 0 : 1)}K`;
    }
    if (Number.isInteger(value)) return value.toLocaleString();
    return Number(value.toFixed(2)).toLocaleString();
  }

  private formatNumber(value: number): string {
    if (!Number.isFinite(value)) return '0';
    return Number.isInteger(value) ? value.toLocaleString() : Number(value.toFixed(2)).toLocaleString();
  }

  private buildSeriesColorMap(seriesNames: readonly string[]): Map<string, string> {
    const map = new Map<string, string>();
    seriesNames.forEach((name, idx) => {
      map.set(name, DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length]!);
    });
    return map;
  }

  private computeMaxValue(seriesList: readonly Pick<ChartDataSeries, 'Data'>[], stacked: boolean): number {
    let maxVal = 1;
    if (stacked) {
      const len = seriesList[0]?.Data.length ?? 0;
      for (let i = 0; i < len; i++) {
        const total = seriesList.reduce((acc, s) => acc + Math.max(0, s.Data[i] ?? 0), 0);
        if (total > maxVal) maxVal = total;
      }
      return maxVal;
    }
    for (const s of seriesList) {
      for (const v of s.Data) {
        if (typeof v === 'number' && v > maxVal) maxVal = v;
      }
    }
    return maxVal;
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
        return { ...config, chartType: 'bar', stacked: true, orientation: 'vertical' };
      case 'horizontal-bar':
        return { ...config, chartType: 'bar', stacked: false, orientation: 'horizontal' };
      default:
        return { ...config, chartType: variant, stacked: false, orientation: 'vertical' };
    }
  }
}
