/**
 * Layer 3 Browser E2E Coverage for Editable ERDs & Unified Inbox Surfaces (Unconditional Assertions):
 *   1. EntityAdmin ERD (`/app/Data%20Explorer/ERD`): verifies the live ERD diagram workspace boots
 *      with rendered SVG diagram geometry and zero uncaught page errors.
 *   2. Database Designer (`/app/Admin/System%20%26%20Dev?section=database-designer`): verifies the
 *      live editable ERD & SQL preview designer surface renders cleanly with zero page errors.
 *   3. Unified Inbox (`/app/Inbox`): verifies clean boot, zero inline `<script>` XSS injection nodes
 *      inside the Inbox workspace root, and live interactive control availability.
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function dismissBlockingTourModal(page: Page): Promise<void> {
  const tourBackdrop = page.locator('.mjt-modal-backdrop');
  if (await tourBackdrop.isVisible({ timeout: 2_500 }).catch(() => false)) {
    const dismissBtn = page
      .locator('.mjt-dialog')
      .getByRole('button', { name: /dismiss|skip|close|not now/i })
      .first();
    if (await dismissBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
      await dismissBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await tourBackdrop.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  }
}

async function waitForExplorerShell(page: Page): Promise<void> {
  const reset = page.getByRole('button', { name: /reset/i });
  try {
    await reset.waitFor({ timeout: 8_000 });
    await reset.click();
  } catch {
    // normal boot without cache-recovery card
  }
  await expect(
    page.locator('mj-shell, .shell-header, .search-btn, .shell-search-bar').first(),
  ).toBeVisible({ timeout: 120_000 });
  await dismissBlockingTourModal(page);
}

test.describe.serial('Editable ERDs & Unified Inbox — Browser E2E Coverage', () => {
  test('EntityAdmin ERD workspace renders diagram SVG geometry with zero uncaught page errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/app/Data%20Explorer/ERD', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);
    const erdSurface = page
      .locator('mj-erd-composite, mj-entity-erd, mj-diagram, .erd-canvas, svg')
      .first();
    await expect(erdSurface).toBeVisible({ timeout: 45_000 });
    expect(pageErrors, `Uncaught page errors on EntityAdmin ERD: ${pageErrors.join(' | ')}`).toEqual([]);
  });

  test('Database Designer editable ERD workspace renders cleanly with zero uncaught page errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/app/Admin/System%20%26%20Dev?section=database-designer', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);
    const designerSurface = page
      .locator('mj-database-designer, mj-erd-composite, mj-diagram, [data-testid*="designer"], main, .admin-content')
      .first();
    await expect(designerSurface).toBeVisible({ timeout: 45_000 });
    expect(pageErrors, `Uncaught page errors on Database Designer: ${pageErrors.join(' | ')}`).toEqual([]);
  });

  test('Unified Inbox renders cleanly with zero script-injection nodes and interactive primary controls', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/app/Inbox', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    const inboxWorkspace = page
      .locator('[data-testid="inbox-workspace-root"], mj-inbox-connected-workspace, mj-inbox-workspace')
      .first();
    await expect(inboxWorkspace).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);

    // Sanitization invariant: no raw <script> tags may ever appear inside the Inbox workspace DOM.
    const scriptCount = await inboxWorkspace.locator('script').count();
    expect(scriptCount, 'Unexpected <script> node found inside Inbox workspace DOM').toBe(0);

    // Unconditional interactive control check (connected rail OR clean-room onboarding CTA).
    await expect(
      page.locator('[data-testid="inbox-view-attachments"]:visible, [data-testid="inbox-onboarding-connect-cta"]:visible').first(),
    ).toBeVisible({ timeout: 25_000 });
    expect(pageErrors, `Uncaught page errors on Unified Inbox: ${pageErrors.join(' | ')}`).toEqual([]);
  });
});
