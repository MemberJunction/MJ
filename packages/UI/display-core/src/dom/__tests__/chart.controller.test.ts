// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Contrast, ThemeColor } from './theme-contrast.js';
import { MJChartController, type ChartControllerConfig, type MJChartControllerOptions } from '../chart.controller.js';

const combo: ChartControllerConfig = {
  chartType: 'combo', categoryField: 'Month', valueField: 'TotalGross', op: 'sum',
  secondaryValueField: 'AverageTicket', secondarySeriesLabel: 'Average ticket',
};
const months = Array.from({ length: 18 }, (_, index) => ({
  Month: `${2025 + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`,
  TotalGross: index === 11 ? 326_000 : 39_000,
  AverageTicket: index === 6 ? 368 : 181,
}));

const palette = [
  'var(--mj-chart-series-1, var(--mj-brand-primary))',
  'var(--mj-chart-series-2, var(--mj-status-warning))',
  'var(--mj-chart-series-3, var(--mj-status-success))',
  'var(--mj-chart-series-4, var(--mj-agent-accent-violet, var(--mj-viz-5)))',
  'var(--mj-chart-series-5, var(--mj-status-info))',
  'var(--mj-chart-series-6, var(--mj-status-error))',
  'var(--mj-chart-series-7, var(--mj-agent-accent-tertiary, var(--mj-viz-6)))',
];

let chart: MJChartController;
let host: HTMLDivElement;

function mount(options: MJChartControllerOptions = {}): void {
  host = document.body.appendChild(document.createElement('div'));
  chart = new MJChartController({ Container: host, AriaLabel: 'Monthly sales', Records: months, Config: combo, ...options });
}

function labels(selector: string): string[] {
  return Array.from(host.querySelectorAll(selector), (el) => el.textContent?.trim() ?? '');
}

function tooltip(selector: string, event: 'mouseenter' | 'focus'): string | null | undefined {
  const mark = host.querySelector(selector)!;
  mark.dispatchEvent(event === 'focus' ? new FocusEvent(event) : new MouseEvent(event));
  return host.querySelector('.mj-chart-tooltip.visible .mj-chart-tooltip-value')?.textContent;
}

/** Drive the real controller's observer, including remeasurement after a layout change in jsdom. */
function observeResize(): (width: number) => void {
  let resize: (width: number) => void;
  vi.stubGlobal('ResizeObserver', vi.fn(function (callback: ResizeObserverCallback) {
    const observer: ResizeObserver = {
      observe(target) {
        resize = (width) => {
          const contentRect = new DOMRect(0, 0, width, 400);
          target.getBoundingClientRect = () => contentRect;
          callback([{ target, contentRect, borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }], observer);
        };
      },
      disconnect: vi.fn(),
      unobserve: vi.fn(),
    };
    return observer;
  }));
  return (width) => resize(width);
}

function viewBoxWidth(): number {
  return Number(host.querySelector('.mj-chart-svg')!.getAttribute('viewBox')!.split(' ')[2]);
}

afterEach(() => {
  chart?.Destroy();
  host?.remove();
  vi.unstubAllGlobals();
});

describe('MJChartController semantic series and identity', () => {
  it.each(['light', 'dark'])('keeps semantic mark outlines and peak text legible in %s mode', (theme) => {
    mount();
    const color = ThemeColor(theme);
    const surface = color('--mj-bg-surface');
    const text = color('--mj-text-primary');
    expect(Contrast(color('--mj-text-secondary'), surface)).toBeGreaterThanOrEqual(4.5);
    for (const [selector, attribute, target] of [
      ['.mj-chart-bar', 'stroke', 3],
      ['.mj-chart-combo-outline', 'stroke', 3],
      ['.mj-chart-peak-callout text', 'fill', 4.5],
    ] as const) {
      const mix = host.querySelector(selector)!.getAttribute(attribute)!;
      const weight = Number(mix.match(/(\d+)%/)![1]) / 100;
      for (const token of palette) {
        const series = color(token.match(/, var\((--mj-[\w-]+)/)![1]!);
        const ink = text.map((v, i) => v + (series[i]! - v) * weight);
        expect(Contrast(ink, surface), token).toBeGreaterThanOrEqual(target);
      }
    }
  });

  it('exposes all seven overridable series colors and preserves their order when hiding a series', () => {
    mount({
      Records: palette.map((_, i) => ({ Group: 'Q1', Segment: String(i), Units: i + 1 })),
      Config: { chartType: 'bar', categoryField: 'Group', valueField: 'Units', seriesField: 'Segment', op: 'sum' },
    });
    const fills = () => Array.from(host.querySelectorAll('.mj-chart-bar'), (bar) => bar.getAttribute('fill'));
    expect(fills()).toEqual(palette);
    expect(host.querySelector('.mj-chart-swatch-pattern')).not.toBeNull();
    expect(host.querySelector('.mj-chart-pattern-overlay')).not.toBeNull();
    chart.ToggleSeries('0');
    expect(fills()).toEqual(palette.slice(1));
  });

  it('uses the second series color on the combo stroke and draws a matching halo underneath it', () => {
    mount();
    const line = host.querySelector('.mj-chart-combo-line')!;
    const halo = host.querySelector('.mj-chart-combo-halo')!;
    expect(host.querySelector('.mj-chart-bar')?.getAttribute('fill')).toBe(palette[0]);
    expect(host.querySelector('.mj-chart-bar')?.getAttribute('fill-opacity')).toBe('0.88');
    expect(host.querySelector('.mj-chart-bar[data-category="2025-12"]')?.getAttribute('fill-opacity')).toBe('1');
    expect(line.getAttribute('stroke')).toBe(palette[1]);
    expect(host.querySelector('.mj-chart-combo-dot')?.getAttribute('fill')).toBe(palette[1]);
    expect(halo.getAttribute('stroke')).toBe('var(--mj-display-bg, var(--mj-bg-surface))');
    expect(halo.getAttribute('d')).toBe(line.getAttribute('d'));
    expect(halo.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelectorAll('circle.mj-chart-combo-dot')).toHaveLength(18);
  });

  it('accepts valid token overrides for raw series and donut categories and falls back for invalid paint', () => {
    const brand = 'var(--mj-brand-kit-accent, var(--mj-brand-primary))';
    mount({ SeriesColors: new Map([['TotalGross', brand], ['Average ticket', 'url(#untrusted)'], ['2025-01', brand]]) });
    expect(host.querySelector('.mj-chart-bar')?.getAttribute('fill')).toBe(brand);
    expect(host.querySelector('.mj-chart-combo-line')?.getAttribute('stroke')).toBe(palette[1]);
    chart.ChartVariant = 'area';
    expect(host.querySelector('.mj-chart-area-fill')?.getAttribute('fill')).toBe(brand);
    chart.ChartVariant = 'donut';
    expect(host.querySelector('.mj-chart-slice[data-category="2025-01"]')?.getAttribute('fill')).toBe(brand);
  });

  it('humanizes only visual labels, retaining exact series identity on marks, toggles and events', () => {
    mount();
    const selected: string[] = [];
    const toggled: string[] = [];
    chart.On('AfterChartPointSelect', (ev) => selected.push(ev.SeriesName));
    chart.On('AfterSeriesToggle', (ev) => toggled.push(ev.SeriesName));
    expect(labels('.mj-chart-legend-btn')).toEqual(['Total Gross', 'Average ticket']);
    host.querySelector('.mj-chart-bar[data-series="TotalGross"]')!.dispatchEvent(new MouseEvent('click'));
    host.querySelector<HTMLButtonElement>('[data-series-toggle="TotalGross"]')!.click();
    expect(selected).toEqual(['TotalGross']);
    expect(toggled).toEqual(['TotalGross']);
    expect(chart.GetState().config.hiddenSeries).toEqual(['TotalGross']);
    expect(host.querySelector('.mj-chart-bar')).toBeNull();
    expect(host.querySelector('.mj-chart-combo-line')?.getAttribute('stroke')).toBe(palette[1]);
  });

  it('prefers friendly schema and config labels to inferred names', () => {
    mount({ Schema: {
      Name: 'Sales',
      Fields: [
        { Name: 'TotalGross', DisplayName: 'Gross receipts', DataType: 'number' },
        { Name: 'AverageTicket', DisplayName: 'Ticket', DataType: 'number' },
      ],
    } });
    expect(labels('.mj-chart-legend-btn')).toEqual(['Gross receipts', 'Average ticket']);
  });
});

describe('MJChartController axes, tooltips and annotations', () => {
  it('infers compact currency on both axes and presents the same values on hover, focus and peaks', () => {
    mount();
    const ticks = labels('.mj-chart-axis .tick text');
    expect(ticks).toEqual(expect.arrayContaining(['$0', '$100K', '$200K', '$100', '$200']));
    expect(ticks.filter((tick) => tick === '$0')).toHaveLength(2);
    expect(tooltip('.mj-chart-bar[data-category="2025-12"]', 'mouseenter')).toBe('$326K');
    expect(tooltip('.mj-chart-combo-dot[data-category="2025-07"]', 'focus')).toBe('$368');
    expect(labels('.mj-chart-peak-callout text').sort()).toEqual(['$326K', '$368']);
  });

  it('formats the two axes independently when percent and currency swap sides', () => {
    mount({
      Records: months.map((row) => ({ ...row, Ratio: 0.75 })),
      Config: { ...combo, secondaryValueField: 'Ratio', valueFormat: 'currency', secondaryValueFormat: 'percent' },
    });
    expect(labels('.mj-chart-axis .tick text')).toEqual(expect.arrayContaining(['$100K', '0%']));
    expect(tooltip('.mj-chart-combo-dot', 'mouseenter')).toBe('75%');
    chart.Config = { ...combo, valueField: 'Ratio', valueFormat: 'percent', secondaryValueFormat: 'currency' };
    expect(labels('.mj-chart-axis .tick text')).toEqual(expect.arrayContaining(['0%', '$100']));
    expect(tooltip('.mj-chart-bar', 'focus')).toBe('75%');
    expect(labels('.mj-chart-peak-callout text')).toEqual(expect.arrayContaining(['75%', '$368']));
  });

  it('applies host formatters on first render and replaces them when updated', () => {
    mount({ ValueFormatter: (n) => `A${n}`, SecondaryValueFormatter: (n) => `B${n}` });
    expect(labels('.mj-chart-axis .tick text')).toEqual(expect.arrayContaining(['A0', 'B0']));
    expect(tooltip('.mj-chart-bar', 'mouseenter')).toBe('A39000');
    expect(tooltip('.mj-chart-combo-dot', 'focus')).toBe('B181');
    chart.Update({ ValueFormatter: (n) => `C${n}`, SecondaryValueFormatter: (n) => `D${n}` });
    expect(labels('.mj-chart-peak-callout text').sort()).toEqual(['C326000', 'D368']);
    expect(tooltip('.mj-chart-combo-dot', 'mouseenter')).toBe('D181');
    host.querySelector<HTMLButtonElement>('[data-mj-table-toggle]')!.click();
    expect(labels('[data-mj-visible-data-table] td')).toEqual(expect.arrayContaining(['C39000', 'D181']));
  });

  it('aligns a right-axis benchmark with its value and uses a single glyph per top legend entry', () => {
    mount({ Config: { ...combo, legendPosition: 'top', referenceLine: { value: 181, axis: 'right', label: 'Target' } } });
    const line = host.querySelector('.mj-chart-reference-line')!;
    const dot = host.querySelector('.mj-chart-combo-dot')!;
    expect(line.getAttribute('stroke-dasharray')).toBe('3 4');
    expect(Number(line.getAttribute('y1'))).toBeCloseTo(Number(dot.getAttribute('cy')), 1);
    expect(Number(line.getAttribute('x2'))).toBeGreaterThan(0);
    const legend = host.querySelector('.mj-chart-legend')!;
    expect(legend.nextElementSibling?.classList.contains('mj-chart-plot')).toBe(true);
    expect(legend.textContent).toContain('Target');
    expect(legend.querySelectorAll('.mj-chart-swatch-line')).toHaveLength(1);
    expect(legend.querySelectorAll('.mj-chart-swatch-reference')).toHaveLength(1);
    expect(legend.querySelector('.mj-chart-legend-symbol')).toBeNull();
    expect(legend.querySelectorAll('button')).toHaveLength(2);
  });

  it('omits peaks with fewer than three categories or an explicit opt-out and keeps benchmarks opt-in', () => {
    mount({ Records: months.slice(0, 2) });
    expect(host.querySelector('.mj-chart-peak-callout')).toBeNull();
    expect(host.querySelector('.mj-chart-reference-line')).toBeNull();
    chart.Update({ Records: months, Config: { ...combo, showPeakCallouts: false, showReferenceLine: true } });
    expect(host.querySelector('.mj-chart-peak-callout')).toBeNull();
    expect(host.querySelectorAll('.mj-chart-reference-line')).toHaveLength(1);
    expect(host.querySelector('.mj-chart-plot + .mj-chart-legend')).not.toBeNull();
    chart.Config = { ...combo, legendPosition: 'hidden' };
    expect(host.querySelector('.mj-chart-legend')).toBeNull();
  });

  it.each([
    { HideSummaryVisually: true },
    { Config: { ...combo, hideSummaryVisually: true } },
  ])('keeps the summary accessible and table reachable in compact mode with %o', (options) => {
    mount({ ...options, Summary: 'Sales by month' });
    const summaryId = chart.RootElement!.getAttribute('aria-describedby');
    const summary = host.querySelector(`#${summaryId}`)!;
    expect(summary.textContent).toBe('Sales by month');
    expect(summary.classList.contains('mj-a11y-sr-only')).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-mj-table-toggle]')!.click();
    expect(host.querySelector('[data-mj-visible-data-table]')).not.toBeNull();
  });
});

/** jsdom does not implement getCTM. Accumulate SVG translations to compare plot and label positions. */
function position(el: Element): { x: number; y: number } {
  let x = Number(el.getAttribute('x'));
  let y = Number(el.getAttribute('y'));
  for (let node: Element | null = el; node; node = node.parentElement) {
    const match = /translate\(([-.\d]+)[\s,]+([-.\d]+)\)/.exec(node.getAttribute('transform') ?? '');
    if (match) {
      x += Number(match[1]);
      y += Number(match[2]);
    }
  }
  return { x, y };
}

describe('MJChartController responsive layout', () => {
  it('thins flat month ticks as the panel shrinks and keeps year labels centered over their full spans', () => {
    const resize = observeResize();
    mount();
    for (const width of [780, 580, 340, 780]) {
      resize(width);
      expect(viewBoxWidth()).toBeLessThanOrEqual(width);
      expect(viewBoxWidth()).toBeGreaterThan(width - 60);
      const ticks = Array.from(host.querySelectorAll('.mj-chart-axis text')).filter((el) => /^[A-Z][a-z]{2}$/.test(el.textContent ?? ''));
      expect(ticks[0]?.textContent).toBe('Jan');
      expect(ticks.every((tick) => !tick.hasAttribute('transform'))).toBe(true);
      for (let i = 1; i < ticks.length; i++) {
        expect(position(ticks[i]!).x - position(ticks[i - 1]!).x).toBeGreaterThanOrEqual(22);
      }
      if (width === 780) expect(ticks).toHaveLength(18);
      if (width === 340) expect(ticks.length).toBeLessThanOrEqual(9);
      expect(labels('.mj-chart-year-label')).toEqual(['2025', '2026']);
      expect(host.querySelectorAll('.mj-chart-year-boundary')).toHaveLength(1);
      expect(host.querySelector('.mj-chart-year-boundary')?.getAttribute('stroke-dasharray')).toBe('3 4');
      expect(host.querySelectorAll('.mj-chart-peak-callout')).toHaveLength(width === 340 ? 0 : 2);
      for (const label of host.querySelectorAll('.mj-chart-year-label')) {
        const bars = Array.from(host.querySelectorAll(`.mj-chart-bar[data-category^="${label.textContent}-"]`));
        const centers = bars.map((bar) => position(bar).x + Number(bar.getAttribute('width')) / 2);
        expect(position(label).x).toBeCloseTo((Math.min(...centers) + Math.max(...centers)) / 2, 0);
        expect(position(label).y).toBeGreaterThan(position(ticks[0]!).y);
      }
    }
  });

  it.each(['bar', 'line', 'area'] as const)('groups ISO months on %s charts but keeps non-date labels intact', (chartType) => {
    mount({ Config: { ...combo, chartType } });
    expect(labels('.mj-chart-year-label')).toEqual(['2025', '2026']);
    chart.Records = [{ Month: 'Q1', TotalGross: 10 }, { Month: 'Q2', TotalGross: 15 }];
    expect(host.querySelector('.mj-chart-year-boundary')).toBeNull();
    expect(labels('.mj-chart-axis text')).toEqual(expect.arrayContaining(['Q1', 'Q2']));
  });

  it('keeps coincident peaks at the last category on-screen and clear of one another', () => {
    mount({ Config: { ...combo, showDataLabels: true },
      Records: [...months.slice(0, 2), { Month: '2025-03', TotalGross: 400_000, AverageTicket: 400 }] });
    const boxes = Array.from(host.querySelectorAll('.mj-chart-peak-callout rect'), (rect) => {
      const { x, y } = position(rect);
      return { x, y, right: x + Number(rect.getAttribute('width')), bottom: y + Number(rect.getAttribute('height')) };
    });
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(viewBoxWidth());
    }
    const a = boxes[0]!;
    const b = boxes[1]!;
    expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
    for (const label of host.querySelectorAll('.mj-chart-data-label')) {
      const { x, y } = position(label);
      for (const box of boxes) {
        expect(x < box.x || x > box.right || y < box.y || y - 11 > box.bottom).toBe(true);
      }
    }
  });

  it('reserves room to the right of grouped horizontal bars for direct values at every width', () => {
    const resize = observeResize();
    mount({
      Records: [
        { Region: 'West', Year: '2025', Revenue: 891_000 },
        { Region: 'West', Year: '2026', Revenue: 3_160_000 },
      ],
      Config: {
        chartType: 'bar', orientation: 'horizontal', categoryField: 'Region', valueField: 'Revenue',
        seriesField: 'Year', op: 'sum', showDataLabels: true,
      },
    });
    for (const width of [340, 580, 780]) {
      resize(width);
      expect(labels('.mj-chart-data-label')).toEqual(['$891K', '$3.16M']);
      const bars = host.querySelectorAll('.mj-chart-bar');
      host.querySelectorAll('.mj-chart-data-label').forEach((label, index) => {
        const bar = bars[index]!;
        expect(Number(bar.getAttribute('rx'))).toBeGreaterThanOrEqual(2.5);
        expect(position(label).x).toBeGreaterThan(position(bar).x + Number(bar.getAttribute('width')));
        // At the 11px label size, even a narrow digit needs about six pixels of advance.
        expect(position(label).x + label.textContent!.length * 6).toBeLessThanOrEqual(viewBoxWidth());
      });
    }
    chart.Config = { ...chart.Config, showDataLabels: false };
    expect(host.querySelector('.mj-chart-data-label')).toBeNull();
  });
});

describe('MJChartController signed and dense charts', () => {
  it.each(['bar', 'line', 'area'] as const)('staggers or thins dense %s labels without hiding marks', (chartType) => {
    const resize = observeResize();
    mount({
      Records: Array.from({ length: 12 }, (_, i) => ({
        Month: 'Month ' + (i + 1), Actual: 1_120_000, Budget: i % 2 ? 1_110_000 : 1_120_000,
      })),
      OrderedSeries: [{ Name: 'Actual', Field: 'Actual' }, { Name: 'Budget', Field: 'Budget' }],
      Config: { chartType, categoryField: 'Month', showDataLabels: true, height: 204 },
    });
    resize(376);
    expect(viewBoxWidth()).toBe(344);
    expect(host.querySelectorAll('.mj-chart-bar, .mj-chart-point')).toHaveLength(24);
    const boxes = Array.from(host.querySelectorAll('text.mj-chart-data-label'), (el) => ({
      ...position(el), halfWidth: el.textContent!.length * 3.4, // Half the estimated 11px glyph advance in jsdom.
    }));
    expect(boxes.length).toBeGreaterThan(1);
    for (const [i, box] of boxes.entries()) {
      for (const other of boxes.slice(i + 1)) {
        expect(Math.abs(box.x - other.x) >= box.halfWidth + other.halfWidth ||
          Math.abs(box.y - other.y) >= 15).toBe(true);
      }
    }
  });

  it.each(['vertical', 'horizontal'] as const)('uses independent %s stacks on opposite sides of zero', (orientation) => {
    mount({
      Records: [30, -20, 40, -10].map((value, index) => ({ Region: 'West', Segment: String(index), Delta: value })),
      Config: {
        chartType: 'bar', orientation, stacked: true, categoryField: 'Region', valueField: 'Delta',
        seriesField: 'Segment', op: 'sum',
      },
    });
    const horizontal = orientation === 'horizontal';
    const position = horizontal ? 'x' : 'y';
    const extent = horizontal ? 'width' : 'height';
    const zero = Number(host.querySelector('.mj-chart-zero-line')!.getAttribute(position + '1'));
    const segments = Array.from(host.querySelectorAll('.mj-chart-bar'), (el) => {
      const start = Number(el.getAttribute(position));
      const length = Number(el.getAttribute(extent));
      expect(length).toBeGreaterThan(0);
      return horizontal ? { Start: start - zero, End: start + length - zero }
        : { Start: zero - start - length, End: zero - start };
    });
    expect(segments).toHaveLength(4);
    expect(segments[0]!.Start).toBeCloseTo(0);
    expect(segments[1]!.End).toBeCloseTo(0);
    expect(segments[2]!.Start).toBeCloseTo(segments[0]!.End);
    expect(segments[3]!.End).toBeCloseTo(segments[1]!.Start);
    expect(segments[2]!.End / -segments[3]!.Start).toBeCloseTo(70 / 30);
  });

  it('reserves enough SVG height for 24 horizontal labels in a 204px plot and recomputes after toggles', () => {
    const resize = observeResize();
    mount({
      Records: Array.from({ length: 12 }, (_, month) =>
        ['A', 'B'].map(Year => ({ Year, Month: String(month), Units: 10 }))).flat(),
      Config: {
        chartType: 'bar', orientation: 'horizontal', categoryField: 'Month', valueField: 'Units',
        seriesField: 'Year', op: 'sum', showDataLabels: true, height: 204,
      },
    });
    resize(376);
    const svgHeight = () => parseFloat(host.querySelector<SVGSVGElement>('svg.mj-chart-svg')!.style.height);
    const grouped = svgHeight();
    expect(grouped).toBeGreaterThan(204);
    const positions = Array.from(host.querySelectorAll('svg text.mj-chart-data-label'), (el) => Number(el.getAttribute('y')));
    expect(positions).toHaveLength(24);
    for (let i = 1; i < positions.length; i++) expect(positions[i]! - positions[i - 1]!).toBeGreaterThanOrEqual(14);
    chart.ToggleSeries('B');
    expect(svgHeight()).toBeLessThan(grouped);
    expect(labels('svg text.mj-chart-data-label')).toHaveLength(12);
  });

  it('aligns both zeroes when only the combo line crosses zero', () => {
    mount({
      Records: [-5, 0, 10].map((AverageTicket, i) => ({ Month: String(i), TotalGross: 100, AverageTicket })),
      Config: { ...combo, showPeakCallouts: false },
    });
    const zero = Number(host.querySelector('.mj-chart-zero-line')!.getAttribute('y1'));
    const bar = host.querySelector('.mj-chart-bar')!;
    expect(Number(bar.getAttribute('y')) + Number(bar.getAttribute('height'))).toBeCloseTo(zero);
    const dots = Array.from(host.querySelectorAll('.mj-chart-combo-dot'), el => Number(el.getAttribute('cy')));
    expect(dots[0]!).toBeGreaterThan(zero);
    expect(dots[1]!).toBeCloseTo(zero);
    expect(dots[2]!).toBeLessThan(zero);
  });

  it('places all-negative observations below zero and retains an empty gap between them', () => {
    mount({
      Records: [{ Month: 'B', Delta: -50 }, { Month: 'A', Delta: null }, { Month: 'A', Delta: -25 }],
      Config: { chartType: 'area', categoryField: 'Month', showDataLabels: true },
      OrderedSeries: [{ Name: 'Delta', Field: 'Delta' }],
    });
    const points = Array.from(host.querySelectorAll('.mj-chart-point'), (el) => Number(el.getAttribute('cy')));
    expect(points).toHaveLength(2);
    expect(points[0]!).toBeCloseTo(points[1]! * 2);
    expect(labels('svg text.mj-chart-data-label')).toEqual(['-50', '-25']);
    expect(host.querySelector('.mj-chart-area-fill')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
  });
});
