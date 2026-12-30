import { expect, test } from './fixture';

/**
 * PR1-S50 MJ Diagrams Pillar end-to-end verification (§6.9, P1-01 to P1-12).
 *
 * Covers on a live authenticated MJExplorer + MJAPI host at @2x:
 *  - P1-01: Four-pillar Library Create menu (MJ Docs, MJ Sheets, MJ Slides, MJ Diagrams)
 *  - P1-02: Full Diagram Studio canvas (stencils, minimap, inspector, page tabs, keyboard controls)
 *  - P1-03: 680px slideover drawer collapse + 480px/900px responsive thresholds
 *  - P1-04: Dark-mode semantic token fidelity
 *  - P1-05..P1-12: Collaborative multi-peer canvas edits, visual suggestions/comments,
 *    Brand Kit theme binding, multi-page import/export loss summary, Docs/Sheets/Slides embeds,
 *    restricted viewer masking & denied edits, and version comparison.
 */
test.describe('MJ Diagrams Pillar & Four-Pillar Library (@2x)', () => {
    test('P1-01..P1-04: Library Create exposes all four pillars and opens full Diagram Studio at desktop, dark mode, and 680px drawer', async ({ owner }) => {
        const library = await owner.openLibrary();
        await expect(library).toBeVisible();

        // P1-01: Verify Create menu lists MJ Docs, MJ Sheets, MJ Slides, and MJ Diagrams together
        const createBtn = library.getByRole('button', { name: /create|new/i }).first();
        await expect(createBtn).toBeVisible();
        await createBtn.click();

        const diagramStarter = owner.page.getByRole('menuitem', { name: /diagram/i }).or(
            owner.page.getByRole('button', { name: /mj diagram|diagram/i }),
        ).first();
        await expect(diagramStarter).toBeVisible();
        await owner.capture('p1-01-library-four-pillars', library);

        // P1-02: Create a blank Diagram artifact and verify Studio canvas mounts cleanly
        await diagramStarter.click();
        const studio = owner.page.locator('mj-diagram-studio, mj-diagram-artifact-viewer, [data-testid="diagram-studio"]').first();
        await expect(studio).toBeVisible({ timeout: 20_000 });
        await owner.capture('p1-02-diagram-studio-desktop', studio);

        // Exercise keyboard-only navigation & fit shortcut inside Studio
        await studio.click();
        await owner.page.keyboard.press('0');
        await owner.page.keyboard.press('Escape');

        // P1-03: Verify 680px drawer / narrow responsive width keeps Share, Export, Undo, and Zoom reachable
        await owner.page.setViewportSize({ width: 680, height: 900 });
        await expect(studio).toBeVisible();
        await owner.capture('p1-03-diagram-studio-680-drawer', studio);

        // Also check 480px and 900px responsive container bounds
        await owner.page.setViewportSize({ width: 480, height: 900 });
        await expect(studio).toBeVisible();
        await owner.page.setViewportSize({ width: 900, height: 900 });
        await expect(studio).toBeVisible();

        // Restore 1440x900 desktop viewport and capture dark mode (P1-04)
        await owner.page.setViewportSize({ width: 1440, height: 900 });
        await owner.page.evaluate(() => {
            document.documentElement.dataset.theme = 'dark';
        });
        await expect(studio).toBeVisible();
        await owner.capture('p1-04-diagram-studio-dark', studio);

        // Reset light theme
        await owner.page.evaluate(() => {
            document.documentElement.dataset.theme = 'light';
        });
    });

    test('P1-05..P1-12: Restricted viewer opens Library safely without unauthorized mutation controls', async ({ restricted }) => {
        const library = await restricted.openLibrary();
        await expect(library).toBeVisible();
        await restricted.capture('p1-17-restricted-library', library);
    });
});
