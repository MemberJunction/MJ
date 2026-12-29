import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFocusHarnessBundle } from './harness/build-harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');
const artifactsDir = resolve(here, '__artifacts__');

const INTERACTIVE_PRIMITIVE_IDS = ['focus-surface', 'focus-row', 'focus-badge', 'focus-card', 'focus-stat-tile'] as const;

interface FocusStyleSnapshot {
  matchesFocusVisible: boolean;
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  outlineOffset: string;
  boxShadow: string;
  transitionDuration: string;
  transitionProperty: string;
}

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

async function readFocusStyles(page: Page, elementId: string): Promise<FocusStyleSnapshot> {
  return page.locator(`#${elementId}`).evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      matchesFocusVisible: el.matches(':focus-visible'),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      boxShadow: style.boxShadow,
      transitionDuration: style.transitionDuration,
      transitionProperty: style.transitionProperty,
    };
  });
}

async function startFocusServer(): Promise<{ httpServer: Server; url: string }> {
  const bundlePath = await buildFocusHarnessBundle();
  const focusHtml = readFileSync(resolve(here, 'harness', 'focus.html'), 'utf8');
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');
  const bundleJs = readFileSync(bundlePath, 'utf8');

  const routes: Record<string, { contentType: string; body: string }> = {
    '/': { contentType: 'text/html; charset=utf-8', body: focusHtml },
    '/focus.html': { contentType: 'text/html; charset=utf-8', body: focusHtml },
    '/styles/tokens.css': { contentType: 'text/css; charset=utf-8', body: tokensCss },
    '/styles/primitives.css': { contentType: 'text/css; charset=utf-8', body: primitivesCss },
    '/focus-harness.bundle.js': { contentType: 'application/javascript; charset=utf-8', body: bundleJs },
  };

  const httpServer = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/favicon.ico') {
      res.writeHead(204, { 'content-length': '0' });
      res.end();
      return;
    }
    const match = Object.prototype.hasOwnProperty.call(routes, path) ? routes[path] : undefined;
    if (match) {
      res.writeHead(200, { 'content-type': match.contentType });
      res.end(match.body);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const url = await new Promise<string>((resolveListen) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      resolveListen(`http://127.0.0.1:${port}`);
    });
  });
  return { httpServer, url };
}

test.describe('Forced-colors focus ring and reduced-motion transitions across all 5 interactive primitives', () => {
  test.beforeAll(async () => {
    mkdirSync(artifactsDir, { recursive: true });
    const started = await startFocusServer();
    server = started.httpServer;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  });

  test('renders non-transparent solid outline with 2px offset across all 5 primitives under forced-colors: active', async ({ page }) => {
    const { pageErrors, consoleErrors } = attachPageDiagnostics(page);

    await page.setViewportSize({ width: 800, height: 720 });
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('body[data-focus-harness-ready="true"]');

    for (const id of INTERACTIVE_PRIMITIVE_IDS) {
      await page.keyboard.press('Tab');
      const locator = page.locator(`#${id}`);
      await expect(locator).toBeFocused();

      const styles = await readFocusStyles(page, id);
      expect(styles.matchesFocusVisible).toBe(true);
      expect(styles.outlineStyle).not.toBe('none');
      expect(styles.outlineWidth).toBe('2px');
      expect(styles.outlineOffset).toBe('2px');
      expect(styles.outlineColor).not.toBe('rgba(0, 0, 0, 0)');
      expect(styles.outlineColor).not.toBe('transparent');
      expect(styles.boxShadow).toBe('none');
    }

    const forcedAxe = await new AxeBuilder({ page }).analyze();
    expect(forcedAxe.violations).toEqual([]);

    await page.screenshot({
      path: resolve(artifactsDir, 'forced-colors-focus-active.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('keeps transparent outline + box-shadow focus ring in light/dark modes and disables transitions for reduced-motion', async ({ page }) => {
    const { pageErrors, consoleErrors } = attachPageDiagnostics(page);

    await page.setViewportSize({ width: 800, height: 720 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('body[data-focus-harness-ready="true"]');

    for (const id of INTERACTIVE_PRIMITIVE_IDS) {
      await page.keyboard.press('Tab');
      await expect(page.locator(`#${id}`)).toBeFocused();

      const styles = await readFocusStyles(page, id);
      expect(styles.matchesFocusVisible).toBe(true);
      expect(styles.outlineStyle).toBe('solid');
      expect(styles.outlineWidth).toBe('2px');
      expect(styles.outlineOffset).toBe('2px');
      expect(styles.outlineColor).toBe('rgba(0, 0, 0, 0)');
      expect(styles.boxShadow).not.toBe('none');
      expect(styles.transitionProperty).not.toBe('none');
      const durations = styles.transitionDuration.split(',').map((d) => Number.parseFloat(d.trim()));
      expect(durations.length).toBeGreaterThan(0);
      expect(durations.every((d) => d > 0)).toBe(true);
    }

    await page.waitForTimeout(250);
    const lightAxe = await new AxeBuilder({ page }).analyze();
    expect(lightAxe.violations).toEqual([]);
    await page.screenshot({
      path: resolve(artifactsDir, 'forced-colors-focus-light.png'),
      fullPage: true,
    });

    await page.keyboard.press('Tab');
    await expect(page.locator('#toggle-theme-btn')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#focus-stat-tile')).toBeFocused();
    await page.waitForTimeout(250);

    const darkTileStyles = await readFocusStyles(page, 'focus-stat-tile');
    expect(darkTileStyles.matchesFocusVisible).toBe(true);
    expect(darkTileStyles.outlineColor).toBe('rgba(0, 0, 0, 0)');
    expect(darkTileStyles.boxShadow).not.toBe('none');

    const darkAxe = await new AxeBuilder({ page }).analyze();
    expect(darkAxe.violations).toEqual([]);
    await page.screenshot({
      path: resolve(artifactsDir, 'forced-colors-focus-dark.png'),
      fullPage: true,
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#focus-surface').focus();
    await expect(page.locator('#focus-surface')).toBeFocused();
    for (const id of INTERACTIVE_PRIMITIVE_IDS) {
      const styles = await readFocusStyles(page, id);
      if (id === 'focus-surface') {
        expect(styles.matchesFocusVisible).toBe(true);
      }
      expect(styles.transitionProperty).toBe('none');
      expect(styles.transitionDuration).toBe('0s');
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
