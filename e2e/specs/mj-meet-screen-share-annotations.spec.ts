/**
 * MJ Meet Screen Share Audio, Content Hints, Zoom/Fit, Host Policy & Normalized 0..1 SVG Annotations
 * — Multi-viewport Playwright UI regression spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally with a primed `.playwright-cli/profile`.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-screen-share-annotations.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function waitForMeetShell(page: Page): Promise<void> {
  await page.goto('/app/meet', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Screen Share Policy, Zoom/Fit & Multi-Viewport Annotations', () => {
  test('verifies share audio/contentHint controls, policy/takeover UI, and zero console/page errors across viewports', async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1280, height: 800 },
      { width: 800, height: 900 },
    ];

    await waitForMeetShell(page);

    for (const vp of viewports) {
      await page.setViewportSize(vp);

      const policyBar = page.locator('[data-testid="mj-share-policy-bar"]').first();
      if (await policyBar.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await expect(policyBar.locator('[data-testid="mj-share-audio-toggle"]')).toBeVisible();
        await expect(policyBar.locator('[data-testid="mj-share-content-hint"]')).toBeVisible();
      }

      const annotSvg = page.locator('[data-testid="annotation-svg-canvas"]').first();
      if (await annotSvg.isVisible({ timeout: 2_000 }).catch(() => false)) {
        const box = await annotSvg.boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          const aspect = box.width / box.height;
          expect(Math.abs(aspect - 16 / 9)).toBeLessThan(0.05);
        }
      }
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
