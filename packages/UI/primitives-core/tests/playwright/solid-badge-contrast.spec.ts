import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ComputeBadgeProps } from '../../src/core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');

const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');

function serializeStyle(vars: Readonly<Record<string, string>>): string {
  return Object.entries(vars)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

const TONES = ['neutral', 'success', 'warning', 'error', 'info'] as const;

test.describe('Compiled tokens.css solid badge contrast (light + dark)', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`all 5 solid badge tones clear WCAG AA color-contrast in ${theme} theme`, async ({ page }) => {
      const badges = TONES.map((tone) => {
        const computed = ComputeBadgeProps({ Tone: tone, Variant: 'solid' });
        return `<span id="badge-${tone}" class="${computed.ClassName}" style="${serializeStyle(computed.CssVars)}"><span class="mj-badge-label">${tone}</span></span>`;
      }).join('\n');

      await page.setContent(`<!doctype html>
        <html lang="en" ${theme === 'dark' ? 'data-theme="dark"' : ''}>
          <head>
            <title>Solid badge contrast (${theme})</title>
            <style>
              ${tokensCss}
              ${primitivesCss}
              body { background: var(--mj-bg-surface); padding: 16px; display: flex; gap: 12px; }
            </style>
          </head>
          <body>
            <main>${badges}</main>
          </body>
        </html>`);

      const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
      expect(axe.violations).toEqual([]);
    });
  }
});
