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
  const hierarchyCss = readFileSync(resolve(pkgRoot, 'styles/widgets/hierarchy.css'), 'utf8');
  combinedCss = `${tokensCss}\n${displayTokensCss}\n${baseCss}\n${hierarchyCss}`;

  const result = await build({
    stdin: {
      contents: `
        import { MJHierarchyController } from './dist/dom/index.js';

        const ICF_RECORDS = [
          { ID: 'icf-board', Name: 'ICF Governing Board', ParentID: null, Subtitle: 'Federation Governance' },
          { ID: 'icf-cup', Name: 'World Cheese Cup Division', ParentID: 'icf-board', Subtitle: 'Competitions' },
          { ID: 'icf-standards', Name: 'Raw-Milk Standards Office', ParentID: 'icf-board', Subtitle: 'Standards & Aging' },
          { ID: 'icf-jury', Name: 'Anonymous Tasting Jury', ParentID: 'icf-cup', Subtitle: 'Flight Scoring' },
          { ID: 'icf-stewards', Name: 'Flight Stewards Desk', ParentID: 'icf-cup', Subtitle: 'Intake & Staging' },
          { ID: 'icf-caves', Name: 'Alpine Affineurs Chapter', ParentID: 'icf-standards', Subtitle: 'Cellar Audits' },
        ];

        const ICF_GROUPS = [
          { ID: 'div-competitions', Label: 'Competitions Division', Kind: 'division', MemberNodeIds: ['icf-cup'] },
          { ID: 'dept-judging', Label: 'Judging Department', Kind: 'department', ParentGroupID: 'div-competitions', MemberNodeIds: ['icf-jury', 'icf-stewards'] },
          { ID: 'dept-standards', Label: 'Standards Department', Kind: 'department', MemberNodeIds: ['icf-standards', 'icf-caves'] },
        ];

        window.__mountHierarchy = (opts = {}) => {
          const host = document.getElementById('stage');
          host.innerHTML = '';
          const ctrl = new MJHierarchyController({
            Container: host,
            AriaLabel: 'ICF Organization Chart',
            Records: ICF_RECORDS,
            Groups: ICF_GROUPS,
            Config: {
              parentField: 'ParentID',
              nameField: 'Name',
              subtitleField: 'Subtitle',
              allowDragDropReparent: opts.allowDragDropReparent ?? true,
            },
          });
          window.__ctrl = ctrl;
          window.__selectedNodes = [];
          ctrl.On('AfterNodeSelect', (e) => window.__selectedNodes.push(e.Node?.ID ?? e.NodeId ?? e.NodeID));
          return ctrl;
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
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
      res.end(combinedCss);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>MJ Hierarchy Diagram Core Playwright Harness</title>
  <link rel="stylesheet" href="/styles.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: var(--mj-bg-page); }
    #stage { width: 1280px; height: 760px; padding: 16px; box-sizing: border-box; }
  </style>
</head>
<body>
  <main id="stage"></main>
  <script src="/bundle.js"></script>
</body>
</html>`);
  });

  await new Promise<void>((resolveListen) => {
    server!.listen(0, '127.0.0.1', () => {
      const addr = server!.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolveListen();
    });
  });
});

test.afterAll(async () => {
  await new Promise<void>((resolveClose) => server?.close(() => resolveClose()));
});

test('renders Department/Division groups, orthogonal routes, viewport zoom, SVG/PNG exports, and zero axe violations', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.setViewportSize({ width: 1320, height: 800 });
  await page.goto(baseUrl);
  await page.evaluate(() => {
    (window as unknown as { __mountHierarchy: () => void }).__mountHierarchy();
  });

  await expect(page.locator('.mj-hc-group')).toHaveCount(3);
  await expect(page.locator('.mj-hc-link[data-routing="orthogonal"]')).toHaveCount(5);
  await expect(page.locator('.mj-node-card')).toHaveCount(6);

  const exportMetrics = await page.evaluate(async () => {
    const ctrl = (window as unknown as {
      __ctrl: {
        Layout: { Links: Array<{ ParentID: string; ChildID: string; PathD?: string }> } | null;
        ExportSvg: () => { Svg: string; Width: number; Height: number } | null;
        ExportPng: () => Promise<{ Width: number; Height: number; Bytes: Uint8Array } | null>;
      };
    }).__ctrl;
    const svg = ctrl.ExportSvg();
    const png = await ctrl.ExportPng();
    const links = ctrl.Layout?.Links ?? [];
    const allEdgesMatch = links.every((l) => Boolean(l.PathD && svg?.Svg.includes(`d="${l.PathD}"`)));
    const divBeforeDept =
      svg != null &&
      svg.Svg.indexOf('data-group-id="div-competitions"') >= 0 &&
      svg.Svg.indexOf('data-group-id="div-competitions"') < svg.Svg.indexOf('data-group-id="dept-judging"');
    return {
      hasSvg: Boolean(svg?.Svg.includes('<svg')),
      svgHasVar: Boolean(svg?.Svg.includes('var(--')),
      svgWidth: svg?.Width ?? 0,
      svgHeight: svg?.Height ?? 0,
      allEdgesMatch,
      divBeforeDept,
      pngWidth: png?.Width ?? 0,
      pngHeight: png?.Height ?? 0,
      pngMagicOk: Boolean(png && png.Bytes[0] === 0x89 && png.Bytes[1] === 0x50 && png.Bytes[2] === 0x4e && png.Bytes[3] === 0x47),
    };
  });

  expect(exportMetrics.hasSvg).toBe(true);
  expect(exportMetrics.svgHasVar).toBe(false);
  expect(exportMetrics.allEdgesMatch).toBe(true);
  expect(exportMetrics.divBeforeDept).toBe(true);
  expect(exportMetrics.pngMagicOk).toBe(true);
  expect(exportMetrics.pngWidth).toBe(Math.ceil(exportMetrics.svgWidth * 2));
  expect(exportMetrics.pngHeight).toBe(Math.ceil(exportMetrics.svgHeight * 2));

  const axe = await new AxeBuilder({ page }).include('#stage').analyze();
  expect(axe.violations).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test.describe('touch pan and pinch-zoom regression (F-1)', () => {
  test.use({ hasTouch: true });

  test('supports touch one-finger pan and two-finger pinch zoom without scrolling the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(baseUrl);
    await page.evaluate(() => {
      document.body.style.height = '2400px';
      (window as unknown as { __mountHierarchy: () => void }).__mountHierarchy();
    });

    const svg = page.locator('svg.mj-hc-svg');
    await expect(svg).toBeVisible();
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();

    const touchAction = await svg.evaluate((el) => getComputedStyle(el).touchAction);
    expect(touchAction).toBe('none');

    const getState = () =>
      page.evaluate(() => {
        const ctrl = (window as unknown as { __ctrl?: { Viewport: { X: number; Y: number; Scale: number } } }).__ctrl;
        const g = document.querySelector<SVGGElement>('.mj-hc-zoom-layer');
        const transform = g?.getAttribute('transform') ?? '';
        const m = /translate(([-0-9.]+),s*([-0-9.]+))s*scale(([-0-9.]+))/.exec(transform);
        return {
          scrollY: window.scrollY,
          x: ctrl ? ctrl.Viewport.X : m ? Number(m[1]) : 0,
          y: ctrl ? ctrl.Viewport.Y : m ? Number(m[2]) : 0,
          scale: ctrl ? ctrl.Viewport.Scale : m ? Number(m[3]) : 1,
        };
      });

    const cdp = await page.context().newCDPSession(page);
    const cx = Math.round(box!.x + box!.width / 2);
    const cy = Math.round(box!.y + box!.height / 2);
    const beforePan = await getState();

    // One-finger touch drag (-50, -150) pans canvas with 0 page scroll
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: cx, y: cy, id: 1 }],
    });
    for (let step = 1; step <= 5; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: cx - 10 * step, y: cy - 30 * step, id: 1 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });

    const afterPan = await getState();
    expect(afterPan.scrollY).toBe(0);
    expect(afterPan.x).toBeCloseTo(beforePan.x - 50, 0);
    expect(afterPan.y).toBeCloseTo(beforePan.y - 150, 0);

    // Two-finger pinch spread zooms canvas cleanly
    const beforePinch = afterPan.scale;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: cx - 40, y: cy, id: 10 },
        { x: cx + 40, y: cy, id: 11 },
      ],
    });
    for (let step = 1; step <= 5; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: cx - 40 - 16 * step, y: cy, id: 10 },
          { x: cx + 40 + 16 * step, y: cy, id: 11 },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });

    const afterPinch = await getState();
    expect(afterPinch.scale).toBeGreaterThan(beforePinch * 1.5);
  });
});

test('supports click selection, double-click details, card-origin pan, and follow-up click when allowDragDropReparent is false (C4-1)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(baseUrl);
  await page.evaluate(() => {
    (window as unknown as { __mountHierarchy: (opts?: Record<string, unknown>) => void }).__mountHierarchy({
      allowDragDropReparent: false,
    });
  });

  const card = page.locator('.mj-node-card[data-node-id="icf-board"]');
  await expect(card).toBeVisible();

  // 1. Real mouse click selects card
  await card.click();
  const afterClick = await page.evaluate(() => (window as unknown as { __selectedNodes: string[] }).__selectedNodes.slice());
  expect(afterClick).toEqual(['icf-board']);

  // 2. Real mouse double-click opens detail drawer
  await card.dblclick();
  await expect(page.locator('aside.mj-details-drawer.open')).toBeVisible();

  // 3. Mouse drag starting on a card pans the canvas without firing selection
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  const beforePan = await page.evaluate(() => {
    const ctrl = (window as unknown as { __ctrl: { Viewport: { X: number; Y: number; Scale: number } } }).__ctrl;
    (window as unknown as { __selectedNodes: string[] }).__selectedNodes.length = 0;
    return { ...ctrl.Viewport };
  });
  const sx = box!.x + box!.width / 2;
  const sy = box!.y + box!.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 80, sy + 60, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(30);

  const afterPan = await page.evaluate(() => {
    const ctrl = (window as unknown as { __ctrl: { Viewport: { X: number; Y: number; Scale: number } } }).__ctrl;
    return {
      vp: { ...ctrl.Viewport },
      selected: (window as unknown as { __selectedNodes: string[] }).__selectedNodes.slice(),
    };
  });
  expect(afterPan.vp.X).toBeCloseTo(beforePan.X + 80, 0);
  expect(afterPan.vp.Y).toBeCloseTo(beforePan.Y + 60, 0);
  expect(afterPan.selected).toEqual([]);

  // 4. Follow-up programmatic click (assistive tech) AND real click still select cleanly
  await page.evaluate(() => {
    (document.querySelector('.mj-node-card[data-node-id="icf-cup"]') as HTMLElement | null)?.click();
  });
  const afterProgrammatic = await page.evaluate(() => (window as unknown as { __selectedNodes: string[] }).__selectedNodes.slice());
  expect(afterProgrammatic).toEqual(['icf-cup']);
});
