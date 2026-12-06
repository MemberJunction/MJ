import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildG6HarnessBundle } from './harness/build-harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');
const artifactsDir = resolve(here, '__artifacts__');

let server: Server;
let baseUrl = '';

function attachPageDiagnostics(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      consoleErrors.push(`HTTP ${res.status()} ${res.url()}`);
    }
  });
  page.on('requestfailed', (req) => {
    consoleErrors.push(`Request failed: ${req.url()} (${req.failure()?.errorText ?? 'unknown'})`);
  });
  return { pageErrors, consoleErrors };
}

test.describe('Gate G6 — Playwright + @axe-core/playwright across Angular, Web React, and ComponentSpec', () => {
  test.beforeAll(async () => {
    mkdirSync(artifactsDir, { recursive: true });
    const bundlePath = await buildG6HarnessBundle();
    const indexHtml = readFileSync(resolve(here, 'harness', 'index.html'), 'utf8');
    const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
    const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');
    const bundleJs = readFileSync(bundlePath, 'utf8');

    server = createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0];
      if (url === '/' || url === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(indexHtml);
        return;
      }
      if (url === '/styles/tokens.css') {
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        res.end(tokensCss);
        return;
      }
      if (url === '/styles/primitives.css') {
        res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        res.end(primitivesCss);
        return;
      }
      if (url === '/harness.bundle.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end(bundleJs);
        return;
      }
      if (url === '/favicon.ico') {
        res.writeHead(204, { 'content-length': '0' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolveListen();
      });
    });
  });

  test.afterAll(async () => {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  });

  test('verifies 0 pageErrors, 0 consoleErrors, 0 axe violations (light + dark), roving keyboard, Tier 3 isolation, and screenshots', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachPageDiagnostics(page);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('body[data-harness-ready="true"]');

    // Verify all 3 web surfaces mounted cleanly & P12 ComponentSpec isolation held
    await expect(page.locator('#ng-outer-surface')).toBeVisible();
    await expect(page.locator('#react-outer-surface')).toBeVisible();
    await expect(page.locator('#spec-row-mem-101')).toBeVisible();
    await expect(page.locator('[data-testid="colliding-user-surface"]')).toHaveCount(0);

    // Verify Wave 1 primitives rendered across Angular, React, and ComponentSpec
    await expect(page.locator('#ng-wave1-badge')).toHaveClass(/\bmj-badge-solid\b/);
    await expect(page.locator('#react-wave1-badge')).toHaveClass(/\bmj-badge-subtle\b/);
    await expect(page.locator('#ng-wave1-stat-tile')).toHaveClass(/\bmj-stat-tile-compact\b/);
    await expect(page.locator('#react-wave1-stat-tile')).toHaveClass(/\bmj-stat-tile-compact\b/);
    await expect(page.locator('#spec-active-members-tile')).toHaveClass(/\bmj-stat-tile\b/);
    await expect(page.locator('#ng-wave1-icon')).toHaveAttribute('role', 'img');
    await expect(page.locator('#react-wave1-icon')).toHaveAttribute('role', 'img');

    // Desktop no-drag check on interactive Wave 1 Card & StatTile
    await expect(page.locator('#ng-wave1-card')).toHaveCSS('-webkit-app-region', 'no-drag');
    await expect(page.locator('#react-wave1-card')).toHaveCSS('-webkit-app-region', 'no-drag');
    await expect(page.locator('#ng-wave1-stat-tile')).toHaveCSS('-webkit-app-region', 'no-drag');
    await expect(page.locator('#react-wave1-stat-tile')).toHaveCSS('-webkit-app-region', 'no-drag');

    // Sunken surface suppresses interactive/selected classes
    const ngSunken = page.locator('#ng-nested-sunken');
    await expect(ngSunken).toHaveClass(/\bmj-surface-sunken\b/);
    await expect(ngSunken).not.toHaveClass(/\bis-selected\b/);
    await expect(ngSunken).not.toHaveClass(/\bmj-surface-interactive\b/);

    // Tier 3 --mj-surface-bg override on outer surface does not bleed into nested surface
    const beforeSunkenBg = await ngSunken.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.locator('#ng-outer-surface').evaluate((el) => {
      el.style.setProperty('--mj-surface-bg', 'oklch(0.95 0.04 25)');
    });
    await expect(ngSunken).toHaveCSS('background-color', beforeSunkenBg);
    await page.locator('#ng-outer-surface').evaluate((el) => {
      el.style.removeProperty('--mj-surface-bg');
    });

    // Desktop no-drag check on interactive rows
    await expect(page.locator('#react-row-mem-101')).toHaveCSS('-webkit-app-region', 'no-drag');

    // Keyboard roving focus across Angular, React, and ComponentSpec listboxes
    const ngRows = page.locator('mj-workspace-member-surface mj-row[role="option"]');
    await expect(ngRows.nth(0)).toHaveAttribute('tabindex', '0');
    await expect(ngRows.nth(1)).toHaveAttribute('tabindex', '-1');
    await ngRows.nth(0).focus();
    await page.keyboard.press('ArrowDown');
    await expect(ngRows.nth(1)).toBeFocused();
    await expect(ngRows.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
    await expect(ngRows.nth(0)).toBeFocused();

    const reactRows = page.locator('#react-outer-surface .mj-row[role="option"]');
    await reactRows.nth(0).focus();
    await page.keyboard.press('ArrowDown');
    await expect(reactRows.nth(1)).toBeFocused();

    const specRows = page.locator('#component-spec-root .mj-row[role="option"]');
    await specRows.nth(0).focus();
    await page.keyboard.press('ArrowDown');
    await expect(specRows.nth(1)).toBeFocused();

    // Wait for 150ms CSS transition to settle before light-mode Axe audit & screenshot
    await page.waitForTimeout(250);
    const lightAxe = await new AxeBuilder({ page }).analyze();
    expect(lightAxe.violations).toEqual([]);
    await page.screenshot({
      path: resolve(artifactsDir, 'g6-surfaces-light-desktop.png'),
      fullPage: true,
    });

    // Dark theme toggle + wait for 150ms CSS transition to settle + Axe audit + screenshot
    await page.click('#toggle-theme-btn');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.waitForTimeout(250);
    const darkAxe = await new AxeBuilder({ page }).analyze();
    expect(darkAxe.violations).toEqual([]);
    await page.screenshot({
      path: resolve(artifactsDir, 'g6-surfaces-dark-desktop.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('verifies @media (pointer: coarse) enforces >= 44px touch target height and captures mobile screenshot', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const { pageErrors, consoleErrors } = attachPageDiagnostics(page);

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('body[data-harness-ready="true"]');

    const rowHeight = await page.locator('#react-row-mem-101').evaluate((el) => el.getBoundingClientRect().height);
    expect(rowHeight).toBeGreaterThanOrEqual(44);

    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    await page.screenshot({
      path: resolve(artifactsDir, 'g6-surfaces-coarse-mobile.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    await context.close();
  });
});
