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

function buildSizeMarkup(
  size: string,
  tileExtraVars: Record<string, string> = {},
  metricExtraVars: Record<string, string> = {},
  extraClass = '',
): string {
  const tile = ComputeStatTileProps({ Size: size, Label: 'KPI', Value: 42 });
  const tileStyle = serializeInlineStyle({ ...tile.CssVars, ...tileExtraVars });
  const metricStyle = serializeInlineStyle({ ...tile.Metric.CssVars, ...metricExtraVars });
  const cls = extraClass ? `${tile.ClassName} ${extraClass}` : tile.ClassName;
  return `
    <div id="tile-${size}" class="${cls}" style="${tileStyle}">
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
  test('public tokens override size defaults across xs, sm, md, lg, and custom sizes via inline, class, parent, and CSS-only', async ({
    page,
  }) => {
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
    const xsOuter = ComputeStatTileProps({ Size: 'xs', Tone: 'plum', Label: 'Outer', Value: 1 });
    const nestedMdMetric = ComputeMetricProps({ Label: 'Nested', Value: 2 });

    await page.setContent(`<!doctype html>
      <html>
        <head>
          <style>
            ${tokensCss}
            ${primitivesCss}
            .host-class-override {
              --mj-stat-tile-xs-padding: 11px;
              --mj-stat-tile-xs-gap: 6px;
              --mj-stat-tile-xs-min-height: 31px;
            }
            #parent-override {
              --mj-stat-tile-sm-padding: 15px;
              --mj-stat-tile-sm-gap: 10px;
              --mj-stat-tile-sm-min-height: 45px;
              --mj-metric-sm-min-height: 22px;
            }
            #css-only-override {
              --mj-stat-tile-padding: 19px;
              --mj-stat-tile-gap: 13px;
              --mj-stat-tile-min-height: 55px;
              --mj-metric-xs-min-height: 20px;
              --mj-metric-xs-gap: 7px;
            }
          </style>
        </head>
        <body>
          <section id="defaults">
            ${sizes.map((s) => buildSizeMarkup(s.size)).join('\n')}
          </section>
          <section id="overrides">
            ${sizes
              .map((s) =>
                buildSizeMarkup(
                  s.size,
                  {
                    [s.padToken]: '7px',
                    [s.gapToken]: '5px',
                    [s.minHeightToken]: '64px',
                  },
                  {
                    [s.metricMinHeightToken]: '14px',
                    [s.metricGapToken]: '9px',
                  },
                ),
              )
              .join('\n')}
          </section>
          <section id="class-override">
            ${buildSizeMarkup('xs', {}, {}, 'host-class-override')}
          </section>
          <section id="parent-override">
            ${buildSizeMarkup('sm')}
          </section>
          <section id="custom-size">
            ${buildSizeMarkup('xxl', {
              '--mj-stat-tile-xxl-padding': '21px',
              '--mj-stat-tile-xxl-gap': '17px',
              '--mj-stat-tile-xxl-min-height': '88px',
            })}
          </section>
          <section id="css-only-override">
            <div id="css-only-tile" class="mj-stat-tile mj-stat-tile-md">
              <div id="css-only-metric" class="mj-metric mj-metric-xs mj-metric-compact">
                <div class="mj-metric-value"><span>7</span></div>
              </div>
            </div>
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
          <div id="outer-xs-tile" class="${xsOuter.ClassName}" style="${serializeInlineStyle(xsOuter.CssVars)}">
            <div id="nested-md-metric" class="${nestedMdMetric.ClassName}" style="${serializeInlineStyle(nestedMdMetric.CssVars)}">
              <div class="mj-metric-value"><span>2</span></div>
            </div>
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

    // Host CSS class override
    const clsTile = page.locator('#class-override #tile-xs');
    await expect(clsTile).toHaveCSS('padding-top', '11px');
    await expect(clsTile).toHaveCSS('row-gap', '6px');
    await expect(clsTile).toHaveCSS('min-height', '31px');

    // Parent container override
    const parentTile = page.locator('#parent-override #tile-sm');
    await expect(parentTile).toHaveCSS('padding-top', '15px');
    await expect(parentTile).toHaveCSS('row-gap', '10px');
    await expect(parentTile).toHaveCSS('min-height', '45px');
    await expect(page.locator('#parent-override #metric-sm')).toHaveCSS('min-height', '22px');

    // Custom size slug override
    const customTile = page.locator('#custom-size #tile-xxl');
    await expect(customTile).toHaveCSS('padding-top', '21px');
    await expect(customTile).toHaveCSS('row-gap', '17px');
    await expect(customTile).toHaveCSS('min-height', '88px');

    // CSS-only (no Compute*Props inline styles)
    await expect(page.locator('#css-only-tile')).toHaveCSS('padding-top', '19px');
    await expect(page.locator('#css-only-tile')).toHaveCSS('row-gap', '13px');
    await expect(page.locator('#css-only-tile')).toHaveCSS('min-height', '55px');
    await expect(page.locator('#css-only-metric')).toHaveCSS('min-height', '20px');
    await expect(page.locator('#css-only-metric')).toHaveCSS('row-gap', '7px');

    // Standalone lg density metric
    await expect(page.locator('#standalone-metric-lg')).toHaveCSS('min-height', '77px');

    // Nested default md metric inside xs stat-tile does NOT inherit xs min-height or gap
    const nestedMinH = await page.locator('#nested-md-metric').evaluate((el) => getComputedStyle(el).minHeight);
    expect(['auto', '0px']).toContain(nestedMinH);
    await expect(page.locator('#nested-md-metric')).toHaveCSS('row-gap', '4px');
  });
});
