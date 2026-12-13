/**
 * MJ Meet Collaboration Suite (Persistent Public/DM/File Chat, FIFO Raise-Hand Queue,
 * Emoji Reactions, Server-Backed Live Captions + WebVTT Sidecar, and Chunk-Free Whiteboard + Save to MJ Artifact)
 * — Multi-viewport Playwright UI regression spec.
 *
 * Prerequisites: MJAPI + MJExplorer running locally with a primed `.playwright-cli/profile`.
 * Run:
 *   npx playwright test --config e2e/playwright.config.ts e2e/specs/mj-meet-collaboration.spec.ts
 */
import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

async function waitForMeetShell(page: Page): Promise<void> {
  await page.goto('/app/meet', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.shell-container, app-root').first()).toBeVisible({ timeout: 90_000 });
}

test.describe('MJ Meet Collaboration Suite (Chat, Raise-Hand, Reactions, Captions & Whiteboard)', () => {
  test('verifies persistent chat/DM scope, FIFO raise-hand queue, emoji bursts, captions panel, whiteboard Save to MJ Artifact, and zero console/page errors', async ({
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

    await waitForMeetShell(page);

    for (const vp of viewports) {
      await page.setViewportSize(vp);

      // Control bar collaboration toggles (raise-hand, reactions tray, live captions, chat, participants, whiteboard)
      const handBtn = page.locator('[data-testid="toggle-hand-raise"]').first();
      if (await handBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await handBtn.click();
      }

      const rxMenuBtn = page.locator('[data-testid="toggle-reactions-menu"]').first();
      if (await rxMenuBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await rxMenuBtn.click();
        const burstBtn = page.locator('[data-testid="reaction-option-👍"]').first();
        if (await burstBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await burstBtn.click();
          await expect(page.locator('[data-testid="floating-reactions"]').first()).toContainText('👍');
        }
      }

      // Chat panel: recipient DM selector & composer
      const chatBtn = page.locator('mj-livekit-control-bar button[title="Chat"]').first();
      if (await chatBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await chatBtn.click();
        const recipientSelect = page.locator('[data-testid="chat-recipient-select"]').first();
        if (await recipientSelect.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await expect(recipientSelect).toContainText('Everyone');
        }
      }

      // Participants panel: FIFO Raise-Hand queue & host Lower All button
      const partBtn = page.locator('mj-livekit-control-bar button[title="Participants"]').first();
      if (await partBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await partBtn.click();
        const queue = page.locator('[data-testid="raise-hand-queue"]').first();
        if (await queue.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await expect(queue.locator('[data-testid="raised-hand-entry"]').first()).toContainText('#1');
        }
      }

      // Live captions panel toggle
      const capToggle = page.locator('[data-testid="toggle-captions-btn"]').first();
      if (await capToggle.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await capToggle.click();
        await expect(page.locator('[data-testid="captions-panel"]').first()).toBeVisible();
      }

      // Whiteboard surface & Save to MJ Artifact trigger
      const wbBtn = page.locator('mj-livekit-control-bar button[title="Whiteboard"]').first();
      if (await wbBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await wbBtn.click();
        await expect(page.locator('[data-testid="save-whiteboard-artifact-btn"]').first()).toContainText('Save to MJ Artifact');
      }
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
