/**
 * Layer 3 Browser E2E Coverage for Editable ERDs & Database Designer (Unconditional Assertions):
 *   1. EntityAdmin ERD (`/app/Data%20Explorer/ERD`): verifies grouped schema bands, entity nodes,
 *      relationship edges, and row-aligned PK expansion on `mj-erd-composite`.
 *   2. Database Designer (`/app/Admin/System%20%26%20Dev?section=database-designer`): verifies
 *      `mj-database-designer-dashboard` + `mj-database-entity-list`, opens the `New Entity`
 *      create wizard, populates a draft entity, verifies live `mj-erd-diagram` node + SQL DDL
 *      preview (`CREATE TABLE`), and cancels cleanly with zero database mutations.
 *
 * Uncaught browser page errors are enforced automatically by `RunWithPageErrorGuard` in `../fixtures`.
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
  await expect(page.locator('mj-shell-no-access')).toBeHidden();
}

test.describe.serial('Editable ERDs & Database Designer — Browser E2E Coverage', () => {
  test('EntityAdmin ERD renders grouped schema bands, nodes, edges, and expandable PK rows', async ({ page }) => {
    await page.goto('/app/Data%20Explorer/ERD', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    const erdComposite = page.locator('mj-erd-composite').first();
    await expect(erdComposite).toBeVisible({ timeout: 45_000 });
    await expect(erdComposite.locator('.erd-loading-overlay')).toBeHidden({ timeout: 45_000 });

    await expect
      .poll(() => erdComposite.locator('.erd-band[data-schema-band]').count(), { timeout: 25_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(() => erdComposite.locator('.erd-node').count(), { timeout: 25_000 })
      .toBeGreaterThan(1);
    await expect
      .poll(() => erdComposite.locator('.erd-edge').count(), { timeout: 25_000 })
      .toBeGreaterThan(0);

    const expandToggle = erdComposite.locator('[data-testid^="erd-node-expand-"]').first();
    await expect(expandToggle).toBeVisible({ timeout: 15_000 });
    const expandTestId = await expandToggle.getAttribute('data-testid');
    expect(expandTestId).toBeTruthy();
    const expandedNodeId = expandTestId!.replace(/^erd-node-expand-/, '');
    const expandedCard = erdComposite.locator(`[data-testid="erd-node-${expandedNodeId}"]`);
    const rowsBefore = await expandedCard.locator('.erd-field-row').count();
    await expandToggle.click();
    await expect.poll(() => expandedCard.locator('.erd-field-row').count()).toBeGreaterThan(rowsBefore);
    await expect(expandedCard.locator('.erd-field-chip-pk').first()).toBeVisible();

    await expect(page.locator('mj-shell-no-access')).toBeHidden();
    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);
  });

  test('Database Designer renders live editable ERD + SQL DDL preview and cancels without DB mutation', async ({ page }) => {
    await page.goto('/app/Admin/System%20%26%20Dev?section=database-designer', { waitUntil: 'domcontentloaded' });
    await waitForExplorerShell(page);

    const designerDashboard = page.locator('mj-database-designer-dashboard').first();
    await expect(designerDashboard).toBeVisible({ timeout: 45_000 });
    const designerList = page.locator('mj-database-entity-list').first();
    await expect(designerList).toBeVisible({ timeout: 30_000 });

    const newEntityBtn = designerList.locator('button', { hasText: 'New Entity' });
    await expect(newEntityBtn).toBeVisible({ timeout: 15_000 });
    await newEntityBtn.click();

    const wizard = page.locator('mj-database-create-wizard').first();
    await expect(wizard).toBeVisible({ timeout: 15_000 });
    await wizard.locator('#entityName').fill('CI Editable ERD Smoke');
    await wizard.locator('#tableName').fill('CIEditableERDSmoke');
    await wizard.locator('#description').fill('Non-persisted draft entity verifying Database Designer ERD + SQL preview.');

    const previewPane = wizard.locator('mj-database-preview-pane').first();
    await expect(previewPane).toBeVisible({ timeout: 15_000 });
    await expect(previewPane.locator('mj-erd-diagram .erd-node', { hasText: 'CI Editable ERD Smoke' })).toBeVisible({
      timeout: 15_000,
    });

    await previewPane.locator('[role="tab"]', { hasText: 'SQL' }).click();
    await expect(previewPane).toContainText('CREATE TABLE');
    await expect(previewPane).toContainText('CIEditableERDSmoke');
    await previewPane.locator('[role="tab"]', { hasText: 'Diagram' }).click();
    await expect(previewPane.locator('mj-erd-diagram')).toBeVisible();

    // Cancel cleanly so zero records or DDL changes persist.
    await wizard.locator('button', { hasText: 'Cancel' }).click();
    await expect(wizard).toBeHidden();

    await expect(page.locator('mj-shell-no-access')).toBeHidden();
    await expect(page.locator('body')).not.toContainText(/unhandled error|chunkloaderror/i);
  });
});
