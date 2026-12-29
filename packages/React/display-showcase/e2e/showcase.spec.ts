import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import axe from 'axe-core';

const PROOF_DIR = resolve(process.cwd(), '../../../logs/proof-s11b');
const MJAPI_URL = process.env['VITE_MJAPI_URL'] ?? 'http://localhost:4085';
const ALL_MODALITIES = [
  'Grid',
  'Cards',
  'Kanban',
  'Chart',
  'Pivot',
  'Timeline',
  'Gantt',
  'Calendar',
  'Map',
  'Cluster',
  'TagCloud',
  'Graph',
  'Hierarchy',
] as const;

async function isLiveMJAPIReachable(): Promise<boolean> {
  try {
    const response = await fetch(`${MJAPI_URL.replace(/\/+$/, '')}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __typename }' }),
      signal: AbortSignal.timeout(2_500),
    });
    return response.status >= 200 && response.status < 500;
  } catch {
    return false;
  }
}

async function runAxeAudit(page: Page, contextLabel: string): Promise<void> {
  await page.addScriptTag({ content: axe.source });
  const results = await page.evaluate(async () => {
    const axeGlobal = (window as unknown as { axe: typeof axe }).axe;
    return axeGlobal.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      },
    });
  });

  const severe = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  if (severe.length > 0) {
    const summary = severe
      .map((v) => `[${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)`)
      .join('\n');
    throw new Error(`WCAG 2.1 AA axe-core violations in "${contextLabel}":\n${summary}`);
  }
}

test.describe('React Display Showcase (S11B)', () => {
  test.beforeAll(() => {
    mkdirSync(PROOF_DIR, { recursive: true });
  });

  test('shell renders accessibly in light & dark themes with keyboard nav and zero page errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('modality-tablist')).toBeVisible();
    await expect(page.getByTestId('property-sheet')).toBeVisible();

    for (const modality of ALL_MODALITIES) {
      await expect(page.getByTestId(`modality-tab-${modality}`)).toBeVisible();
    }

    await page.screenshot({ path: resolve(PROOF_DIR, 'shell-light.png'), fullPage: false });
    await runAxeAudit(page, 'shell-light');

    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({ path: resolve(PROOF_DIR, 'shell-dark.png'), fullPage: false });
    await runAxeAudit(page, 'shell-dark');

    // Keyboard tab switching check
    const gridTab = page.getByTestId('modality-tab-Grid');
    await gridTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('modality-tab-Cards')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(page.getByTestId('modality-tab-Hierarchy')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('hierarchy-mode-tree')).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('live MJAPI :4085 renders all 13 display modalities (+ TreeView) with light/dark proofs', async ({ page }) => {
    const reachable = await isLiveMJAPIReachable();
    test.skip(!reachable, `Live MJAPI not reachable at ${MJAPI_URL} — skipping live 13-modality capture.`);

    const consoleErrors: string[] = [];
    const failedHttp: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedHttp.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto(`/?mjapi=${encodeURIComponent(MJAPI_URL)}`);
    await expect(page.getByTestId('connection-status-pill')).toHaveAttribute('data-state', 'connected', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('dataset-summary')).toBeVisible({ timeout: 30_000 });

    for (const modality of ALL_MODALITIES) {
      await page.getByTestId(`modality-tab-${modality}`).click();
      await expect(page.getByTestId(`active-widget-${modality}`)).toBeVisible();
      await page.screenshot({
        path: resolve(PROOF_DIR, `live-${modality.toLowerCase()}-light.png`),
        fullPage: false,
      });
      await runAxeAudit(page, `live-${modality}-light`);
    }

    // Verify TreeView outline companion under Hierarchy
    await page.getByTestId('hierarchy-mode-tree').click();
    await expect(page.getByTestId('active-widget-TreeView')).toBeVisible();
    await page.screenshot({ path: resolve(PROOF_DIR, 'live-treeview-light.png'), fullPage: false });

    // Switch to dark mode and capture DataGrid (with master-detail expanded) + Gantt + Hierarchy
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.getByTestId('modality-tab-Grid').click();
    await expect(page.getByTestId('active-widget-Grid')).toBeVisible();
    await page.screenshot({ path: resolve(PROOF_DIR, 'live-grid-dark.png'), fullPage: false });

    await page.getByTestId('modality-tab-Gantt').click();
    await expect(page.getByTestId('active-widget-Gantt')).toBeVisible();
    await page.screenshot({ path: resolve(PROOF_DIR, 'live-gantt-dark.png'), fullPage: false });

    await page.getByTestId('modality-tab-Hierarchy').click();
    await page.getByTestId('hierarchy-mode-canvas').click();
    await expect(page.getByTestId('active-widget-Hierarchy')).toBeVisible();
    await page.screenshot({ path: resolve(PROOF_DIR, 'live-hierarchy-dark.png'), fullPage: false });

    expect(consoleErrors).toEqual([]);
    expect(failedHttp).toEqual([]);
  });
});
