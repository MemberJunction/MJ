// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PivotViewConfigSpec } from '../../types/display-config.js';
import { Contrast, ThemeColor } from './theme-contrast.js';
import { MJPivotController } from '../pivot.controller.js';

const records = [
  { Type: 'Cancellation', Status: 'Confirmed', Quarter: 'Q1', Gross: -449, Orders: 3 },
  { Type: 'Cancellation', Status: 'Confirmed', Quarter: 'Q2', Gross: -1422, Orders: 8 },
  { Type: 'Sale', Status: 'Confirmed', Quarter: 'Q1', Gross: 0, Orders: null },
  { Type: 'Sale', Status: 'Draft', Quarter: 'Q1', Gross: null, Orders: null },
  { Type: 'Sale', Status: 'Draft', Quarter: 'Q2', Gross: '', Orders: null },
  { Type: 'Sale', Status: 'Voided', Quarter: 'Q2', Gross: null, Orders: 4 },
  { Type: 'Unknown', Status: 'No activity', Quarter: 'Q2', Gross: null, Orders: null },
];

const values: PivotViewConfigSpec['values'] = [
  { field: 'Gross', op: 'sum', label: 'Gross Revenue', format: 'currency', decimals: 0 },
  { field: 'Gross', op: 'sum', label: '% of Row', showAs: 'percent_of_row' },
  { field: 'Orders', op: 'sum', label: 'Orders' },
];

const styles = document.createElement('style');
let host: HTMLDivElement;
let pivot: MJPivotController;

beforeAll(() => {
  styles.textContent = readFileSync(resolve(import.meta.dirname, '../../../styles/widgets/pivot.css'), 'utf8');
  document.head.appendChild(styles);
});
afterAll(() => styles.remove());

function mount(config: Partial<PivotViewConfigSpec> = {}, width = 820): void {
  host = document.body.appendChild(document.createElement('div'));
  host.style.width = `${width}px`;
  pivot = new MJPivotController({
    Container: host, AriaLabel: 'Revenue by quarter', Records: records,
    Config: { rowFields: ['Type', 'Status'], columnFields: ['Quarter'], showSubtotals: true, values, ...config },
  });
}

function element(selector: string): HTMLElement {
  return host.querySelector<HTMLElement>(selector)!;
}

function style(selector: string): CSSStyleDeclaration {
  return getComputedStyle(element(selector));
}

afterEach(() => {
  pivot?.Destroy();
  host?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Pivot headers and totals', () => {
  it.each([580, 820])('leaves multi-metric totals unpinned and aligned at %ipx', (width) => {
    mount({}, width);
    expect(host.querySelector('.mj-pivot-sticky-right')).toBeNull();
    expect(element('.mj-pivot-sticky-corner').getAttribute('rowspan')).toBe('2');
    expect(host.querySelectorAll('thead tr:first-child th[colspan="3"]')).toHaveLength(3);
    expect(style('th[colspan]').textAlign).toBe('center');
    expect(host.querySelectorAll('thead tr:nth-child(2) th')).toHaveLength(9);
    expect(host.querySelectorAll('thead tr:nth-child(2) .mj-pivot-total-header')).toHaveLength(3);
    expect(host.querySelectorAll('tfoot .mj-pivot-grand-total-cell')).toHaveLength(3);
    for (const row of host.querySelectorAll('tr')) {
      expect(row.querySelectorAll('.mj-pivot-group-start')).toHaveLength(3);
      expect(row.querySelectorAll('.mj-pivot-total-group-start')).toHaveLength(1);
    }
    expect(style('tbody .mj-pivot-row-total').position).toBe('relative');
    expect(style('tbody .mj-pivot-sticky-left').position).toBe('sticky');
    expect(style('tfoot').position).toBe('sticky');
    expect(style('tfoot').bottom).toBe('0px');
  });

  it('pins just one total per row for a single measure, including the footer', () => {
    mount({ values: values!.slice(0, 1) });
    expect(host.querySelectorAll('thead tr')).toHaveLength(1);
    for (const row of host.querySelectorAll('tr')) {
      const pinned = row.querySelectorAll('.mj-pivot-sticky-right');
      expect(pinned).toHaveLength(1);
      expect(getComputedStyle(pinned[0]!).position).toBe('sticky');
      expect(getComputedStyle(pinned[0]!).right).toBe('0px');
    }
  });

  it('layers opaque headers and totals above scrolling cells, with a fixed fallback for unmeasured headers', () => {
    mount();
    expect(style('.mj-pivot-cell').zIndex).toBe('1');
    expect(style('tbody .mj-pivot-sticky-left').zIndex).toBe('2');
    expect(style('tfoot').zIndex).toBe('3');
    expect(style('.mj-pivot-metric-sub').zIndex).toBe('4');
    expect(style('.mj-pivot-col-header').zIndex).toBe('5');
    expect(style('.mj-pivot-sticky-corner').zIndex).toBe('6');
    expect(style('.mj-pivot-col-header').top).toBe('0px');
    expect(style('.mj-pivot-metric-sub').top).toBe('var(--mj-pivot-head-row1-h, 30px)');
    for (const cell of host.querySelectorAll('thead th, .mj-pivot-sticky-left, .mj-pivot-row-total, tfoot td')) {
      const background = getComputedStyle(cell).background;
      expect(background).toContain('var(--mj-bg-surface');
      expect(background).not.toContain('transparent');
    }
  });

  it('remeasures row one on resize and releases the observer on refresh and teardown', () => {
    let resize!: () => void;
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', vi.fn(function (callback: () => void) {
      resize = callback;
      return { observe, disconnect };
    }));
    const rect = vi.spyOn(HTMLTableRowElement.prototype, 'getBoundingClientRect');
    rect.mockReturnValue(new DOMRect(0, 0, 820, 31.5));
    mount();
    const offset = () => element('table').style.getPropertyValue('--mj-pivot-head-row1-h');
    expect(observe).toHaveBeenCalledWith(element('thead tr:first-child'));
    expect(offset()).toBe('31.5px');
    rect.mockReturnValue(new DOMRect(0, 0, 580, 39));
    resize();
    expect(offset()).toBe('39px');
    pivot.Refresh();
    expect(disconnect).toHaveBeenCalledTimes(1);
    pivot.Destroy();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });
});

describe('Pivot display options', () => {
  it('keeps accessible controls and the summary when a host already supplies the title', () => {
    mount({ hideToolbarTitle: true });
    expect(host.querySelector('.mj-pivot-title')).toBeNull();
    expect(element('table').getAttribute('aria-label')).toBe('Revenue by quarter');
    expect(element('.mj-pivot-summary-pill').textContent).toContain('5 rows');
    expect(Array.from(host.querySelectorAll('[data-pivot-viz]'), el => el.textContent)).toEqual(['Plain', 'Heatmap', 'Data Bars']);
    for (const control of ['expand-all', 'collapse-all', 'reorder', 'compact-toggle']) {
      expect(element(`[data-mj-pivot-${control}]`)).toBeTruthy();
    }
  });

  it('filters all-empty leaves and orphan groups, preserving zeroes, remaining metrics, totals, focus and export parity', () => {
    mount({ hideEmptyRows: true });
    const toggle = () => element('[data-mj-pivot-empty-toggle]');
    expect(element('.mj-pivot-title').textContent).toBe('Revenue by quarter');
    expect(toggle().textContent).toBe('Show empty');
    expect(element('.mj-pivot-summary-pill').textContent).toContain('3 rows');
    expect(element('tbody').textContent).toContain('$0');
    expect(element('tbody').textContent).toContain('Voided');
    expect(element('tbody').textContent).not.toContain('Unknown');
    expect(pivot.Export('csv')).not.toContain('Draft');
    const totals = pivot.Projection?.GrandTotalValues;
    toggle().click();
    expect(toggle().textContent).toBe('Hide empty');
    expect(document.activeElement).toBe(toggle());
    expect(pivot.GetState().config.hideEmptyRows).toBe(false);
    expect(pivot.Export('csv')).toContain('Draft');
    expect(pivot.Projection?.GrandTotalValues).toEqual(totals);
    pivot.CollapseAll();
    toggle().click();
    pivot.ExpandAll();
    expect(element('tbody').textContent).not.toContain('Draft');
    expect(element('tbody').textContent).toContain('Voided');
  });

  it('omits the toggle when every leaf has a count, including records with null fields', () => {
    mount({ values: [{ field: '*', op: 'count' }] });
    expect(host.querySelector('[data-mj-pivot-empty-toggle]')).toBeNull();
  });

  it('provides a way back when the entire grid is filtered out', () => {
    mount({ hideEmptyRows: true });
    pivot.Filter(record => record.Status === 'Draft');
    expect(host.querySelector('tbody tr')).toBeNull();
    element('[data-mj-pivot-empty-toggle]').click();
    expect(element('tbody').textContent).toContain('Draft');
  });

  it('marks negative values in body, subtotals, row totals and footer without marking percentages or zeroes', () => {
    mount();
    for (const selector of ['.mj-pivot-cell', '.mj-pivot-cell--subtotal', '.mj-pivot-row-total', '.mj-pivot-col-total', '.mj-pivot-grand-total-cell']) {
      expect(element(`${selector}.mj-pivot-cell--negative`).textContent).toContain('-$');
      expect(style(selector).fontVariantNumeric).toBe('tabular-nums lining-nums');
    }
    expect(element('.mj-pivot-cell--negative[data-col-key="Q2"]').textContent).toContain('-$1,422');
    expect(style('.mj-pivot-cell--negative').color).toContain('--mj-status-error-text');
    for (const cell of host.querySelectorAll('td')) {
      expect(cell.classList.contains('mj-pivot-cell--negative')).toBe(cell.textContent!.startsWith('-$'));
    }
  });

  it('limits heatmap tints and renders proportional, non-interactive bars beneath values', () => {
    mount({ cellVisualization: 'heatmap' });
    const tints = Array.from(host.querySelectorAll<HTMLElement>('.mj-pivot-cell--heatmap'),
      cell => parseFloat(cell.style.getPropertyValue('--mj-pivot-heat-pct')));
    expect(Math.min(...tints)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...tints)).toBe(16);
    expect(host.querySelector('.mj-pivot-subtotal-row .mj-pivot-cell--heatmap')).toBeNull();
    element('[data-pivot-viz="databars"]').click();
    expect(host.querySelector('.mj-pivot-cell--heatmap')).toBeNull();
    const bar = '.mj-pivot-cell--negative[data-col-key="Q2"] .mj-pivot-databar-bg';
    expect(element(bar).getAttribute('aria-hidden')).toBe('true');
    expect(element(bar).style.width).toBe('100%');
    expect(style(bar).top).toBe('5px');
    expect(style(bar).bottom).toBe('5px');
    expect(style(bar).borderRadius).toBe('3px');
    expect(style(bar).pointerEvents).toBe('none');
    expect(style(bar).background).toContain('13%');
    host.dataset.theme = 'dark';
    expect(style(bar).background).toContain('16%');
    element('[data-pivot-viz="none"]').click();
    expect(host.querySelector('.mj-pivot-databar-bg')).toBeNull();
  });
});

it.each(['light', 'dark'])('clears WCAG AA for positive and negative figures across the %s intensity range', (theme) => {
  mount({ cellVisualization: 'heatmap' });
  host.dataset.theme = theme;
  const color = ThemeColor(theme);
  const surface = color('--mj-bg-surface');
  const heat = element('.mj-pivot-cell--heatmap');
  const boost = Number(getComputedStyle(heat).background.match(/\+ (\d+)%/)?.[1] ?? 0);
  expect(boost).toBe(theme === 'dark' ? 2 : 0);
  const intensities = Array.from(host.querySelectorAll<HTMLElement>('.mj-pivot-cell--heatmap'),
    cell => parseFloat(cell.style.getPropertyValue('--mj-pivot-heat-pct')) + boost);
  pivot.SetCellVisualization('databars');
  const barTint = Number(style('.mj-pivot-databar-bg').background.match(/(\d+)%/)![1]);
  const inks = [color('--mj-text-primary'), color('--mj-status-error-text')];
  for (const token of ['--mj-brand-primary', '--mj-status-info', '--mj-status-error', '--mj-status-success', '--mj-status-warning']) {
    const tone = color(token);
    for (let alpha = 0; alpha <= Math.max(barTint, ...intensities); alpha++) {
      const tinted = surface.map((channel, i) => channel + (tone[i]! - channel) * alpha / 100);
      for (const ink of inks) expect(Contrast(ink, tinted)).toBeGreaterThanOrEqual(4.5);
    }
  }
});
