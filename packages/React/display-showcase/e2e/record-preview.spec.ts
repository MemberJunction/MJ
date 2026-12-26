import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('disconnected record previews share editing, clipboard and dismissal across themes', async ({ page, context }, info) => {
  const errors: string[] = [];
  const serverErrors: string[] = [];
  const apiRequests: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500) serverErrors.push(response.url());
  });
  page.on('request', request => {
    if (request.url().includes('/graphql')) apiRequests.push(request.url());
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?autoconnect=0');
  await expect(page.getByTestId('state-disconnected')).toBeVisible();
  const evidence = process.env['RECORD_PREVIEW_EVIDENCE'] ?? info.outputDir;
  const capture = (name: string) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  const card = page.getByRole('dialog', { name: /preview:/ });
  await page.getByRole('button', { name: /Mathieu Grantham/ }).hover();
  await expect(card).toBeInViewport({ ratio: 1 });
  await card.hover();
  await capture('record-preview-light');
  await card.getByLabel('Copy Record ID').click();
  await expect(card.getByText('Copied!')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('187c5126-6543-4741-9397-1a7bdf87320d');
  await card.getByLabel('Quick edit summary fields').click();
  const title = card.getByLabel('Edit Person name');
  await title.fill('Matt');
  await title.pressSequentially(' Grantham');
  await expect(title).toBeFocused();
  await card.getByLabel('Edit City').fill('Milwaukee');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Milwaukee')).toBeVisible();
  await expect(page.getByRole('button', { name: /Person Matt Grantham/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.getByTestId('sheet-tab-events').click();
  await expect(page.getByText('RecordPreview.AfterQuickEditSaved')).toBeVisible();

  await page.getByTestId('theme-toggle-btn').click();
  await page.getByRole('button', { name: /Artisan Creamery Collective/ }).hover();
  await expect(card).toContainText('Artisan Creamery Collective');
  await page.mouse.move(0, 0);
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /ORD-2026-1042/ }).hover();
  await card.getByLabel('Quick edit summary fields').click();
  await expect(card.getByLabel('Edit Paid')).toBeVisible();
  await capture('record-preview-dark-edit');
  await page.keyboard.press('Escape');
  await expect(card.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
  expect(serverErrors).toEqual([]);
});
