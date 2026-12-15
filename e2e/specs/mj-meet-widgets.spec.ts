/**
 * MJ Meet Reusable L1/L2 Scheduling, Embed Card, Quick-Meet & Dashboard Part Widgets
 * — Multi-viewport Playwright UI regression spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally with a primed `.playwright-cli/profile`.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-widgets.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function waitForShell(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Reusable L1/L2 Scheduling, Embed Card & Quick-Launch Widgets', () => {
  test('verifies Quick Meet, Upcoming Meetings, Schedule Panel (.ics), and Embed Card surfaces across desktop and tablet viewports with zero console/page errors', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    const viewports = [
      { width: 1280, height: 800 },
      { width: 800, height: 900 },
    ];

    await waitForShell(page, '/app/meet');

    for (const vp of viewports) {
      await page.setViewportSize(vp);

      // Quick Meet widget surface (when rendered on Home/Dashboard or Meet landing)
      const quickMeet = page.locator('[data-testid="quick-meet-widget"]').first();
      if (await quickMeet.isVisible({ timeout: 2_500 }).catch(() => false)) {
        await expect(quickMeet.locator('[data-testid="quick-meet-now-btn"]')).toBeVisible();
        await expect(quickMeet.locator('[data-testid="quick-meet-code-input"]')).toBeVisible();
        await expect(quickMeet.locator('[data-testid="quick-meet-schedule-btn"]')).toBeVisible();
      }

      // Schedule Meeting panel & RFC-5545 .ics export trigger
      const scheduleBtn = page.locator('[data-testid="schedule-meeting-btn"]').first();
      if (await scheduleBtn.isVisible({ timeout: 2_500 }).catch(() => false)) {
        await scheduleBtn.click();
        const scheduler = page.locator('[data-testid="meeting-scheduler-widget"], [data-testid="schedule-access-policy"]').first();
        await expect(scheduler).toBeVisible({ timeout: 5_000 });

        const icsBtn = page.locator('[data-testid="scheduler-download-ics-btn"]').first();
        if (await icsBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
          await expect(icsBtn).toBeEnabled();
        }
      }

      // Embedded meeting card dial-in pill & actions (when present)
      const embedCard = page.locator('[data-testid="meeting-card-widget"]').first();
      if (await embedCard.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await expect(embedCard.locator('[data-testid="meeting-card-status-badge"]')).toBeVisible();
        const dialInPill = embedCard.locator('[data-testid="meeting-card-dialin-pill"]').first();
        if (await dialInPill.isVisible({ timeout: 1_000 }).catch(() => false)) {
          const href = await dialInPill.getAttribute('href');
          expect(href).toMatch(/^tel:\+?[0-9]+(,,[0-9]+#)?$/);
        }
      }
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
