import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import type { MJChartController, MJPivotController } from '../../src/dom/index.js';

declare global {
  interface Window {
    MJDisplay: {
      MJChartController: typeof MJChartController;
      MJPivotController: typeof MJPivotController;
    };
  }
}

const root = resolve(import.meta.dirname, '../..');
const styles = ['../primitives-core/styles/tokens.css', 'styles/display-tokens.css',
  'styles/widgets/base.css', 'styles/widgets/charts.css', 'styles/widgets/pivot.css']
  .map((file) => readFileSync(resolve(root, file), 'utf8')).join('\n');
let script: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `export { MJChartController } from './dist/dom/chart.controller.js';
                 export { MJPivotController } from './dist/dom/pivot.controller.js';`,
      resolveDir: root,
    },
    bundle: true, globalName: 'MJDisplay', format: 'iife', write: false,
  });
  script = result.outputFiles[0]!.text;
});

test.beforeEach(async ({ page }) => {
  await page.setContent('<main style="font-family:system-ui; width:780px; height:320px"></main>');
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
});

for (const variant of ['combo', 'horizontal'] as const) {
  test(`${variant} labels stay inside the SVG and clear of each other after resize`, async ({ page }) => {
    await page.evaluate((kind) => {
      const combo = kind === 'combo';
      const monthly = Array.from({ length: 18 }, (_, i) => ({
        Month: new Date(Date.UTC(2025, i)).toISOString().slice(0, 7),
        TotalGross: i === 11 ? 326000 : 48000 + 13000 * i,
        AvgTicket: i === 11 ? 368 : 223,
      }));
      const grouped = ['Chapter Dues', 'Conference', 'Standards', 'Academy', 'Marketplace'].flatMap(
        (category, i) => ['Forecast', 'Budget'].map((series, j) => ({
          category, series, Revenue: 3160000 - i * 560000 + j * 120000,
        })));
      new window.MJDisplay.MJChartController({
        Container: document.querySelector('main')!, AriaLabel: 'Sales', HideTableToggle: true,
        HideSummaryVisually: true, Records: combo ? monthly : grouped,
        Config: combo ? {
          chartType: 'combo', categoryField: 'Month', valueField: 'TotalGross', op: 'sum',
          secondaryValueField: 'AvgTicket', secondarySeriesLabel: 'Avg ticket',
          referenceLine: { value: 200, axis: 'right', label: '$200 benchmark' }, legendPosition: 'top',
        } : {
          chartType: 'bar', orientation: 'horizontal', categoryField: 'category',
          valueField: 'Revenue', seriesField: 'series', op: 'sum', showDataLabels: true,
        },
      });
    }, variant);
    for (const width of [780, 580, 340, 320, 390, 540, 780]) {
      await page.locator('main').evaluate((el, w) => { el.style.width = w + 'px'; }, width);
      const svg = page.locator('.mj-chart-svg');
      await expect.poll(() => svg.evaluate((el) => Number(el.getAttribute('viewBox')?.split(' ')[2]))).toBe(width - 32);
      await expect(svg.locator(variant === 'combo' ? '.mj-chart-year-label' : '.mj-chart-data-label'))
        .toHaveCount(variant === 'combo' ? 2 : 10);
      const collisions = await svg.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const labels = Array.from(el.querySelectorAll('text')).filter((t) => t.textContent);
        const failures: string[] = [];
        labels.forEach((label, i) => {
          const box = label.getBoundingClientRect();
          if (box.left < bounds.left || box.right > bounds.right || box.top < bounds.top || box.bottom > bounds.bottom) {
            failures.push(`Clipped ${label.textContent}`);
          }
          for (const other of labels.slice(i + 1)) {
            const rect = other.getBoundingClientRect();
            if (box.right > rect.left && box.left < rect.right && box.top < rect.bottom && box.bottom > rect.top) {
              failures.push(`${label.textContent} overlaps ${other.textContent}`);
            }
          }
        });
        return failures;
      });
      expect(collisions, `${variant} at ${width}px`).toEqual([]);
    }
  });
}

for (const width of [580, 820]) {
  test(`multi-metric totals and sticky headers align after scrolling at ${width}px`, async ({ page }) => {
    await page.evaluate((w) => {
      const host = document.querySelector('main')!;
      host.style.width = w + 'px';
      document.documentElement.dataset.theme = w === 580 ? 'dark' : 'light';
      new window.MJDisplay.MJPivotController({
        Container: host, AriaLabel: 'Sales',
        Records: Array.from({ length: 60 }, (_, i) => ({
          Type: i < 2 ? 'Cancellation' : 'Sale', Status: 'Status ' + Math.floor(i / 2),
          Quarter: '2025 · Q' + (1 + i % 4), Gross: i < 2 ? -449 : 155000 + i, Orders: 13,
        })),
        Config: {
          rowFields: ['Type', 'Status'], columnFields: ['Quarter'], showSubtotals: true, hideToolbarTitle: true,
          values: [
            { field: 'Gross', op: 'sum', label: 'Gross Revenue', format: 'currency' },
            { field: 'Gross', op: 'sum', label: '% of Row', showAs: 'percent_of_row' },
            { field: 'Orders', op: 'sum', label: 'Orders' },
          ],
        },
      });
    }, width);
    const scroll = page.locator('.mj-pivot-scroll');
    await scroll.evaluate((el) => { el.scrollTop = 175; el.scrollLeft = el.scrollWidth; });
    const state = await scroll.evaluate((el) => {
      const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
      const headers = Array.from(el.querySelectorAll('.mj-pivot-metric-sub')).slice(-3);
      const aligned = Array.from(el.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr')).every((row) =>
        Array.from(row.cells).slice(-3).every((cell, i) => {
          const box = cell.getBoundingClientRect();
          const head = headers[i]!.getBoundingClientRect();
          return Math.abs(head.left - box.left) < 1 && Math.abs(head.width - box.width) < 1;
        }));
      // Sample each visible cell after scrolling past the first group. The sticky row
      // header, metric headers and footer intentionally cover parts of the viewport.
      const left = rect('tbody th').right;
      const top = rect('.mj-pivot-metric-sub').bottom;
      const bottom = rect('tfoot').top;
      const right = el.getBoundingClientRect().left + el.clientWidth;
      const visible = Array.from(el.querySelectorAll('tbody td')).filter(cell => {
        const box = cell.getBoundingClientRect();
        return box.left >= left && box.right <= right + 1 && box.top >= top && box.bottom <= bottom;
      });
      const occluded = visible.filter(cell => {
        const box = cell.getBoundingClientRect();
        return [0.1, 0.5, 0.9].some(fraction =>
          !cell.contains(document.elementFromPoint(box.left + box.width * fraction, box.top + box.height / 2)));
      });
      return {
        visible: visible.length, occluded: occluded.length, horizontal: el.scrollLeft,
        scrolled: el.scrollTop > 0, aligned,
        gap: rect('.mj-pivot-metric-sub').top - rect('.mj-pivot-col-header').bottom,
        footer: el.getBoundingClientRect().top + el.clientHeight - rect('tfoot').bottom,
        left: rect('tbody th').left - el.getBoundingClientRect().left,
        separate: headers.every((h, i) => !i || headers[i - 1]!.getBoundingClientRect().right <= h.getBoundingClientRect().left),
      };
    });
    expect(state.horizontal).toBeGreaterThan(0);
    expect(state.visible).toBeGreaterThan(0);
    expect(state.occluded).toBe(0);
    expect(state.scrolled && state.aligned && state.separate).toBe(true);
    for (const delta of [state.gap, state.footer, state.left]) expect(Math.abs(delta)).toBeLessThan(1);
  });
}

// Exercise the actual authoring palette with both L1 widgets inside the same scoped page.
const docs = readFileSync(resolve(root,
  '../../Angular/Generic/artifacts/src/lib/components/plugins/markdown-artifact-viewer.component.ts'), 'utf8');
const paperStyles = docs.slice(docs.indexOf('.mj-docs-canvas {'), docs.indexOf('.mj-docs-artwork {'));

for (const theme of ['dark', 'light']) {
  for (const paper of ['light', 'dark']) {
    test(`${paper} paper in ${theme} Explorer keeps chart and pivot ink readable`, async ({ page }) => {
      await page.addStyleTag({ content: paperStyles });
      const ratios = await page.evaluate(({ theme, paper }) => {
        document.documentElement.dataset.theme = theme;
        const canvas = document.querySelector('main')!;
        canvas.className = 'mj-docs-canvas';
        canvas.style.height = '720px';
        const page = document.createElement('section');
        page.className = 'mj-docs-page';
        page.dataset.docPaper = paper;
        page.dataset.theme = paper;
        canvas.append(page);
        const host = () => {
          const el = document.createElement('mj-artifact-embed-frame');
          el.style.cssText = 'display:block;height:300px';
          page.append(el);
          return el;
        };
        const Records = ['A', 'B', 'C', 'D'].map((Month, i) => ({ Month, Region: 'West', Sales: 100 + i, Margin: 10 + i }));
        new window.MJDisplay.MJChartController({
          Container: host(), Records, HideTableToggle: true, HideSummaryVisually: true,
          Config: { chartType: 'combo', categoryField: 'Month', valueField: 'Sales', op: 'sum',
            secondaryValueField: 'Margin', secondaryOp: 'avg', showPeakCallouts: true, showDataLabels: true },
        });
        new window.MJDisplay.MJPivotController({
          Container: host(), Records, Config: { rowFields: ['Region', 'Month'], values: [{ field: 'Sales', op: 'sum' }],
            showSubtotals: true, hideToolbarTitle: true },
        });
        // Browser color conversion also resolves color-mix() and color(srgb ...).
        const ctx = document.createElement('canvas').getContext('2d')!;
        const luminance = (color: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const channels = ctx.getImageData(0, 0, 1, 1).data;
          if (channels[3] !== 255) throw new Error('Expected opaque color: ' + color);
          return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
            const c = channels[i]! / 255;
            return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          }, 0);
        };
        const contrast = (ink: string, bg: string) => {
          const a = luminance(ink), b = luminance(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const style = (selector: string) => getComputedStyle(page.querySelector(selector)!);
        const surface = style('.mj-chart').backgroundColor;
        const subtotal = style('.mj-pivot-subtotal-row .mj-pivot-cell');
        return {
          surface: luminance(surface), paper: luminance(getComputedStyle(page).backgroundColor),
          axes: contrast(style('.mj-chart-axis text').fill, surface),
          labels: contrast(style('.mj-chart-data-label').fill, style('.mj-chart-data-label').stroke),
          halo: contrast(style('.mj-chart-axis text').fill, style('.mj-chart-combo-halo').stroke),
          peak: contrast(style('.mj-chart-peak-callout text').fill, style('.mj-chart-peak-callout rect').fill),
          subtotal: contrast(subtotal.color, subtotal.backgroundColor),
        };
      }, { theme, paper });
      expect(ratios.surface).toBeCloseTo(ratios.paper);
      expect(ratios.surface > 0.5).toBe(paper === 'light');
      for (const ratio of [ratios.axes, ratios.labels, ratios.halo, ratios.peak, ratios.subtotal]) {
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
}

for (const variant of ['bar', 'line', 'area'] as const) {
  test(`a 376px Sheets dock keeps closely valued ${variant} labels separate`, async ({ page }) => {
    await page.evaluate((chartType) => {
      const host = document.querySelector('main')!;
      host.style.width = '376px';
      host.style.height = '264px';
      new window.MJDisplay.MJChartController({
        Container: host, AriaLabel: 'Monthly revenue', HideTableToggle: true, HideSummaryVisually: true,
        Records: Array.from({ length: 12 }, (_, i) => ({
          Month: 'Month ' + (i + 1), Actual: 1_120_000, Budget: i % 2 ? 1_110_000 : 1_120_000,
        })),
        OrderedSeries: [{ Name: 'Actual', Field: 'Actual' }, { Name: 'Budget', Field: 'Budget' }],
        Config: { chartType, categoryField: 'Month', showDataLabels: true },
      });
    }, variant);
    const svg = page.locator('.mj-chart-svg');
    await expect(svg.locator('.mj-chart-bar, .mj-chart-point')).toHaveCount(24);
    const boxes = await svg.locator('text.mj-chart-data-label').evaluateAll(nodes => nodes.map(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return { left, right, top, bottom };
    }));
    expect(boxes.length).toBeGreaterThan(1);
    for (const [i, box] of boxes.entries()) {
      for (const other of boxes.slice(i + 1)) {
        expect(box.right <= other.left || box.left >= other.right ||
          box.bottom <= other.top || box.top >= other.bottom).toBe(true);
      }
    }
  });
}

test('a 376px Sheets dock keeps all 24 grouped values legible and reachable', async ({ page }) => {
  await page.evaluate(() => {
    const host = document.querySelector('main')!;
    host.style.width = '376px';
    host.style.height = '264px';
    new window.MJDisplay.MJChartController({
      Container: host, AriaLabel: 'Monthly revenue', HideTableToggle: true, HideSummaryVisually: true,
      Records: Array.from({ length: 12 }, (_, i) => ({ Month: 'Month ' + (i + 1), Actual: 85000, Budget: 85000 })),
      OrderedSeries: [{ Name: 'Actual', Field: 'Actual' }, { Name: 'Budget', Field: 'Budget' }],
      Config: { chartType: 'bar', orientation: 'horizontal', categoryField: 'Month', showDataLabels: true },
    });
  });
  const plot = page.locator('.mj-chart-plot');
  const values = plot.locator('svg text.mj-chart-data-label');
  await expect(values).toHaveCount(24);
  const result = await plot.evaluate((el) => {
    const bounds = el.querySelector('svg')!.getBoundingClientRect();
    const labels = Array.from(el.querySelectorAll('text.mj-chart-data-label'), text => text.getBoundingClientRect());
    return {
      scrollable: getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight,
      legible: labels.every((box, i) => box.height >= 11 && box.left >= bounds.left && box.right <= bounds.right &&
        (i === 0 || box.top >= labels[i - 1]!.bottom)),
    };
  });
  expect(result).toEqual({ scrollable: true, legible: true });
  await plot.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(values.last()).toBeInViewport();
});

test('a long donut legend scrolls independently and preserves at least 150px of plot', async ({ page }) => {
  await page.evaluate(() => {
    const host = document.querySelector('main')!;
    host.style.width = '376px';
    host.style.height = '264px';
    new window.MJDisplay.MJChartController({
      Container: host, AriaLabel: 'Product revenue', HideTableToggle: true, HideSummaryVisually: true,
      Records: Array.from({ length: 25 }, (_, i) => ({ Category: 'Product category ' + i, Value: i + 1 })),
      Config: { chartType: 'donut', categoryField: 'Category', valueField: 'Value', op: 'sum' },
    });
  });
  const legend = page.locator('.mj-chart-legend');
  await expect(legend.getByRole('button')).toHaveCount(25);
  expect(await legend.evaluate(el => getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight)).toBe(true);
  await legend.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(legend.getByRole('button').last()).toBeInViewport();
  expect(await page.locator('.mj-chart-svg').evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(150);
  await expect(page.locator('.mj-chart-center-value')).toBeInViewport();
});
