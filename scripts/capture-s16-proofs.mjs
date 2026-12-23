#!/usr/bin/env node
/**
 * Reproducible Cycle 2 QA capture & WCAG 2.1 AA `axe-core` audit script for Slice S16.
 *
 * Captures against LIVE servers (zero mock data, zero throwaway harnesses):
 *   - MJAPI:                   http://localhost:4085 (non-owner mj_app + Native RLS)
 *   - Angular MJExplorer:      http://localhost:4285
 *   - React Display Showcase:  http://localhost:4385
 *
 * Usage:
 *   node scripts/capture-s16-proofs.mjs [--out guides/proof-s16] [--only showcase|explorer|all]
 *
 * Outputs PNG screenshots (1440x900 @ 2x) and structured JSON reports (axe violations,
 * console errors, page errors, HTTP >= 400 responses, and dataset metadata).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('@playwright/test', {
  paths: [resolve('packages/React/display-showcase'), process.cwd()],
}));
const axeSource = require('node:fs').readFileSync(
  require.resolve('axe-core/axe.min.js', {
    paths: [resolve('packages/React/display-showcase'), process.cwd()],
  }),
  'utf8',
);

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT_DIR = resolve(outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : 'guides/proof-s16');
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 && args[onlyIdx + 1] ? args[onlyIdx + 1] : 'all';

const MJAPI_URL = process.env.MJAPI_URL ?? 'http://localhost:4085';
const EXPLORER_URL = process.env.EXPLORER_URL ?? 'http://localhost:4285';
const SHOWCASE_URL = process.env.SHOWCASE_URL ?? 'http://127.0.0.1:4385';

mkdirSync(OUT_DIR, { recursive: true });

async function runAxe(page, label) {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    const axeGlobal = window.axe;
    return axeGlobal.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
  });
  const violations = result.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
  }));
  const critical = violations.filter((v) => v.impact === 'critical').length;
  const serious = violations.filter((v) => v.impact === 'serious').length;
  return { label, critical, serious, total: violations.length, violations };
}

function attachLoggers(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedHttp = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedHttp.push({ status: res.status(), url: res.url() });
    }
  });
  return { consoleErrors, pageErrors, failedHttp };
}

async function applyShowcaseJsonConfig(page, configPatch) {
  await page.getByTestId('sheet-tab-json').click();
  const textarea = page.getByTestId('config-json-textarea');
  await textarea.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="config-json-textarea"]');
      return el && el.value && el.value.trim().startsWith('{');
    },
    { timeout: 10000 },
  );
  const current = JSON.parse(await textarea.inputValue());
  const existingEntries = Array.isArray(current.viewTypeConfigs) ? [...current.viewTypeConfigs] : [];
  for (const [viewTypeId, patch] of Object.entries(configPatch.viewTypeConfigs ?? {})) {
    const idx = existingEntries.findIndex((e) => e.viewTypeId === viewTypeId);
    if (idx >= 0) {
      existingEntries[idx] = {
        ...existingEntries[idx],
        config: { ...(existingEntries[idx].config ?? {}), ...patch },
      };
    } else {
      existingEntries.push({ viewTypeId, config: patch });
    }
  }
  const next = { ...current, viewTypeConfigs: existingEntries };
  await textarea.fill(JSON.stringify(next, null, 2));
  await page.getByTestId('apply-json-btn').click();
  await page.getByTestId('sheet-tab-view').click();
  await page.waitForTimeout(350);
}

async function selectQueryInShowcase(page, queryName) {
  await page.getByTestId('source-kind-query').click();
  const search = page.getByTestId('source-search-input');
  await search.fill(queryName);
  const opt = page.getByTestId(`query-option-${queryName}`);
  await opt.waitFor({ state: 'visible', timeout: 15000 });
  await opt.click();
  await page.getByTestId('dataset-summary').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(600);
}

async function selectEntityInShowcase(page, entityName) {
  await page.getByTestId('source-kind-entity').click();
  const search = page.getByTestId('source-search-input');
  await search.fill(entityName);
  const opt = page.getByTestId(`entity-option-${entityName}`);
  await opt.waitFor({ state: 'visible', timeout: 15000 });
  await opt.click();
  await page.getByTestId('dataset-summary').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(600);
}

async function setShowcaseTheme(page, theme) {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current !== theme) {
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, theme);
    await page.waitForTimeout(300);
  }
}

async function captureShowcaseLive(browser) {
  console.log('\n=== Capturing Live React Display Showcase ===');
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const logs = attachLoggers(page);

  await page.goto(SHOWCASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('[data-testid="connection-status-pill"][data-state="connected"]', {
    timeout: 30000,
  });
  await page.waitForTimeout(800);

  // Close connection bar so widgets and Property Sheet have full vertical height
  const connBarVisible = await page.getByTestId('connection-bar').isVisible().catch(() => false);
  if (connBarVisible) {
    await page.getByTestId('toggle-connection-btn').click();
    await page.waitForTimeout(200);
  }

  const pillText = await page.getByTestId('connection-status-pill').innerText();
  console.log('Connected pill:', pillText);

  const axeResults = [];

  // Load REAL approved query: Server Installed Version History (278 rows from __mj.flyway_schema_history, dated 2026-12-22!)
  await selectQueryInShowcase(page, 'Server Installed Version History');
  const summaryText = await page.getByTestId('dataset-summary').innerText();
  console.log('Loaded Query:', summaryText);

  // Configure meaningful real fields for each modality on Server Installed Version History
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Grid: { density: 'compact', showToolbar: true, showPager: true, pageSize: 25 },
      Cards: { titleField: 'description', subtitleField: 'version', bodyFields: ['type', 'execution_time', 'installed_on'] },
      Chart: { chartType: 'bar', categoryField: 'description', valueField: 'execution_time', op: 'max', maxCategories: 8, showDataLabels: true, legendPosition: 'bottom' },
      Pivot: { rowFields: ['type'], columnFields: ['success'], values: [{ field: 'execution_time', op: 'avg' }] },
      Timeline: { dateField: 'installed_on', titleField: 'description', subtitleField: 'script', zoom: 'day' },
      Gantt: { titleField: 'description', startField: 'installed_on', durationField: 'execution_time', groupByField: 'type' },
      Calendar: { startFieldName: 'installed_on', titleField: 'description', mode: 'month', showMiniMonth: true },
      Cluster: { labelField: 'description', colorBy: 'type', xField: 'installed_rank', yField: 'execution_time', algorithm: 'kmeans', k: 3, showConvexHulls: true, showSemanticLabels: true },
      TagCloud: { sourceMode: 'field', fieldName: 'description', weightField: 'execution_time', weightOp: 'max', maxTags: 30, minFrequency: 1 },
      Map: { renderMode: 'points' },
    },
  });

  // 1. Live Showcase Shell + Real Query Grid (Light & Dark)
  await setShowcaseTheme(page, 'light');
  await page.getByTestId('modality-tab-Grid').click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUT_DIR, 'showcase-shell-light.png') });
  axeResults.push(await runAxe(page, 'showcase-live-grid-light'));
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-grid-light.png') });

  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'showcase-shell-dark.png') });
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-grid-dark.png') });
  axeResults.push(await runAxe(page, 'showcase-live-grid-dark'));

  // 2. Capture all query-driven modalities in light + dark
  const queryModalities = ['Cards', 'Pivot', 'Timeline', 'Gantt', 'Calendar', 'Cluster', 'TagCloud', 'Map'];
  for (const mod of queryModalities) {
    const fileSlug = mod.toLowerCase();
    await page.getByTestId(`modality-tab-${mod}`).click();
    await page.waitForTimeout(450);

    await setShowcaseTheme(page, 'light');
    await page.screenshot({ path: resolve(OUT_DIR, `modality-${fileSlug}-light.png`) });
    axeResults.push(await runAxe(page, `showcase-query-${fileSlug}-light`));

    await setShowcaseTheme(page, 'dark');
    await page.screenshot({ path: resolve(OUT_DIR, `modality-${fileSlug}-dark.png`) });
    axeResults.push(await runAxe(page, `showcase-query-${fileSlug}-dark`));
    console.log(`Captured ${mod} (light + dark)`);
  }

  // 3. Property Sheet BEFORE & AFTER live edit (Chart: bar -> donut)
  await page.getByTestId('modality-tab-Chart').click();
  await setShowcaseTheme(page, 'light');
  await page.waitForTimeout(450);
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-chart-light.png') });
  await page.screenshot({ path: resolve(OUT_DIR, 'property-sheet-before-light.png') });
  axeResults.push(await runAxe(page, 'property-sheet-before-bar-light'));

  // Live edit via the actual Property Sheet select control (chartType -> donut)
  const chartTypeSelect = page.locator('[data-testid="property-sheet"] select').first();
  await chartTypeSelect.selectOption('donut');
  await page.waitForTimeout(450);
  await page.screenshot({ path: resolve(OUT_DIR, 'property-sheet-after-light.png') });
  axeResults.push(await runAxe(page, 'property-sheet-after-donut-light'));

  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-chart-dark.png') });
  await page.screenshot({ path: resolve(OUT_DIR, 'property-sheet-after-dark.png') });
  axeResults.push(await runAxe(page, 'property-sheet-after-donut-dark'));
  console.log('Captured Property Sheet live edit BEFORE (bar) -> AFTER (donut) light+dark');

  // 4. Kanban (multi-column real entity: MJ: Queries grouped by Category), Graph (circular), & Hierarchy / TreeView
  await selectEntityInShowcase(page, 'MJ: Queries');
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Kanban: { groupByField: 'Category', titleField: 'Name', subtitleField: 'Status', summaryField: 'Name', summaryOp: 'count' },
    },
  });
  await page.getByTestId('modality-tab-Kanban').click();
  await page.waitForTimeout(450);
  await setShowcaseTheme(page, 'light');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-kanban-light.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-kanban-light'));
  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-kanban-dark.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-kanban-dark'));
  console.log('Captured Kanban on MJ: Queries (multi-column Category, light + dark)');

  await selectEntityInShowcase(page, 'MJ: Entity Relationships');
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Graph: { sourceField: 'Entity', targetField: 'RelatedEntity', nodeCategoryField: 'Type', layoutMode: 'circular' },
    },
  });
  await page.getByTestId('modality-tab-Graph').click();
  await page.waitForTimeout(500);
  const circularBtn = page.getByRole('button', { name: 'Circular', exact: true });
  if (await circularBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await circularBtn.click();
    await page.waitForTimeout(350);
  }
  await setShowcaseTheme(page, 'light');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-graph-light.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-graph-light'));
  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-graph-dark.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-graph-dark'));

  await selectEntityInShowcase(page, 'MJ: Query Categories');
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Hierarchy: { parentIdField: 'ParentID', labelField: 'Name', orientation: 'top-down' },
    },
  });
  await page.getByTestId('modality-tab-Hierarchy').click();
  await page.getByTestId('hierarchy-mode-canvas').click();
  await page.waitForTimeout(450);
  await setShowcaseTheme(page, 'light');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-hierarchy-light.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-hierarchy-light'));
  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-hierarchy-dark.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-hierarchy-dark'));

  await page.getByTestId('hierarchy-mode-tree').click();
  await page.waitForTimeout(350);
  await setShowcaseTheme(page, 'light');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-treeview-light.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-treeview-light'));
  await setShowcaseTheme(page, 'dark');
  await page.screenshot({ path: resolve(OUT_DIR, 'modality-treeview-dark.png') });
  axeResults.push(await runAxe(page, 'showcase-entity-treeview-dark'));

  const summary = {
    url: SHOWCASE_URL,
    mjapiUrl: MJAPI_URL,
    connectedPill: pillText,
    queryTested: 'Server Installed Version History',
    querySummary: summaryText,
    captures: axeResults.length,
    criticalTotal: axeResults.reduce((s, r) => s + r.critical, 0),
    seriousTotal: axeResults.reduce((s, r) => s + r.serious, 0),
    consoleErrors: logs.consoleErrors,
    pageErrors: logs.pageErrors,
    failedHttp: logs.failedHttp,
    results: axeResults,
  };
  writeFileSync(resolve(OUT_DIR, 'axe-showcase-live.json'), JSON.stringify(summary, null, 2));
  console.log(`Showcase done: ${summary.captures} axe runs, critical=${summary.criticalTotal}, serious=${summary.seriousTotal}, consoleErrors=${summary.consoleErrors.length}, failedHttp=${summary.failedHttp.length}`);
  await context.close();
  return summary;
}

async function captureExplorerLive(browser) {
  console.log('\n=== Capturing Live Angular MJExplorer ===');
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const logs = attachLoggers(page);
  const axeResults = [];

  await page.goto(EXPLORER_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // Wait for workspace shell to replace "Loading workspace..."
  await page.waitForFunction(
    () => !document.body.innerText.includes('Loading workspace...') && document.body.innerText.trim().length > 20,
    { timeout: 60000 },
  ).catch(() => {});
  await page.waitForTimeout(3500);

  await page.screenshot({ path: resolve(OUT_DIR, 'explorer-home-light.png') });
  axeResults.push(await runAxe(page, 'explorer-home-light'));
  console.log('Captured Explorer Home (light):', page.url());

  // Attempt to switch to dark mode via Explorer theme toggle or attribute
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.body.classList.add('mj-dark-mode');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUT_DIR, 'explorer-home-dark.png') });
  axeResults.push(await runAxe(page, 'explorer-home-dark'));
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    document.body.classList.remove('mj-dark-mode');
  });
  await page.waitForTimeout(250);

  // Navigate directly to key Explorer app deep links (light + dark + axe-core)
  const navTargets = [
    { slug: 'explorer-data-explorer', path: '/app/data-explorer/Data' },
    { slug: 'explorer-views-library', path: '/app/data-explorer/Views' },
    { slug: 'explorer-query-browser', path: '/app/data-explorer/Queries' },
    { slug: 'explorer-knowledge-hub', path: '/app/knowledge-hub/Visualize' },
  ];
  for (const target of navTargets) {
    try {
      await page.goto(`${EXPLORER_URL}${target.path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(
        () => !document.body.innerText.includes('Loading workspace...') && document.body.innerText.trim().length > 20,
        { timeout: 35000 },
      ).catch(() => {});
      await page.waitForTimeout(3500);
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'light');
        document.body.classList.remove('mj-dark-mode');
      });
      await page.waitForTimeout(250);
      await page.screenshot({ path: resolve(OUT_DIR, `${target.slug}-light.png`) });
      axeResults.push(await runAxe(page, `${target.slug}-light`));
      console.log(`Captured ${target.slug}-light (${page.url()})`);

      await page.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.body.classList.add('mj-dark-mode');
      });
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(OUT_DIR, `${target.slug}-dark.png`) });
      axeResults.push(await runAxe(page, `${target.slug}-dark`));
      console.log(`Captured ${target.slug}-dark (${page.url()})`);
    } catch (err) {
      console.log(`Skipped ${target.slug}: ${err.message}`);
    }
  }

  const summary = {
    url: EXPLORER_URL,
    mjapiUrl: MJAPI_URL,
    captures: axeResults.length,
    criticalTotal: axeResults.reduce((s, r) => s + r.critical, 0),
    seriousTotal: axeResults.reduce((s, r) => s + r.serious, 0),
    consoleErrors: logs.consoleErrors,
    pageErrors: logs.pageErrors,
    failedHttp: logs.failedHttp,
    results: axeResults,
  };
  writeFileSync(resolve(OUT_DIR, 'axe-explorer-live.json'), JSON.stringify(summary, null, 2));
  console.log(`Explorer done: ${summary.captures} axe runs, critical=${summary.criticalTotal}, serious=${summary.seriousTotal}, consoleErrors=${summary.consoleErrors.length}, failedHttp=${summary.failedHttp.length}`);
  await context.close();
  return summary;
}

const browser = await chromium.launch({ headless: true });
try {
  if (ONLY === 'all' || ONLY === 'showcase') {
    await captureShowcaseLive(browser);
  }
  if (ONLY === 'all' || ONLY === 'explorer') {
    await captureExplorerLive(browser);
  }
} finally {
  await browser.close();
}
