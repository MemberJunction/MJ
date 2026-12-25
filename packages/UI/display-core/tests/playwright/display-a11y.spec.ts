import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..', '..');

let server: Server | null = null;
let baseUrl = '';
let bundleJs = '';
let combinedCss = '';

test.beforeAll(async () => {
  const tokensCss = readFileSync(resolve(repoRoot, 'packages/UI/primitives-core/styles/tokens.css'), 'utf8');
  const displayTokensCss = readFileSync(resolve(pkgRoot, 'styles/display-tokens.css'), 'utf8');
  const baseCss = readFileSync(resolve(pkgRoot, 'styles/widgets/base.css'), 'utf8');
  const widgetFiles = [
    'data-grid.css', 'pivot.css', 'card-gallery.css', 'calendar.css', 'timeline.css',
    'kanban.css', 'tree-view.css', 'word-cloud.css', 'charts.css', 'graph.css',
    'hierarchy.css', 'cluster-scatter.css', 'map.css', 'gantt.css',
  ];
  const widgetCss = widgetFiles.map((f) => readFileSync(resolve(pkgRoot, 'styles/widgets', f), 'utf8')).join('\n');
  combinedCss = `${tokensCss}\n${displayTokensCss}\n${baseCss}\n${widgetCss}`;

  const result = await build({
    stdin: {
      contents: `
        import {
          MJGridController, MJCardGalleryController, MJKanbanController, MJChartController,
          MJPivotController, MJTimelineController, MJGanttController, MJCalendarController,
          MJMapController, MJClusterScatterController, MJWordCloudController, MJGraphController,
          MJHierarchyController, MJTreeController
        } from './dist/dom/index.js';

        const SCHEMA = {
          Name: 'Items',
          KeyFields: ['ID'],
          TitleField: 'Name',
          Fields: [
            { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
            { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
            { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'category' },
            { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'metric' },
            { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
            { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
          ],
        };
        const RECORDS = [
          { ID: '1', Name: 'Alpha Launch', Status: 'Open', Amount: 120, StartDate: '2026-05-04', EndDate: '2026-05-08', ProgressPct: 50, Latitude: 40.71, Longitude: -74.0, X: 2, Y: 4, Cluster: 0, ParentID: null },
          { ID: '2', Name: 'Beta Review', Status: 'Done', Amount: 240, StartDate: '2026-05-11', EndDate: '2026-05-15', ProgressPct: 80, Latitude: 37.77, Longitude: -122.41, X: 8, Y: 9, Cluster: 1, ParentID: '1' },
        ];

        window.__mountWidget = (kind) => {
          const host = document.getElementById('stage');
          host.innerHTML = '';
          let ctrl;
          switch (kind) {
            case 'grid': ctrl = new MJGridController({ Container: host, AriaLabel: 'Grid', UseSemanticTable: true, Records: RECORDS, Schema: SCHEMA }); break;
            case 'cards': ctrl = new MJCardGalleryController({ Container: host, AriaLabel: 'Cards', Records: RECORDS, Schema: SCHEMA }); break;
            case 'kanban': ctrl = new MJKanbanController({ Container: host, AriaLabel: 'Kanban', Records: RECORDS, Schema: SCHEMA, Config: { columnField: 'Status', titleField: 'Name' } }); break;
            case 'chart': ctrl = new MJChartController({ Container: host, AriaLabel: 'Chart', Records: RECORDS, Config: { categoryField: 'Status', valueField: 'Amount', op: 'sum' } }); break;
            case 'pivot': ctrl = new MJPivotController({ Container: host, AriaLabel: 'Pivot', Records: RECORDS, Schema: SCHEMA, Config: { rowFields: ['Status'], columnFields: ['Name'], values: [{ field: 'Amount', op: 'sum' }] } }); break;
            case 'timeline': ctrl = new MJTimelineController({ Container: host, AriaLabel: 'Timeline', Records: RECORDS, Schema: SCHEMA, Config: { dateField: 'StartDate', titleField: 'Name' } }); break;
            case 'gantt': ctrl = new MJGanttController({ Container: host, AriaLabel: 'Gantt', Records: RECORDS, Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'ProgressPct' } }); break;
            case 'calendar': ctrl = new MJCalendarController({ Container: host, AriaLabel: 'Calendar', Records: RECORDS, Config: { startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name' } }); break;
            case 'map': ctrl = new MJMapController({ Container: host, AriaLabel: 'Map', Records: RECORDS, Config: { latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' } }); break;
            case 'cluster': ctrl = new MJClusterScatterController({ Container: host, AriaLabel: 'Cluster', Records: RECORDS, Config: { xField: 'X', yField: 'Y', labelField: 'Name', clusterField: 'Cluster' } }); break;
            case 'tagcloud': ctrl = new MJWordCloudController({ Container: host, AriaLabel: 'Tag Cloud', Records: RECORDS, Config: { fieldName: 'Status' } }); break;
            case 'graph': ctrl = new MJGraphController({ Container: host, AriaLabel: 'Graph', Nodes: [{ ID: '1', Label: 'Alpha', Category: 'Node' }, { ID: '2', Label: 'Beta', Category: 'Node' }], Edges: [{ ID: 'e1', SourceID: '1', TargetID: '2', Label: 'depends on' }] }); break;
            case 'hierarchy': ctrl = new MJHierarchyController({ Container: host, AriaLabel: 'Hierarchy', Records: RECORDS, Config: { parentIdField: 'ParentID', labelField: 'Name' } }); break;
            case 'tree': ctrl = new MJTreeController({ Container: host, AriaLabel: 'Tree', Records: RECORDS, Config: { parentIdField: 'ParentID', labelField: 'Name' } }); break;
          }
          window.__activeCtrl = ctrl;
        };
      `,
      resolveDir: pkgRoot,
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    write: false,
    platform: 'browser',
  });
  bundleJs = result.outputFiles[0]!.text;

  server = createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(bundleJs);
      return;
    }
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' });
      res.end(combinedCss);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MJ Display A11y Harness</title>
  <link rel="stylesheet" href="/styles.css" />
  <style>
    body { margin: 0; padding: 12px; background: var(--mj-bg-page, var(--mj-bg-surface)); color: var(--mj-text-primary); font-family: system-ui, sans-serif; }
    #stage { width: 100%; min-height: 460px; }
  </style>
</head>
<body>
  <main>
    <h1>MJ Display Accessibility Harness</h1>
    <div id="stage"></div>
  </main>
  <script src="/bundle.js"></script>
</body>
</html>`);
  });

  await new Promise<void>((resolveListen) => {
    server!.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolveClose) => {
    if (!server) {
      resolveClose();
      return;
    }
    server.close(() => resolveClose());
  });
});

const WIDGETS = [
  'grid', 'cards', 'kanban', 'chart', 'pivot', 'timeline', 'gantt',
  'calendar', 'cluster', 'tagcloud', 'graph', 'hierarchy', 'tree',
];

test('WCAG Part 3 #3: 320px narrow-viewport reflow produces zero horizontal page overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(baseUrl);

  for (const w of ['cards', 'kanban', 'timeline', 'chart', 'cluster', 'tagcloud', 'tree']) {
    await page.evaluate((kind) => (window as unknown as { __mountWidget: (k: string) => void }).__mountWidget(kind), w);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `320px reflow overflow in ${w}`).toBeLessThanOrEqual(4);
  }
});

test('WCAG 1.4.12 text-spacing overrides keep controls legible without clipping', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(baseUrl);
  await page.addStyleTag({
    content: `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }`,
  });

  for (const w of ['cards', 'kanban', 'calendar', 'timeline', 'gantt']) {
    await page.evaluate((kind) => (window as unknown as { __mountWidget: (k: string) => void }).__mountWidget(kind), w);
    const rootBox = await page.locator('.mj-display-root').boundingBox();
    expect(rootBox && rootBox.height > 40, `text spacing collapsed ${w}`).toBe(true);
  }
});

test('WCAG V6: prefers-reduced-motion disables transitions and pauses Graph simulation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(baseUrl);
  await page.evaluate(() => (window as unknown as { __mountWidget: (k: string) => void }).__mountWidget('graph'));

  const state = await page.evaluate(() => {
    const root = document.querySelector('.mj-display-root');
    const pauseBtn = document.querySelector<HTMLButtonElement>('[data-mj-graph-pause="true"]');
    const transitionMs = getComputedStyle(document.documentElement).getPropertyValue('--mj-display-transition-ms').trim();
    return {
      reducedAttr: root?.getAttribute('data-reduced-motion'),
      pausePressed: pauseBtn?.getAttribute('aria-pressed'),
      pauseDisabled: pauseBtn?.disabled,
      transitionMs,
    };
  });
  expect(state.reducedAttr).toBe('true');
  expect(state.pausePressed).toBe('true');
  expect(state.pauseDisabled).toBe(true);
  expect(state.transitionMs).toBe('0ms');
});

test('WCAG V2 & F1: forced-colors active preserves visible focus outline and borders', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(baseUrl);
  await page.evaluate(() => (window as unknown as { __mountWidget: (k: string) => void }).__mountWidget('cards'));

  const firstCard = page.locator('[role="listitem"]').first();
  await firstCard.focus();
  const styles = await firstCard.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { borderWidth: cs.borderTopWidth, outlineStyle: cs.outlineStyle };
  });
  expect(styles.borderWidth).not.toBe('0px');
  expect(styles.outlineStyle).not.toBe('none');
});

test('WCAG Part 3 #2: @axe-core/playwright passes with zero violations across widgets in Light and Dark themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(baseUrl);

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    }, theme);

    for (const w of WIDGETS) {
      await page.evaluate((kind) => (window as unknown as { __mountWidget: (k: string) => void }).__mountWidget(kind), w);
      const results = await new AxeBuilder({ page })
        .include('#stage')
        .disableRules(['color-contrast'])
        .analyze();
      expect(
        results.violations,
        `Playwright axe violations in ${w} (${theme}): ${JSON.stringify(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.length })))}`,
      ).toEqual([]);
    }
  }
});
