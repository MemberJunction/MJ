/**
 * ════════════════════════════════════════════════════════════════════════════
 *  MJ Pages composer (PagesResource → <mj-pages-workspace>) — Playwright UI tests
 * ════════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS COVERS (full Explorer composer flow, signed in):
 *   • The Pages resource opens with the chrome trio and the workspace page list.
 *   • New page → palette → add blocks → edit a prop → save draft (live validation is clean).
 *   • An unsafe prop (`javascript:` link) surfaces an UNSAFE_URL diagnostic and is fixed.
 *   • Add a split-test variant (B), override the hero headline, switch the sandboxed preview
 *     between control and B, and toggle desktop/mobile preview.
 *   • The WCAG contrast audit renders.
 *   • The Versions panel lists the draft; the publish drawer opens and can be cancelled.
 *   • The Domains panel opens with its editor (no writes performed).
 *   • Panel + selected page round-trip through ?panel= / ?page= deep links.
 *
 * SELECTORS: data-testid hooks in @memberjunction/ng-pages and the PagesResource template:
 *   pages-new-page, pw-*, pbe-*, pdp-* (see packages/Angular/Generic/pages/README.md).
 *
 * PREREQUISITES (NOT started by these tests):
 *   • MJAPI + MJExplorer running (PW_BASE_URL, default http://localhost:4201).
 *   • A nav item whose DriverClass is `PagesResource`, reachable at PW_PAGES_COMPOSER_PATH
 *     (for example `/app/Marketing/Pages`). The spec is skipped when it is not set.
 *   • A primed, signed-in profile at .playwright-cli/profile (see e2e/fixtures.ts).
 *   • Writes: creates one draft page named `E2E Composer <timestamp>` (never publishes).
 *
 * RUN:
 *   PW_PAGES_COMPOSER_PATH=/app/Marketing/Pages npx playwright test --config e2e/playwright.config.ts e2e/specs/pages-composer.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

const COMPOSER_PATH = process.env.PW_PAGES_COMPOSER_PATH ?? '';

async function openComposer(page: Page, query = ''): Promise<void> {
  await page.goto(`${COMPOSER_PATH}${query}`);
  await expect(page.locator('mj-pages-resource')).toBeVisible();
  await expect(page.locator('mj-pages-workspace')).toBeVisible();
}

async function switchPanel(page: Page, label: RegExp): Promise<void> {
  await page.locator('mj-pages-workspace button[role="tab"]').filter({ hasText: label }).click();
}

test.describe('MJ Pages composer', () => {
  test.skip(!COMPOSER_PATH, 'Set PW_PAGES_COMPOSER_PATH to the Explorer route of the Pages nav item.');
  test.describe.configure({ mode: 'serial' });

  const pageName = `E2E Composer ${Date.now()}`;

  test('creates a draft page from the palette with live validation', async ({ page }) => {
    await openComposer(page);
    await page.getByTestId('pw-new-page').click();
    await expect(page.getByTestId('pw-new-page-form')).toBeVisible();
    await page.getByTestId('pw-new-page-name').fill(pageName);
    await expect(page.getByTestId('pw-new-page-slug')).toHaveValue(/^e2e-composer-\d+$/);
    await page.getByTestId('pw-create-page').click();
    await expect(page.getByTestId('pw-page-item').filter({ hasText: pageName })).toBeVisible();

    await page.getByTestId('pbe-palette-item').and(page.locator('[data-block-type="hero"]')).click();
    await page.getByTestId('pbe-palette-item').and(page.locator('[data-block-type="cta"]')).click();
    await expect(page.getByTestId('pbe-block-row')).toHaveCount(2);

    await page.getByTestId('pbe-block-row').first().getByTestId('pbe-block-select').click();
    await page.locator('[data-prop="Headline"] [data-testid="pbe-prop-input"]').fill('Spring Gala 2027');

    await page.locator('[data-prop="CtaHref"] [data-testid="pbe-prop-input"]').fill('javascript:alert(1)');
    await expect(page.getByTestId('pbe-diagnostic').and(page.locator('[data-code="UNSAFE_URL"]'))).toBeVisible();
    await page.locator('[data-prop="CtaHref"] [data-testid="pbe-prop-input"]').fill('/rsvp');
    await expect(page.getByTestId('pbe-diagnostics-clean')).toBeVisible();

    await expect(page.getByTestId('pbe-contrast')).toBeVisible();
    await expect(page.getByTestId('pbe-contrast-check').first()).toBeVisible();

    await page.getByTestId('pbe-block-row').nth(1).getByTestId('pbe-block-up').click();
    await expect(page.getByTestId('pbe-block-row').first()).toHaveAttribute('data-block-id', /cta/);

    await page.getByTestId('pw-save-draft').click();
    await expect(page.getByTestId('pw-status-message')).toBeVisible();
    await expect(page.getByTestId('pw-dirty')).toHaveCount(0);
  });

  test('adds a split-test variant and previews each arm in the sandboxed iframe', async ({ page }) => {
    await openComposer(page);
    await page.getByTestId('pw-page-filter').fill(pageName);
    await page.getByTestId('pw-page-item').filter({ hasText: pageName }).click();

    await page.getByTestId('pbe-variant-new-key').fill('B');
    await page.getByTestId('pbe-variant-add').click();
    await expect(page.getByTestId('pbe-variant-editor')).toBeVisible();
    await page.getByTestId('pbe-variant-title').fill('Spring Gala — early bird');

    const frame = page.getByTestId('pw-preview-frame');
    await expect(frame).toHaveAttribute('sandbox', '');
    await expect(page.frameLocator('[data-testid="pw-preview-frame"]').locator('h1')).toContainText('Spring Gala 2027');

    await page.getByTestId('pw-preview-variant').selectOption('B');
    await expect(page.frameLocator('[data-testid="pw-preview-frame"]').locator('title')).toHaveText('Spring Gala — early bird');
    await expect(page).toHaveURL(/[?&]variant=B/);

    await page.getByTestId('pw-preview-mobile').click();
    await page.getByTestId('pw-preview-desktop').click();
    await page.getByTestId('pw-save-draft').click();
    await expect(page.getByTestId('pw-status-message')).toBeVisible();
  });

  test('lists versions and opens (then cancels) the publish drawer', async ({ page }) => {
    await openComposer(page);
    await page.getByTestId('pw-page-filter').fill(pageName);
    await page.getByTestId('pw-page-item').filter({ hasText: pageName }).click();
    await switchPanel(page, /versions/i);
    await expect(page).toHaveURL(/[?&]panel=versions/);
    await expect(page.getByTestId('pw-versions')).toBeVisible();
    // The Versions panel's own per-row Publish button (pw-open-publish only exists on the Compose panel).
    const draftRow = page.getByTestId('pw-version-row').filter({ has: page.getByTestId('pw-publish-version') }).first();
    await expect(draftRow).toBeVisible();
    await draftRow.getByTestId('pw-publish-version').click();
    await expect(page.getByTestId('pw-publish-drawer')).toBeVisible();
    await page.getByTestId('pw-cancel-publish').click();
    await expect(page.getByTestId('pw-publish-drawer')).toHaveCount(0);
  });

  test('opens the Domains panel without writing', async ({ page }) => {
    await openComposer(page, '?panel=domains');
    await expect(page.locator('mj-page-domains-panel')).toBeVisible();
    await page.getByTestId('pdp-new-domain').click();
    await expect(page.getByTestId('pdp-hostname')).toBeVisible();
    await expect(page.getByTestId('pdp-ssl')).toBeVisible();
    await expect(page.getByTestId('pdp-token')).not.toBeEmpty();
    await page.getByTestId('pdp-cancel').click();
  });

  test('round-trips the selected page and panel through query params', async ({ page }) => {
    await openComposer(page);
    await page.getByTestId('pw-page-filter').fill(pageName);
    const item = page.getByTestId('pw-page-item').filter({ hasText: pageName });
    const pageID = await item.getAttribute('data-page-id');
    await openComposer(page, `?page=${pageID}&panel=versions`);
    await expect(page.getByTestId('pw-versions')).toBeVisible();
    await expect(page.getByTestId('pw-page-item').and(page.locator(`[data-page-id="${pageID}"]`))).toHaveAttribute('aria-current', /true|page/);
  });
});
