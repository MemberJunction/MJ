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
          Quarter: '2025 · Q' + (1 + i % 2), Gross: i < 2 ? -449 : 155000 + i, Orders: 13,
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
      return {
        scrolled: el.scrollTop > 0, aligned,
        gap: rect('.mj-pivot-metric-sub').top - rect('.mj-pivot-col-header').bottom,
        footer: el.getBoundingClientRect().top + el.clientHeight - rect('tfoot').bottom,
        left: rect('tbody th').left - el.getBoundingClientRect().left,
        separate: headers.every((h, i) => !i || headers[i - 1]!.getBoundingClientRect().right <= h.getBoundingClientRect().left),
      };
    });
    expect(state.scrolled && state.aligned && state.separate).toBe(true);
    for (const delta of [state.gap, state.footer, state.left]) expect(Math.abs(delta)).toBeLessThan(1);
  });
}
