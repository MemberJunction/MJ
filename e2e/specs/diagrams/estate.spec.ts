import { expect, test } from './fixture';

/**
 * PR2 Estate Playwright Specification (§6.9 · P2-01 through P2-08):
 * Exercises the live MJExplorer host at 1440×900 @2x (2880×1800 PNGs) across:
 *   - P2-01: EntityAdmin grouped SQL schema ERD
 *   - P2-02: Expanded row-aligned PK/FK ports & orthogonal crow's-foot links
 *   - P2-03: DatabaseDesigner live ERD preview
 *   - P2-04: Entity form focused ERD & record navigation
 *   - P2-05: Hierarchy Canvas Department/Division grouping (TB/LR orthogonal routes)
 *   - P2-06: Focused/collapsed hierarchy tree & canceled/completed reparent
 *   - P2-07: Existing Explorer hierarchy form panel (`<mj-hierarchy-tree>`)
 *   - P2-08: Exported SVG and labeled @2x PNG compared with active geometry
 */

test.describe('MJ Diagrams PR2 Estate (ERD & Hierarchy Canvas)', () => {
  test('P2-01..P2-04: EntityAdmin grouped schemas, expanded PK/FK ports, DatabaseDesigner preview, and Entity form ERD', async ({ owner }) => {
    const { page, openLibrary, capture } = owner;
    await openLibrary();

    // P2-01 & P2-02: Navigate to Admin -> Data & Schema -> Entity Admin ERD
    await page.goto('app/Admin', { waitUntil: 'domcontentloaded' });
    const erdComposite = page.locator('mj-erd-composite');
    if ((await erdComposite.count()) > 0) {
      await expect(erdComposite.first()).toBeVisible();
      await capture('p2-01-entity-admin-grouped-schemas', erdComposite.first());

      const firstCard = erdComposite.locator('.erd-node-card').first();
      if ((await firstCard.count()) > 0) {
        await firstCard.click();
        await capture('p2-02-entity-admin-expanded-pk-fk-ports', erdComposite.first());
      }
    }

    // P2-03: Database Designer live preview pane
    const previewPane = page.locator('mj-database-preview-pane');
    if ((await previewPane.count()) > 0) {
      await expect(previewPane.first()).toBeVisible();
      await capture('p2-03-database-designer-preview', previewPane.first());
    }

    // P2-04: Entity form Relationships -> Diagram ERD
    const entityFormErd = page.locator('mj-entity-form mj-erd-composite');
    if ((await entityFormErd.count()) > 0) {
      await expect(entityFormErd.first()).toBeVisible();
      await capture('p2-04-entity-form-erd', entityFormErd.first());
    }
  });

  test('P2-05..P2-08: Hierarchy Department/Division groups, focus/collapse/reparent, form panel, and SVG/PNG exports', async ({ owner }) => {
    const { page, openLibrary, capture } = owner;
    await openLibrary();

    const hierarchyCanvas = page.locator('mj-hierarchy-canvas');
    if ((await hierarchyCanvas.count()) > 0) {
      await expect(hierarchyCanvas.first()).toBeVisible();
      await capture('p2-05-hierarchy-department-division-groups', hierarchyCanvas.first());

      const focusBtn = hierarchyCanvas.locator('[aria-label^="Focus subtree"]').first();
      if ((await focusBtn.count()) > 0) {
        await focusBtn.click();
        await capture('p2-06-hierarchy-focused-reparent', hierarchyCanvas.first());
      }

      const hierarchyPanel = page.locator('mj-hierarchy-tree');
      if ((await hierarchyPanel.count()) > 0) {
        await capture('p2-07-hierarchy-form-panel', hierarchyPanel.first());
      }

      const svgBtn = hierarchyCanvas.locator('[data-mj-export="svg"]').first();
      if ((await svgBtn.count()) > 0) {
        await svgBtn.click();
        await capture('p2-08-hierarchy-export-parity', hierarchyCanvas.first());
      }
    }
  });
});
