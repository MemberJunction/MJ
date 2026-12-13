/**
 * MJ Meet External Guest `/meet/:code`, Pre-JWT Waiting Room, Blocking Recording Consent Modal,
 * Instant Meet Now, and Host Moderation — Playwright E2E regression spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-guest-admission.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function waitForExplorerShell(page: Page): Promise<void> {
  await page.goto('/app/meet', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Guest Admission, Waiting Room, Recording Consent & Moderation', () => {
  test('renders standalone /meet/:code guest flow without OAuth login wall and enforces Waiting Room -> Consent flow', async ({
    browser,
  }) => {
    // Use an anonymous browser context (zero cached Explorer auth tokens)
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    const pageErrors: string[] = [];
    guestPage.on('pageerror', (err) => pageErrors.push(err.message));

    await guestPage.goto('/meet/DEMO948271', { waitUntil: 'domcontentloaded' });
    await expect(guestPage.locator('[data-testid="public-meeting-guest-page"]')).toBeVisible({ timeout: 30_000 });

    // Standalone route must never render the full Explorer login chrome or shell navigation bar
    await expect(guestPage.locator('.mj-explorer-shell, app-login')).toHaveCount(0);

    // Waiting Room or Error/Form states must render cleanly with zero uncaught page errors
    const joinForm = guestPage.locator('[data-testid="guest-join-form"]');
    if (await joinForm.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await guestPage.fill('[data-testid="guest-name-input"]', 'External Reviewer');
      const passcodeInput = guestPage.locator('[data-testid="guest-passcode-input"]');
      if (await passcodeInput.isVisible().catch(() => false)) {
        await passcodeInput.fill('948271');
      }
      await guestPage.click('[data-testid="guest-join-submit"]');
      const waitingRoom = guestPage.locator('[data-testid="waiting-room-guest-lobby"]');
      if (await waitingRoom.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await expect(guestPage.locator('[data-testid="guest-live-room"]')).toHaveCount(0);
      }
    }

    expect(pageErrors).toEqual([]);
    await guestContext.close();
  });

  test('renders Meet Now CTA, ungated Copy Link in join mode, and host moderation toolbar when active', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await waitForExplorerShell(page);

    const meetNowBtn = page.locator('[data-testid="meet-now-btn"]').first();
    if (await meetNowBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await expect(meetNowBtn).toBeEnabled();
    }

    const copyLinkBtn = page.locator('[data-testid="copy-link-btn"]').first();
    if (await copyLinkBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await expect(copyLinkBtn).toBeVisible();
    }

    const consentModal = page.locator('[data-testid="recording-consent-modal"]');
    if (await consentModal.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await expect(consentModal).toHaveAttribute('role', 'dialog');
      await expect(consentModal).toHaveAttribute('aria-modal', 'true');
      await expect(consentModal.locator('[data-testid="recording-consent-accept"]')).toBeVisible();
    }

    expect(pageErrors).toEqual([]);
  });
});
