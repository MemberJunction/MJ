import { expect, test } from './fixture';

/**
 * PR1-S50 Optional companion Playwright harness for More Cheese (MC-1 through MC-6) ICF flagship
 * workflows (§5.9, §6.6, §6.9).
 *
 * Gated behind `PW_COMPANION_ENABLED=1` so standalone MJ runs do not fail when the separate
 * `MemberJunction/more-cheese` Open App seed is not mounted in the workspace.
 * Fictional Claire Dubois / ICF fixtures only; zero real messages or production side effects.
 */
const COMPANION_ENABLED = process.env['PW_COMPANION_ENABLED'] === '1';

const ICF_FLAGSHIP_FLOWS: ReadonlyArray<{ Slug: string; TitleFragment: string }> = [
    { Slug: 'mc-1-cup-judging', TitleFragment: 'Cup Judging' },
    { Slug: 'mc-2-standards-review', TitleFragment: 'Standards Review' },
    { Slug: 'mc-3-member-renewal', TitleFragment: 'Member Renewal' },
    { Slug: 'mc-4-sponsorship-review', TitleFragment: 'Sponsorship Review' },
    { Slug: 'mc-5-certification-review', TitleFragment: 'Certification Review' },
    { Slug: 'mc-6-board-motion', TitleFragment: 'Board Motion' },
];

test.describe('More Cheese Companion ICF Flagship Workflows (@2x)', () => {
    test.skip(!COMPANION_ENABLED, 'Set PW_COMPANION_ENABLED=1 with the joint More Cheese workspace to run MC-1..MC-6.');

    test('MC-1..MC-6: captures desktop, dark mode, and 680px drawer for each assembled ICF flagship workflow', async ({ companion }) => {
        await companion.page.goto('app/Workflows', { waitUntil: 'domcontentloaded' });
        const catalog = companion.page.locator('mj-workflows-resource').first();
        await expect(catalog).toBeVisible({ timeout: 20_000 });

        for (const flow of ICF_FLAGSHIP_FLOWS) {
            const card = companion.page.getByText(flow.TitleFragment, { exact: false }).first();
            await expect(card).toBeVisible({ timeout: 15_000 });
            await card.click();

            const studio = companion.page.locator('mj-workflow-studio').first();
            await expect(studio).toBeVisible({ timeout: 20_000 });

            // Light desktop capture
            await companion.page.setViewportSize({ width: 1440, height: 900 });
            await companion.page.evaluate(() => {
                document.documentElement.dataset.theme = 'light';
            });
            await companion.capture(`${flow.Slug}-desktop`, studio);

            // Dark mode capture
            await companion.page.evaluate(() => {
                document.documentElement.dataset.theme = 'dark';
            });
            await companion.capture(`${flow.Slug}-dark`, studio);

            // 680px drawer capture
            await companion.page.evaluate(() => {
                document.documentElement.dataset.theme = 'light';
            });
            await companion.page.setViewportSize({ width: 680, height: 900 });
            await companion.capture(`${flow.Slug}-drawer`, studio);

            // Return to catalog
            await companion.page.setViewportSize({ width: 1440, height: 900 });
            await companion.page.goto('app/Workflows', { waitUntil: 'domcontentloaded' });
            await expect(catalog).toBeVisible({ timeout: 20_000 });
        }
    });
});
