/**
 * ════════════════════════════════════════════════════════════════════════════
 *  MJ Pages — server-side rendering against a running MJAPI
 * ════════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS COVERS (public, pre-auth — no signed-in profile needed):
 *   • A published page renders 200 at `${PW_API_URL}/pages/<slug>` with zero console errors,
 *     zero page errors, and zero CSP violations.
 *   • The `Content-Security-Policy` nonce matches every inline <style>/<script> nonce and
 *     rotates on every request.
 *   • BrandKit `--mj-page-*` custom properties are compiled onto :root.
 *   • Every lazy `<mj-page-island>` reaches `data-island-state="hydrated"` on intersection with real
 *     interactive DOM (form inputs + submit, checkout CTA, widget disclosure controls, mounted
 *     custom element) and no `.mjp-island-fallback` left behind; no raw Markdown in visible text.
 *   • Optional: a split-tested page renders its assigned arm on the first byte (no flash of the
 *     control copy) when PW_PAGES_SPLIT_SLUG + PW_PAGES_CONTROL_TEXT are set.
 *
 * The same assertions run offline (ephemeral router + in-memory world, no MJAPI) in
 * packages/MJServer/src/__tests__/pages/PagesPlaywrightRender.e2e.mjs.
 *
 * PREREQUISITES (NOT started by these tests):
 *   • MJAPI running (default http://localhost:4001 — override PW_API_URL).
 *   • A published MJ Page; set PW_PAGES_SLUG to its slug (the spec is skipped otherwise).
 *
 * RUN:
 *   PW_PAGES_SLUG=spring-gala npx playwright test --config e2e/playwright.config.ts e2e/specs/pages-ssr-render.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 */
import { test, expect, type Locator, type Page } from '@playwright/test';

const API_URL = (process.env.PW_API_URL ?? 'http://localhost:4001').replace(/\/+$/, '');
const SLUG = process.env.PW_PAGES_SLUG ?? '';
const SPLIT_SLUG = process.env.PW_PAGES_SPLIT_SLUG ?? '';
const CONTROL_TEXT = process.env.PW_PAGES_CONTROL_TEXT ?? '';
/** A desktop browser UA: headless Chromium's default UA is treated as a bot (served control, not assigned). */
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

test.use({ userAgent: BROWSER_UA });

declare global {
  interface Window {
    __mjReportCsp(violation: string): void;
    __sawControl: boolean;
  }
}

interface PageProblems {
  ConsoleErrors: string[];
  PageErrors: string[];
  CspViolations: string[];
}

async function monitor(page: Page): Promise<PageProblems> {
  const problems: PageProblems = { ConsoleErrors: [], PageErrors: [], CspViolations: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.ConsoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => problems.PageErrors.push(err.message));
  await page.exposeFunction('__mjReportCsp', (violation: string) => problems.CspViolations.push(violation));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__mjReportCsp(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return problems;
}

/**
 * Asserts the hydrated island holds real interactive DOM for its kind. Islands whose `data-island-src`
 * module owns rendering (via `mount`/`hydrate`) only have to be non-empty.
 */
async function expectInteractiveIsland(island: Locator): Promise<void> {
  const kind = await island.getAttribute('data-island-kind');
  if (await island.getAttribute('data-island-src')) {
    expect(await island.evaluate((el) => el.childElementCount)).toBeGreaterThan(0);
    return;
  }
  switch (kind) {
    case 'form': {
      const form = island.locator('form.mjp-island-form');
      await expect(form).toHaveCount(1);
      expect(await form.locator('input, textarea').count()).toBeGreaterThan(0);
      await expect(form.locator('label[for]').first()).toBeVisible();
      await expect(form.locator('button[type="submit"]')).toBeEnabled();
      break;
    }
    case 'checkout':
      await expect(island.locator('.mjp-island-checkout[data-checkout-state="ready"] button[data-mj-checkout]')).toBeEnabled();
      break;
    case 'widget': {
      const toggle = island.locator('button[aria-controls]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(island.locator('.mjp-widget-panel')).toBeVisible();
      break;
    }
    case 'custom': {
      const component = await island.getAttribute('data-island-component');
      if (component) await expect(island.locator(component)).toHaveCount(1);
      else await expect(island.locator('.mjp-island-slot')).toHaveCount(1);
      break;
    }
    default:
      throw new Error(`Unexpected island kind '${kind}'.`);
  }
}

function nonceFrom(csp: string | undefined): string {
  const match = /'nonce-([^']+)'/.exec(csp ?? '');
  expect(match, `CSP carries a nonce: ${csp}`).not.toBeNull();
  return match![1];
}

test.describe('MJ Pages SSR', () => {
  test.skip(!SLUG, 'Set PW_PAGES_SLUG to a published MJ Page slug to run.');

  test('renders a published page with a nonce-matched strict CSP and no errors', async ({ page }) => {
    const problems = await monitor(page);
    const response = await page.goto(`${API_URL}/pages/${SLUG}`, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    const csp = response!.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("'strict-dynamic'");
    const nonce = nonceFrom(csp);
    const html = await response!.text();
    const inline = [...html.matchAll(/<(?:style|script)[^>]*\snonce="([^"]+)"/g)].map((m) => m[1]);
    expect(inline.length).toBeGreaterThan(0);
    expect(new Set(inline)).toEqual(new Set([nonce]));

    const again = await page.request.get(`${API_URL}/pages/${SLUG}`);
    expect(nonceFrom(again.headers()['content-security-policy'])).not.toBe(nonce);

    const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mj-page-primary').trim());
    expect(primary).toMatch(/^#[0-9a-f]{6}$/);

    const islands = page.locator('mj-page-island');
    for (let i = 0; i < (await islands.count()); i++) {
      const island = islands.nth(i);
      await island.scrollIntoViewIfNeeded();
      await expect(island).toHaveAttribute('data-island-state', 'hydrated');
      await expect(island.locator('.mjp-island-fallback')).toHaveCount(0);
      await expectInteractiveIsland(island);
    }
    await expect(page.locator('.mjp-island-fallback')).toHaveCount(0);
    const text = await page.evaluate(() => document.body.innerText);
    expect(text).not.toMatch(/\*\*|##|```/);
    expect(problems).toEqual({ ConsoleErrors: [], PageErrors: [], CspViolations: [] });
  });

  test('serves the assigned split-test arm on the first byte', async ({ page }) => {
    test.skip(!SPLIT_SLUG || !CONTROL_TEXT, 'Set PW_PAGES_SPLIT_SLUG and PW_PAGES_CONTROL_TEXT to run.');
    await page.addInitScript((control: string) => {
      window.__sawControl = false;
      new MutationObserver(() => {
        if (document.documentElement.textContent?.includes(control)) window.__sawControl = true;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    }, CONTROL_TEXT);
    const response = await page.goto(`${API_URL}/pages/${SPLIT_SLUG}`, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);
    expect(response!.headers()['cache-control']).toBe('private, no-store');
    const variant = await page.evaluate(() => document.body.dataset['variantKey'] ?? null);
    const html = await response!.text();
    if (variant) {
      expect(html).not.toContain(CONTROL_TEXT);
      expect(await page.evaluate(() => window.__sawControl)).toBe(false);
    }
  });
});
