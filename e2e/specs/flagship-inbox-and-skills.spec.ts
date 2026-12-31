/**
 * Layer 3 Browser E2E Coverage for Flagship Surfaces (Unconditional Assertions — Zero Silent Skips):
 *   1. Unified Inbox (Waves 1–4): boots /app/Inbox, asserts Inbox workspace renders visibly.
 *      Note: on a clean-room CI database with no connected inbox accounts, this exercises the
 *      clean-room onboarding CTA (`inbox-onboarding-connect-cta`) rather than the connected
 *      Attachments view and Compose modal (which require a seeded connected inbox account).
 *   2. MJ: AI Skills Form: navigates to MJ: AI Skills entity view, asserts the data grid
 *      renders cleanly, and opens a Skill record form (existing row or New Skill toolbar action).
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
    page.locator('mj-shell, .shell-header, .search-btn, .shell-search-bar').first()
  ).toBeVisible({ timeout: 120_000 });
  await dismissBlockingTourModal(page);
}

test.describe.serial('Flagship surfaces — Unified Inbox & AI Skills', () => {
  test('Unified Inbox boots cleanly and renders either full rail (Attachments + Compose) or clean-room onboarding', async ({ page }) => {
    await page.goto('/app/Inbox', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    // 1. Inbox workspace root MUST render visibly
    const inboxWorkspace = page
      .locator('[data-testid="inbox-workspace-root"], mj-inbox-connected-workspace, mj-inbox-workspace')
      .first();
    await expect(inboxWorkspace).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);

    // 2. Unconditionally verify either connected Inbox rail (Attachments + Compose) OR clean-room onboarding CTA
    const attachmentsNav = page.locator('[data-testid="inbox-view-attachments"]:visible').first();
    const onboardingCta = page.locator('[data-testid="inbox-onboarding-connect-cta"]:visible').first();
    await expect(
      page.locator('[data-testid="inbox-view-attachments"]:visible, [data-testid="inbox-onboarding-connect-cta"]:visible').first()
    ).toBeVisible({ timeout: 25_000 });

    if (await attachmentsNav.isVisible().catch(() => false)) {
      await attachmentsNav.click();
      await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);

      const composeBtn = page.locator('[data-testid="inbox-compose-btn"]').first();
      await expect(composeBtn).toBeVisible({ timeout: 15_000 });
      await composeBtn.click();

      const composeSurface = page
        .locator('[data-testid="inbox-compose-to-input"], mj-inbox-compose-modal, [role="dialog"]')
        .first();
      await expect(composeSurface).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Escape');
    } else {
      await expect(onboardingCta).toBeEnabled({ timeout: 10_000 });
    }
  });

  test('MJ: AI Skills entity view loads and opens the AI Skill form unconditionally', async ({ page }) => {
    await page.goto('/resource/view/dynamic/MJ:%20AI%20Skills', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    await expect(page.locator('body')).not.toContainText(/entity.*not found|unhandled error|chunkloaderror/i);

    // 1. MJ: AI Skills entity view heading and New Record toolbar button MUST render visibly
    await expect(page.getByRole('heading', { name: /MJ: AI Skills/i }).first()).toBeVisible({ timeout: 45_000 });
    const newRecordBtn = page.getByRole('button', { name: /^New Record$/i }).first();
    await expect(newRecordBtn).toBeVisible({ timeout: 20_000 });

    // 2. Open the AI Skill form via New Record and assert the form surface mounts cleanly
    await newRecordBtn.click();
    await expect(
      page.locator('mj-ai-skill-form, mj-form-toolbar, mj-record-form-container, mj-form-field').first()
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);
  });
});
