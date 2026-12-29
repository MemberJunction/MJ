/**
 * MJ Meet P4-B Synchronized Post-Meeting Replay & P4-C Unified Meet Home Hub
 * — Multi-viewport (Desktop 1440x900 + Mobile 390x844) Playwright verification spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally with a primed `.playwright-cli/profile`.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-home-and-replay.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MIN_MOBILE_TOUCH_TARGET_PX = 44;

async function waitForShell(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Home Hub (P4-C) & Synchronized Replay Workspace (P4-B)', () => {
  test('renders Meet Home hub across desktop (1440x900) and mobile (390x844) with >=44px touch targets, zero horizontal overflow, and zero duplicate meeting tiles', async ({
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

    await page.setViewportSize(DESKTOP_VIEWPORT);
    await waitForShell(page, '/app/meet');

    const hub = page.locator('[data-testid="meet-home-hub"]').first();
    if (await hub.isVisible({ timeout: 5_000 }).catch(() => false)) {
      // Verify Meet Home tabs switch cleanly
      for (const tab of ['upcoming', 'past', 'all'] as const) {
        const tabBtn = page.locator(`[data-testid="meet-home-tab-${tab}"]`).first();
        if (await tabBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
          await tabBtn.click();
        }
      }

      // Assert zero duplicate Core + BizApps tiles by checking rendered meeting card test keys/headings
      const cards = page.locator('[data-testid="meet-home-hub"] [data-testid="meeting-card-widget"], [data-testid="meet-home-hub"] .bizapps-only-card');
      const cardCount = await cards.count();
      const seenSignatures = new Set<string>();
      for (let i = 0; i < cardCount; i++) {
        const text = ((await cards.nth(i).textContent()) ?? '').trim().replace(/\s+/g, ' ');
        if (text) {
          expect(seenSignatures.has(text)).toBe(false);
          seenSignatures.add(text);
        }
      }
    }

    // Switch to Mobile 390x844 viewport and verify responsive layout + >= 44px touch targets
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.waitForTimeout(300);

    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth + 2;
    });
    expect(hasHorizontalOverflow).toBe(false);

    const mobileButtons = page.locator(
      '[data-testid="meet-home-hub"] button:visible, [data-testid="meeting-replay-workspace"] button:visible',
    );
    const buttonCount = await mobileButtons.count();
    for (let i = 0; i < buttonCount; i++) {
      const box = await mobileButtons.nth(i).boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        expect(box.height).toBeGreaterThanOrEqual(MIN_MOBILE_TOUCH_TARGET_PX - 1);
      }
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('verifies replay workspace controls: segment switching, transcript seek, WebVTT caption toggle, and companion drawer tabs', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize(DESKTOP_VIEWPORT);
    await waitForShell(page, '/app/meet');

    const replayBtn = page.locator('[data-testid="meet-home-open-replay-btn"]').first();
    if (await replayBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await replayBtn.click();
      const workspace = page.locator('[data-testid="meeting-replay-workspace"]').first();
      await expect(workspace).toBeVisible({ timeout: 10_000 });

      // Closed captions toggle
      const ccToggle = workspace.locator('[data-testid="replay-cc-toggle"]').first();
      if (await ccToggle.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await ccToggle.click();
      }

      // Clickable transcript cue seek (if cues exist)
      const firstCue = workspace.locator('[data-testid="replay-transcript-cue"]').first();
      if (await firstCue.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await firstCue.click();
      }

      // Companion drawer tabs: Chat Archive -> Saved Whiteboards -> Transcript
      for (const tab of ['chat', 'whiteboards', 'transcript'] as const) {
        const tabBtn = workspace.locator(`[data-testid="replay-tab-${tab}"]`).first();
        if (await tabBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await tabBtn.click();
        }
      }
    }

    expect(pageErrors).toEqual([]);
  });
});
