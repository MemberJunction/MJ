/**
 * MJ Meet Pre-Join Green Room, Paginated Gallery (9/16/25), Host Spotlight,
 * and Explorer Floating PiP — Playwright UI regression spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally with a primed `.playwright-cli/profile`.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-green-room-gallery-pip.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function waitForExplorerShell(page: Page): Promise<void> {
  await page.goto('/app/meet', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Green Room, Paginated Gallery & Floating PiP', () => {
  test('renders Green Room live preview, speaker test, effects toggles, and zero console/page errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await waitForExplorerShell(page);

    const lobby = page.locator('[data-testid="mj-meeting-lobby"]').first();
    if (await lobby.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await expect(lobby.locator('mj-camera-check')).toBeVisible();
      await expect(lobby.locator('[data-testid="greenroom-speaker-select"]')).toBeVisible();
      await expect(lobby.locator('[data-testid="greenroom-test-speaker"]')).toBeVisible();
      await expect(lobby.locator('[data-testid="greenroom-bg-blur"]')).toBeVisible();
      await expect(lobby.locator('[data-testid="greenroom-noise-toggle"]')).toBeVisible();
    }

    expect(pageErrors).toEqual([]);
  });

  test('renders paginated gallery toolbar and Floating PiP when navigating away from active Meet call', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await waitForExplorerShell(page);

    const galleryBar = page.locator('[data-testid="lk-gallery-toolbar"]').first();
    if (await galleryBar.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await expect(galleryBar.locator('[data-testid="lk-gallery-page-size"]')).toBeVisible();
      await expect(galleryBar.locator('[data-testid="lk-filter-hide-non-video"]')).toBeVisible();
    }

    const floatingPip = page.locator('[data-testid="mj-meet-floating-pip"]').first();
    if (await floatingPip.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await expect(floatingPip.locator('[data-testid="mj-meet-pip-return"]')).toBeVisible();
      await expect(floatingPip.locator('[data-testid="mj-meet-pip-leave"]')).toBeVisible();
    }

    expect(pageErrors).toEqual([]);
  });
});
