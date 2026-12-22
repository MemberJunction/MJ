/**
 * Pure L1 Vanilla DOM Chart Controller (`MJChartController`).
 * Wraps L0 `ChartSeriesEngine` rendering all **9 chart variants**:
 * `bar`, `stacked-bar`, `horizontal-bar`, `line`, `area`, `pie`, `donut`, `combo`, `scatter`
 * (with OLS regression trendline).
 *
 * Includes interactive SVG marks, legend series toggles (`BeforeSeriesToggle` / `AfterSeriesToggle`),
 * keyboard point selection, and a mandatory screen-reader `<table>` fallback!
 */

import { ChartSeriesEngine, type ChartProjection } from '../engines/chart-series.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ChartViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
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
export interface ChartControllerState extends BaseDisplayControllerState<ChartViewConfigSpec> {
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
export interface MJChartControllerOptions extends BaseDisplayControllerOptions<ChartViewConfigSpec> {
  ChartVariant?: ChartVariant;
}

const CHART_VIEWPORT_WIDTH = 640; // Default SVG viewBox width
const CHART_VIEWPORT_HEIGHT = 320; // Default SVG viewBox height
const CHART_PAD_LEFT = 56; // Y-axis label gutter
const CHART_PAD_BOTTOM = 40; // X-axis label gutter
const CHART_PAD_TOP = 24; // Top headroom for data labels
const CHART_PAD_RIGHT = 24; // Right plot margin
const PIE_RADIUS = 104; // Outer pie/donut radius in viewBox units
const DONUT_INNER_RADIUS = 56; // Inner donut cutout radius
const DEFAULT_SERIES_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
];

const DEFAULT_CHART_CONFIG: ChartViewConfigSpec = {
  chartType: 'bar',
  categoryField: 'Category',
  op: 'count',
  legendPosition: 'bottom',
  showTrendline: true,
};

/** Pure L1 vanilla DOM Chart controller supporting all 9 chart variants. */
export class MJChartController extends BaseDisplayController<
  ChartViewConfigSpec,
  ChartControllerState,
  ChartEventMap
> {
  public readonly Modality = 'Chart';
  private chartVariant: ChartVariant;
  private hiddenSeries: Set<string>;
  private lastProjection: ChartProjection | null = null;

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
    this.EmitAfter('AfterSeriesToggle', new AfterSeriesToggleEventArgs(this, seriesName, nextHidden, Array.from(this.hiddenSeries)));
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

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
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

    const wrap = CreateHtmlElement(doc, 'div', {
      'data-mj-chart': 'true',
      'data-chart-variant': this.chartVariant,
    });

    if (projection.RestrictedByFls) {
      wrap.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert' }, 'Chart fields are restricted.'));
      content.appendChild(wrap);
      return;
    }

    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: `0 0 ${CHART_VIEWPORT_WIDTH} ${CHART_VIEWPORT_HEIGHT}`,
      role: 'img',
      'aria-label': `${this.ariaLabel} (${this.chartVariant} chart)`,
    });
    svg.appendChild(CreateSvgElement(doc, 'title', undefined, `${this.ariaLabel} (${this.chartVariant})`));
    svg.appendChild(CreateSvgElement(doc, 'desc', undefined, `${projection.TotalRecords} records across ${projection.Categories.length} categories.`));

    const focusMarks: Array<HTMLElement | SVGElement> = [];
    this.drawChartVariant(doc, svg, projection, focusMarks);
    SetRovingTabIndex(focusMarks, 0);
    wrap.appendChild(svg);

    if (projection.AllSeriesNames.length > 0 && this.config.legendPosition !== 'hidden') {
      wrap.appendChild(this.renderLegend(doc, projection.AllSeriesNames));
    }

    wrap.appendChild(this.renderAccessibleTable(doc, projection));
    content.appendChild(wrap);
  }

  private drawChartVariant(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    switch (this.chartVariant) {
      case 'pie':
      case 'donut':
        this.drawPieOrDonut(doc, svg, projection, this.chartVariant === 'donut', focusMarks);
        return;
      case 'scatter':
        this.drawScatter(doc, svg, projection, focusMarks);
        return;
      case 'line':
      case 'area':
        this.drawLineOrArea(doc, svg, projection, this.chartVariant === 'area', false, focusMarks);
        return;
      case 'horizontal-bar':
        this.drawHorizontalBars(doc, svg, projection, focusMarks);
        return;
      case 'stacked-bar':
        this.drawBars(doc, svg, projection, true, focusMarks);
        return;
      case 'combo':
        this.drawBars(doc, svg, projection, false, focusMarks);
        this.drawLineOrArea(doc, svg, projection, false, true, focusMarks);
        return;
      case 'bar':
        this.drawBars(doc, svg, projection, false, focusMarks);
        return;
    }
  }

  private bindInteractiveMark(
    mark: SVGElement,
    focusMarks: Array<HTMLElement | SVGElement>,
    category: string,
    seriesName: string,
    value: number | null,
  ): void {
    mark.setAttribute('data-mj-roving-group', 'chart-marks');
    this.Listen(mark, 'click', () => this.SelectPoint(category, seriesName, value));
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
        (focusMarks[focusMarks.length - 1] as HTMLElement | undefined)?.focus?.();
      }
    });
    focusMarks.push(mark);
  }

  private drawBars(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    stacked: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const plotW = CHART_VIEWPORT_WIDTH - CHART_PAD_LEFT - CHART_PAD_RIGHT;
    const plotH = CHART_VIEWPORT_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM;
    const catCount = Math.max(1, projection.Categories.length);
    const barSeries = projection.Series.filter((s) => s.SeriesRenderType !== 'line');
    const maxVal = this.computeMaxValue(barSeries, stacked);
    const slotW = plotW / catCount;

    projection.Categories.forEach((cat, cIdx) => {
      let stackTop = 0;
      const barW = stacked ? slotW * 0.6 : (slotW * 0.7) / Math.max(1, barSeries.length);
      barSeries.forEach((series, sIdx) => {
        const val = series.Data[cIdx] ?? 0;
        const h = (Math.max(0, val) / maxVal) * plotH;
        const x = stacked
          ? CHART_PAD_LEFT + cIdx * slotW + slotW * 0.2
          : CHART_PAD_LEFT + cIdx * slotW + slotW * 0.15 + sIdx * barW;
        const y = CHART_VIEWPORT_HEIGHT - CHART_PAD_BOTTOM - h - stackTop;
        if (stacked) stackTop += h;
        const rect = CreateSvgElement(doc, 'rect', {
          x: String(Number(x.toFixed(2))),
          y: String(Number(y.toFixed(2))),
          width: String(Number(Math.max(1, barW - 2).toFixed(2))),
          height: String(Number(h.toFixed(2))),
          fill: DEFAULT_SERIES_TOKENS[sIdx % DEFAULT_SERIES_TOKENS.length]!,
          'data-category': cat,
          'data-series': series.Name,
          role: 'button',
          'aria-label': `${series.Name}, ${cat}: ${val}`,
        });
        this.bindInteractiveMark(rect, focusMarks, cat, series.Name, val);
        svg.appendChild(rect);
      });
    });
  }

  private drawHorizontalBars(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const plotW = CHART_VIEWPORT_WIDTH - CHART_PAD_LEFT - CHART_PAD_RIGHT;
    const plotH = CHART_VIEWPORT_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM;
    const maxVal = this.computeMaxValue(projection.Series, false);
    const slotH = plotH / Math.max(1, projection.Categories.length);

    projection.Categories.forEach((cat, cIdx) => {
      const s = projection.Series[0];
      const val = s?.Data[cIdx] ?? 0;
      const w = (Math.max(0, val) / maxVal) * plotW;
      const seriesName = s?.Name ?? 'Value';
      const rect = CreateSvgElement(doc, 'rect', {
        x: String(CHART_PAD_LEFT),
        y: String(Number((CHART_PAD_TOP + cIdx * slotH + slotH * 0.2).toFixed(2))),
        width: String(Number(w.toFixed(2))),
        height: String(Number(Math.max(2, slotH * 0.6).toFixed(2))),
        fill: DEFAULT_SERIES_TOKENS[0]!,
        'data-category': cat,
        'data-series': seriesName,
        role: 'button',
        'aria-label': `${cat}: ${val}`,
      });
      this.bindInteractiveMark(rect, focusMarks, cat, seriesName, val);
      svg.appendChild(rect);
    });
  }

  private drawLineOrArea(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    isArea: boolean,
    secondaryOnly: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const plotW = CHART_VIEWPORT_WIDTH - CHART_PAD_LEFT - CHART_PAD_RIGHT;
    const plotH = CHART_VIEWPORT_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM;
    const list = secondaryOnly
      ? projection.Series.filter((s) => s.SeriesRenderType === 'line')
      : projection.Series;
    const maxVal = this.computeMaxValue(list, false);
    const stepX = projection.Categories.length > 1 ? plotW / (projection.Categories.length - 1) : 0;

    list.forEach((series, sIdx) => {
      const color = DEFAULT_SERIES_TOKENS[sIdx % DEFAULT_SERIES_TOKENS.length]!;
      const coords = projection.Categories.map((cat, idx) => {
        const val = series.Data[idx] ?? 0;
        const x = CHART_PAD_LEFT + idx * stepX;
        const y = CHART_VIEWPORT_HEIGHT - CHART_PAD_BOTTOM - (Math.max(0, val) / maxVal) * plotH;
        return { cat, val, x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
      });
      const pts = coords.map((c) => `${c.x},${c.y}`);
      if (isArea && pts.length > 0) {
        const baseY = CHART_VIEWPORT_HEIGHT - CHART_PAD_BOTTOM;
        const firstX = CHART_PAD_LEFT;
        const lastX = CHART_PAD_LEFT + Math.max(0, projection.Categories.length - 1) * stepX;
        svg.appendChild(CreateSvgElement(doc, 'polygon', {
          points: `${firstX},${baseY} ${pts.join(' ')} ${lastX},${baseY}`,
          fill: color,
          'fill-opacity': '0.2',
        }));
      }
      svg.appendChild(CreateSvgElement(doc, 'polyline', {
        points: pts.join(' '),
        fill: 'none',
        stroke: color,
        'stroke-width': '2',
        'data-series': series.Name,
      }));
      coords.forEach((c) => {
        const dot = CreateSvgElement(doc, 'circle', {
          cx: String(c.x),
          cy: String(c.y),
          r: '4',
          fill: color,
          'data-point-mark': 'true',
          'data-category': c.cat,
          'data-series': series.Name,
          role: 'button',
          'aria-label': `${series.Name}, ${c.cat}: ${c.val}`,
        });
        this.bindInteractiveMark(dot, focusMarks, c.cat, series.Name, c.val);
        svg.appendChild(dot);
      });
    });
  }

  private drawPieOrDonut(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    isDonut: boolean,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const cx = CHART_VIEWPORT_WIDTH / 2;
    const cy = CHART_VIEWPORT_HEIGHT / 2;
    const values = projection.Categories.map((_, i) => Math.max(0, projection.Series[0]?.Data[i] ?? 0));
    const total = Math.max(1e-9, values.reduce((a, b) => a + b, 0));
    const seriesName = projection.Series[0]?.Name ?? 'Value';
    let startAngle = -Math.PI / 2;

    values.forEach((val, idx) => {
      const cat = projection.Categories[idx] ?? '';
      const angle = (val / total) * Math.PI * 2;
      const endAngle = startAngle + angle;
      const x1 = cx + PIE_RADIUS * Math.cos(startAngle);
      const y1 = cy + PIE_RADIUS * Math.sin(startAngle);
      const x2 = cx + PIE_RADIUS * Math.cos(endAngle);
      const y2 = cy + PIE_RADIUS * Math.sin(endAngle);
      const largeArc = angle > Math.PI ? 1 : 0;
      const d = isDonut
        ? `M ${cx + DONUT_INNER_RADIUS * Math.cos(startAngle)} ${cy + DONUT_INNER_RADIUS * Math.sin(startAngle)} L ${x1} ${y1} A ${PIE_RADIUS} ${PIE_RADIUS} 0 ${largeArc} 1 ${x2} ${y2} L ${cx + DONUT_INNER_RADIUS * Math.cos(endAngle)} ${cy + DONUT_INNER_RADIUS * Math.sin(endAngle)} A ${DONUT_INNER_RADIUS} ${DONUT_INNER_RADIUS} 0 ${largeArc} 0 ${cx + DONUT_INNER_RADIUS * Math.cos(startAngle)} ${cy + DONUT_INNER_RADIUS * Math.sin(startAngle)} Z`
        : `M ${cx} ${cy} L ${x1} ${y1} A ${PIE_RADIUS} ${PIE_RADIUS} 0 ${largeArc} 1 ${x2} ${y2} Z`;
      const path = CreateSvgElement(doc, 'path', {
        d,
        fill: DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length]!,
        'data-category': cat,
        'data-series': seriesName,
        role: 'button',
        'aria-label': `${cat}: ${val}`,
      });
      this.bindInteractiveMark(path, focusMarks, cat, seriesName, val);
      svg.appendChild(path);
      startAngle = endAngle;
    });
  }

  private drawScatter(
    doc: Document,
    svg: SVGSVGElement,
    projection: ChartProjection,
    focusMarks: Array<HTMLElement | SVGElement>,
  ): void {
    const pts = projection.ScatterPoints ?? [];
    if (pts.length === 0) return;
    const plotW = CHART_VIEWPORT_WIDTH - CHART_PAD_LEFT - CHART_PAD_RIGHT;
    const plotH = CHART_VIEWPORT_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM;
    const minX = Math.min(...pts.map((p) => p.X));
    const maxX = Math.max(...pts.map((p) => p.X));
    const minY = Math.min(...pts.map((p) => p.Y));
    const maxY = Math.max(...pts.map((p) => p.Y));
    const mapX = (x: number) => CHART_PAD_LEFT + ((x - minX) / Math.max(1e-9, maxX - minX)) * plotW;
    const mapY = (y: number) => CHART_VIEWPORT_HEIGHT - CHART_PAD_BOTTOM - ((y - minY) / Math.max(1e-9, maxY - minY)) * plotH;

    pts.forEach((p, idx) => {
      const cat = String(p.X);
      const circle = CreateSvgElement(doc, 'circle', {
        cx: String(Number(mapX(p.X).toFixed(2))),
        cy: String(Number(mapY(p.Y).toFixed(2))),
        r: '5',
        fill: DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length]!,
        'data-scatter-point': String(idx),
        'data-category': cat,
        'data-series': p.Series,
        role: 'button',
        'aria-label': `${p.Series}: (${p.X}, ${p.Y})`,
      });
      this.bindInteractiveMark(circle, focusMarks, cat, p.Series, p.Y);
      svg.appendChild(circle);
    });
    if (projection.Trendline) {
      const t = projection.Trendline;
      svg.appendChild(CreateSvgElement(doc, 'line', {
        x1: String(Number(mapX(t.StartX).toFixed(2))),
        y1: String(Number(mapY(t.StartY).toFixed(2))),
        x2: String(Number(mapX(t.EndX).toFixed(2))),
        y2: String(Number(mapY(t.EndY).toFixed(2))),
        stroke: 'var(--mj-text-secondary)',
        'stroke-dasharray': '4 4',
        'data-mj-trendline': 'true',
      }));
    }
  }

  private renderLegend(doc: Document, seriesNames: readonly string[]): HTMLElement {
    const legend = CreateHtmlElement(doc, 'div', { role: 'group', 'aria-label': 'Chart legend', 'data-mj-chart-legend': 'true' });
    const buttons: HTMLButtonElement[] = [];
    seriesNames.forEach((name) => {
      const hidden = this.hiddenSeries.has(name);
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        'aria-pressed': String(!hidden),
        'data-series-toggle': name,
      }, name);
      this.Listen(btn, 'click', () => this.ToggleSeries(name));
      this.Listen(btn, 'keydown', (ev) => {
        const key = (ev as KeyboardEvent).key;
        const pos = buttons.indexOf(btn);
        if (key === 'ArrowRight') { ev.preventDefault(); MoveRovingFocus(buttons, pos, 1); }
        else if (key === 'ArrowLeft') { ev.preventDefault(); MoveRovingFocus(buttons, pos, -1); }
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

  private computeMaxValue(seriesList: readonly { Data: Array<number | null> }[], stacked: boolean): number {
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
