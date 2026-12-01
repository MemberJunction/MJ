import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ComputeMetricProps, ComputeStatTileProps } from '../../src/core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');

const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');

function serializeInlineStyle(vars: Readonly<Record<string, string>>): string {
  return Object.entries(vars)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

function buildSizeMarkup(size: 'xs' | 'sm' | 'md' | 'lg', extraVars: Record<string, string> = {}): string {
  const tile = ComputeStatTileProps({ Size: size, Label: 'KPI', Value: 42 });
  const tileStyle = serializeInlineStyle({ ...tile.CssVars, ...extraVars });
  const metricStyle = serializeInlineStyle(tile.Metric.CssVars);
  return `
    <div id="tile-${size}" class="${tile.ClassName}" style="${tileStyle}">
      <div class="mj-stat-tile-metric">
        <div id="metric-${size}" class="${tile.Metric.ClassName}" style="${metricStyle}">
          <span class="mj-metric-label">KPI</span>
          <div class="mj-metric-value"><span>42</span></div>
        </div>
      </div>
    </div>
  `;
}

test.describe('StatTile & Metric sized public tokens (real Chromium CSS cascade)', () => {
  test('public tokens override size defaults across xs, sm, md, and lg on stat-tile and metric', async ({ page }) => {
    const sizes: Array<{
      size: 'xs' | 'sm' | 'md' | 'lg';
      padToken: string;
      gapToken: string;
      minHeightToken: string;
      metricMinHeightToken: string;
      metricGapToken: string;
      defaultPad: string;
      defaultGap: string;
      defaultMinHeight: string;
      defaultMetricMinHeight: string;
    }> = [
      {
        size: 'xs',
        padToken: '--mj-stat-tile-xs-padding',
        gapToken: '--mj-stat-tile-xs-gap',
        minHeightToken: '--mj-stat-tile-xs-min-height',
        metricMinHeightToken: '--mj-metric-xs-min-height',
        metricGapToken: '--mj-metric-xs-gap',
        defaultPad: '8px',
        defaultGap: '8px',
        defaultMinHeight: '28px',
        defaultMetricMinHeight: '28px',
      },
      {
        size: 'sm',
        padToken: '--mj-stat-tile-sm-padding',
        gapToken: '--mj-stat-tile-sm-gap',
        minHeightToken: '--mj-stat-tile-sm-min-height',
        metricMinHeightToken: '--mj-metric-sm-min-height',
        metricGapToken: '--mj-metric-gap',
        defaultPad: '12px',
        defaultGap: '12px',
        defaultMinHeight: '32px',
        defaultMetricMinHeight: '32px',
      },
      {
        size: 'md',
        padToken: '--mj-stat-tile-padding',
        gapToken: '--mj-stat-tile-gap',
        minHeightToken: '--mj-stat-tile-min-height',
        metricMinHeightToken: '--mj-metric-min-height',
        metricGapToken: '--mj-metric-gap',
        defaultPad: '16px',
        defaultGap: '12px',
        defaultMinHeight: '40px',
        defaultMetricMinHeight: 'auto',
      },
      {
        size: 'lg',
        padToken: '--mj-stat-tile-lg-padding',
        gapToken: '--mj-stat-tile-lg-gap',
        minHeightToken: '--mj-stat-tile-lg-min-height',
        metricMinHeightToken: '--mj-metric-min-height',
        metricGapToken: '--mj-metric-gap',
        defaultPad: '24px',
        defaultGap: '16px',
        defaultMinHeight: '52px',
        defaultMetricMinHeight: 'auto',
      },
    ];

    const standaloneLgMetric = ComputeMetricProps({ Size: 'lg', Density: 'lg', Label: 'Big', Value: 99 });

    await page.setContent(`<!doctype html>
      <html>
        <head>
          <style>${tokensCss}\n${primitivesCss}</style>
        </head>
        <body>
          <section id="defaults">
            ${sizes.map((s) => buildSizeMarkup(s.size)).join('\n')}
          </section>
          <section id="overrides">
            ${sizes
              .map((s) =>
                buildSizeMarkup(s.size, {
                  [s.padToken]: '7px',
                  [s.gapToken]: '5px',
                  [s.minHeightToken]: '64px',
                  [s.metricMinHeightToken]: '14px',
                  [s.metricGapToken]: '9px',
                }),
              )
              .join('\n')}
          </section>
          <div
            id="standalone-metric-lg"
            class="${standaloneLgMetric.ClassName}"
            style="${serializeInlineStyle({
              ...standaloneLgMetric.CssVars,
              '--mj-metric-lg-min-height': '77px',
            })}"
          >
            <div class="mj-metric-value"><span>99</span></div>
          </div>
        </body>
      </html>`);

    for (const s of sizes) {
      const defTile = page.locator(`#defaults #tile-${s.size}`);
      await expect(defTile).toHaveCSS('padding-top', s.defaultPad);
      await expect(defTile).toHaveCSS('row-gap', s.defaultGap);
      await expect(defTile).toHaveCSS('min-height', s.defaultMinHeight);

      const defMetric = page.locator(`#defaults #metric-${s.size}`);
      if (s.defaultMetricMinHeight === 'auto') {
        const minH = await defMetric.evaluate((el) => getComputedStyle(el).minHeight);
        expect(['auto', '0px']).toContain(minH);
      } else {
        await expect(defMetric).toHaveCSS('min-height', s.defaultMetricMinHeight);
      }

      const ovTile = page.locator(`#overrides #tile-${s.size}`);
      await expect(ovTile).toHaveCSS('padding-top', '7px');
      await expect(ovTile).toHaveCSS('row-gap', '5px');
      await expect(ovTile).toHaveCSS('min-height', '64px');

      const ovMetric = page.locator(`#overrides #metric-${s.size}`);
      await expect(ovMetric).toHaveCSS('min-height', '14px');
      await expect(ovMetric).toHaveCSS('row-gap', '9px');
    }

    await expect(page.locator('#standalone-metric-lg')).toHaveCSS('min-height', '77px');
  });
});
