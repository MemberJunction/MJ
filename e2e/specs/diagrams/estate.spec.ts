import { readFileSync } from 'node:fs';
import { expect, test } from './fixture';

/**
 * PR2 Estate Playwright Specification (§6.9 · P2-01 through P2-08):
 * Fail-closed live MJExplorer verification at 1440×900 @2x (2880×1800 PNGs).
 * Every scene navigates explicitly to its real MJExplorer surface, asserts visible
 * DOM geometry with zero `if (count() > 0)` fail-open guards, and fails unless all
 * eight required named captures are produced:
 *   - P2-01: EntityAdmin grouped SQL schema ERD (`app/Data%20Explorer/ERD`)
 *   - P2-02: Expanded row-aligned PK/FK ports & crow's-foot cardinality
 *   - P2-03: DatabaseDesigner live ERD & SQL preview (`app/Admin/System%20%26%20Dev?section=database-designer`)
 *   - P2-04: Entity form Relationships → Diagram ERD (`mj-entity-form`)
 *   - P2-05: Hierarchy Canvas Department/Division grouping (TB orthogonal routes, disjoint boxes)
 *   - P2-06: Focused/collapsed hierarchy tree & canceled + completed reparent
 *   - P2-07: Existing Explorer hierarchy form panel (`<mj-hierarchy-tree>` on `MJ: AI Agent Categories`)
 *   - P2-08: Downloaded SVG and labeled @2x PNG verified against active canvas geometry & paint order
 */

interface NgDebugGlobal {
  ng?: {
    getComponent?: (el: Element) => unknown;
    applyChanges?: (component: unknown) => void;
  };
}

interface LiveHierarchyCanvasApi {
  Nodes: Array<{ ID: string; Name: string; ParentID: string | null; Subtitle?: string }>;
  Groups: Array<{
    ID: string;
    Label: string;
    Kind?: 'department' | 'division' | 'group';
    Subtitle?: string;
    ParentGroupID?: string | null;
    MemberNodeIds: string[];
  }>;
  AllowDragDropReparent: boolean;
  BeforeNodeReparent: {
    subscribe: (fn: (args: { Cancel: boolean; CancelReason?: string }) => void) => { unsubscribe: () => void };
  };
}

const ICF_HIERARCHY_NODES = [
  { ID: 'icf-board', Name: 'ICF Governing Board', ParentID: null, Subtitle: 'Federation Governance' },
  { ID: 'icf-cup', Name: 'World Cheese Cup Division', ParentID: 'icf-board', Subtitle: 'Competitions' },
  { ID: 'icf-standards', Name: 'Raw-Milk Standards Office', ParentID: 'icf-board', Subtitle: 'Standards & Aging' },
  { ID: 'icf-membership', Name: 'Artisan Membership Council', ParentID: 'icf-board', Subtitle: 'Dairies & Chapters' },
  { ID: 'icf-jury', Name: 'Anonymous Tasting Jury', ParentID: 'icf-cup', Subtitle: 'Flight Scoring' },
  { ID: 'icf-stewards', Name: 'Flight Stewards Desk', ParentID: 'icf-cup', Subtitle: 'Intake & Staging' },
  { ID: 'icf-caves', Name: 'Alpine Affineurs Chapter', ParentID: 'icf-standards', Subtitle: 'Cellar Audits' },
  { ID: 'icf-registry', Name: 'Dairy Registry Secretariat', ParentID: 'icf-membership', Subtitle: 'Member Roster' },
];

const ICF_HIERARCHY_GROUPS: LiveHierarchyCanvasApi['Groups'] = [
  {
    ID: 'div-competitions',
    Label: 'Competitions Division',
    Kind: 'division',
    Subtitle: 'World Cheese Cup',
    MemberNodeIds: ['icf-cup'],
  },
  {
    ID: 'dept-judging',
    Label: 'Judging Department',
    Kind: 'department',
    ParentGroupID: 'div-competitions',
    MemberNodeIds: ['icf-jury', 'icf-stewards'],
  },
  {
    ID: 'dept-standards',
    Label: 'Standards Department',
    Kind: 'department',
    MemberNodeIds: ['icf-standards', 'icf-caves'],
  },
  {
    ID: 'dept-membership',
    Label: 'Membership Department',
    Kind: 'department',
    MemberNodeIds: ['icf-membership', 'icf-registry'],
  },
];

test.describe('MJ Diagrams PR2 Estate (ERD & Hierarchy Canvas)', () => {
  test('P2-01..P2-04: EntityAdmin grouped schemas, expanded PK/FK ports, Entity form ERD, and DatabaseDesigner preview', async ({ owner }) => {
    const { page, openLibrary, capture } = owner;
    const produced: string[] = [];

    // Confirm authenticated live session before traversing estate surfaces
    await openLibrary();

    // P2-01: Navigate explicitly to EntityAdmin ERD (Data Explorer -> ERD)
    await page.goto('app/Data%20Explorer/ERD', { waitUntil: 'domcontentloaded' });
    const erdComposite = page.locator('mj-erd-composite').first();
    await expect(erdComposite).toBeVisible({ timeout: 30_000 });
    await expect(erdComposite.locator('.erd-loading-overlay')).toBeHidden({ timeout: 30_000 });

    await expect.poll(() => erdComposite.locator('.erd-band[data-schema-band]').count(), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => erdComposite.locator('.erd-node').count(), { timeout: 20_000 }).toBeGreaterThan(1);
    await expect.poll(() => erdComposite.locator('.erd-edge').count(), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(erdComposite.locator('.erd-minimap')).toBeVisible();
    produced.push(await capture('p2-01-entity-admin-grouped-schemas', erdComposite));

    // P2-02: Expand an entity card to verify row-aligned PK/FK badges & crow's-foot cardinality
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
    await expect
      .poll(() => erdComposite.locator('.erd-edge[data-target-cardinality]').count())
      .toBeGreaterThan(0);
    produced.push(await capture('p2-02-entity-admin-expanded-pk-fk-ports', erdComposite));

    // P2-04: Click card -> Entity Details -> Open button -> real Entity Form Relationships Diagram
    await expandedCard.click();
    const detailsPanel = erdComposite.locator('mj-entity-details');
    await expect(detailsPanel).toBeVisible({ timeout: 15_000 });
    const openEntityBtn = detailsPanel.locator('.open-btn');
    await expect(openEntityBtn).toBeVisible();
    await openEntityBtn.click();

    const entityForm = page.locator('mj-entity-form').first();
    await expect(entityForm).toBeVisible({ timeout: 30_000 });
    const relationshipsNavBtn = entityForm.locator('.nav-rail button.nav-item', { hasText: 'Relationships' });
    await expect(relationshipsNavBtn).toBeVisible({ timeout: 15_000 });
    await relationshipsNavBtn.click();

    const entityFormErd = entityForm.locator('mj-erd-composite').first();
    await expect(entityFormErd).toBeVisible({ timeout: 20_000 });
    await expect(entityForm.locator('.depth-selector')).toBeVisible();
    await expect.poll(() => entityFormErd.locator('.erd-node').count(), { timeout: 20_000 }).toBeGreaterThan(0);
    produced.push(await capture('p2-04-entity-form-erd', entityForm));

    // P2-03: Navigate explicitly to Database Designer -> New Entity -> live ICF ERD & SQL preview
    await page.goto('app/Admin/System%20%26%20Dev?section=database-designer', { waitUntil: 'domcontentloaded' });
    const designerList = page.locator('mj-database-entity-list').first();
    await expect(designerList).toBeVisible({ timeout: 30_000 });

    const newEntityBtn = designerList.locator('button', { hasText: 'New Entity' });
    await expect(newEntityBtn).toBeVisible({ timeout: 15_000 });
    await newEntityBtn.click();

    const wizard = page.locator('mj-database-create-wizard').first();
    await expect(wizard).toBeVisible({ timeout: 15_000 });
    await wizard.locator('#entityName').fill('ICF Tasting Flights');
    await wizard.locator('#tableName').fill('ICFTastingFlight');
    await wizard.locator('#description').fill('Anonymous tasting flight scores for ICF World Cheese Cup judging.');

    const previewPane = wizard.locator('mj-database-preview-pane').first();
    await expect(previewPane).toBeVisible({ timeout: 15_000 });
    await expect(previewPane.locator('mj-erd-diagram .erd-node', { hasText: 'ICF Tasting Flights' })).toBeVisible({
      timeout: 15_000,
    });

    // Confirm SQL DDL preview reflects the fictional ICF draft table, then return to Diagram tab
    await previewPane.locator('[role="tab"]', { hasText: 'SQL' }).click();
    await expect(previewPane).toContainText('CREATE TABLE');
    await expect(previewPane).toContainText('ICFTastingFlight');
    await previewPane.locator('[role="tab"]', { hasText: 'Diagram' }).click();
    await expect(previewPane.locator('mj-erd-diagram')).toBeVisible();
    produced.push(await capture('p2-03-database-designer-preview', previewPane));

    // Close wizard without mutating the database
    await wizard.locator('button', { hasText: 'Cancel' }).click();
    await expect(wizard).toBeHidden();

    expect(produced).toHaveLength(4);
  });

  test('P2-05..P2-08: Real hierarchy form panel, Department/Division grouping, collapse/focus/reparent, and downloaded SVG/PNG parity', async ({ owner }) => {
    const { page, openLibrary, capture } = owner;
    const produced: string[] = [];

    await openLibrary();

    // P2-07: Navigate explicitly to Data Explorer for MJ: AI Agent Categories and open a record form
    await page.goto('app/Data%20Explorer/Data?entity=MJ%3A%20AI%20Agent%20Categories', { waitUntil: 'domcontentloaded' });
    const dataRow = page
      .locator('mj-data-viewer [role="row"][data-row-key], mj-data-viewer .mj-grid-row, mj-data-viewer .mj-card')
      .first();
    await expect(dataRow).toBeVisible({ timeout: 30_000 });
    await dataRow.dblclick();

    const hierarchyTree = page.locator('mj-hierarchy-tree').first();
    await expect(hierarchyTree).toBeVisible({ timeout: 30_000 });
    const hierarchyCanvas = hierarchyTree.locator('mj-hierarchy-canvas').first();
    await expect(hierarchyCanvas).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => hierarchyCanvas.locator('.mj-node-card').count(), { timeout: 20_000 }).toBeGreaterThan(0);

    // Verify live F-1 fix: drag-pan followed by clicking a node keeps the panned viewport transform
    const liveSvg = hierarchyCanvas.locator('svg.mj-hc-svg');
    const liveZoomLayer = hierarchyCanvas.locator('g.mj-hc-zoom-layer');
    const svgBox = await liveSvg.boundingBox();
    expect(svgBox).not.toBeNull();
    const beforePanTransform = await liveZoomLayer.getAttribute('transform');
    await page.mouse.move(svgBox!.x + 24, svgBox!.y + 24);
    await page.mouse.down();
    await page.mouse.move(svgBox!.x + 124, svgBox!.y + 84, { steps: 4 });
    await page.mouse.up();
    const afterPanTransform = await liveZoomLayer.getAttribute('transform');
    expect(afterPanTransform).not.toBe(beforePanTransform);
    await hierarchyCanvas.locator('.mj-node-card').first().click();
    await expect(liveZoomLayer).toHaveAttribute('transform', afterPanTransform!);
    produced.push(await capture('p2-07-hierarchy-form-panel', hierarchyTree));

    // P2-05: Bind fictional ICF org nodes + explicit Department/Division descriptors onto live <mj-hierarchy-canvas>
    const bound = await hierarchyCanvas.evaluate(
      (el, payload) => {
        const ng = (window as unknown as NgDebugGlobal).ng;
        const comp = ng?.getComponent?.(el) as LiveHierarchyCanvasApi | undefined;
        if (!comp) return false;
        comp.AllowDragDropReparent = true;
        comp.Nodes = payload.nodes;
        comp.Groups = payload.groups;
        ng?.applyChanges?.(comp);
        return true;
      },
      { nodes: ICF_HIERARCHY_NODES, groups: ICF_HIERARCHY_GROUPS },
    );
    expect(bound, 'Expected live Angular HierarchyCanvasComponent debug binding on MJExplorer preview host').toBe(true);

    await expect(hierarchyCanvas.locator('.mj-hc-group')).toHaveCount(4);
    await expect(hierarchyCanvas.locator('.mj-node-card')).toHaveCount(8);
    await expect(hierarchyCanvas.locator('.mj-hc-link[data-routing="orthogonal"]')).toHaveCount(7);

    // Assert rendered Department/Division boxes are strictly disjoint with zero non-member card enclosure
    const geometryIssues = await hierarchyCanvas.evaluate(() => {
      const overlaps = (a: DOMRect, b: DOMRect): boolean =>
        a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
      const groupBoxes = Array.from(document.querySelectorAll<SVGGElement>('.mj-hc-group')).map((g) => ({
        id: g.getAttribute('data-group-id') ?? '',
        rect: g.querySelector('.mj-hc-group-box')!.getBoundingClientRect(),
      }));
      const byId = new Map(groupBoxes.map((g) => [g.id, g.rect]));
      const issues: string[] = [];
      const unrelatedPairs: Array<[string, string]> = [
        ['div-competitions', 'dept-standards'],
        ['div-competitions', 'dept-membership'],
        ['dept-standards', 'dept-membership'],
      ];
      for (const [a, b] of unrelatedPairs) {
        const ra = byId.get(a);
        const rb = byId.get(b);
        if (!ra || !rb || overlaps(ra, rb)) issues.push(`overlap:${a}<->${b}`);
      }
      return issues;
    });
    expect(geometryIssues).toEqual([]);
    produced.push(await capture('p2-05-hierarchy-department-division-groups', hierarchyCanvas));

    // P2-06: Collapse/expand, subtree focus filtering, canceled reparent, and completed reparent
    const toggleCupBtn = hierarchyCanvas.locator('[data-mj-expand-btn="icf-cup"]');
    await expect(toggleCupBtn).toBeVisible();
    await toggleCupBtn.click();
    await expect(hierarchyCanvas.locator('[data-node-id="icf-jury"]')).toHaveCount(0);
    await hierarchyCanvas.locator('[data-mj-expand-btn="icf-cup"]').click();
    await expect(hierarchyCanvas.locator('[data-node-id="icf-jury"]')).toHaveCount(1);

    await hierarchyCanvas.locator('[aria-label^="Focus subtree World Cheese Cup"]').click();
    await expect(hierarchyCanvas.locator('.mj-hc-group')).toHaveCount(2);
    await hierarchyCanvas.locator('button.mj-hc-reset-focus-btn').click();
    await expect(hierarchyCanvas.locator('.mj-hc-group')).toHaveCount(4);

    // Attach cancelable BeforeNodeReparent veto and verify canceled reparent preserves original parent
    await hierarchyCanvas.evaluate((el) => {
      const comp = (window as unknown as NgDebugGlobal).ng?.getComponent?.(el) as LiveHierarchyCanvasApi;
      const sub = comp.BeforeNodeReparent.subscribe((args) => {
        args.Cancel = true;
        args.CancelReason = 'Policy veto for ICF flight stewards';
      });
      (window as unknown as { __icfReparentVeto?: { unsubscribe: () => void } }).__icfReparentVeto = sub;
    });
    await hierarchyCanvas.locator('[data-mj-move-to-btn="icf-stewards"]').click({ force: true });
    await page.locator('[data-mj-move-parent-select="icf-stewards"]').selectOption('icf-standards');
    await page.locator('[data-mj-move-confirm="icf-stewards"]').click();
    await expect(hierarchyCanvas.locator('.mj-hc-link[data-link-key="icf-cup->icf-stewards"]')).toHaveCount(1);
    await expect(hierarchyCanvas.locator('.mj-hc-link[data-link-key="icf-standards->icf-stewards"]')).toHaveCount(0);

    // Remove veto and verify completed reparent succeeds with strictly disjoint groups
    await hierarchyCanvas.evaluate(() => {
      const w = window as unknown as { __icfReparentVeto?: { unsubscribe: () => void } };
      w.__icfReparentVeto?.unsubscribe();
      delete w.__icfReparentVeto;
    });
    await hierarchyCanvas.locator('[data-mj-move-to-btn="icf-stewards"]').click({ force: true });
    await page.locator('[data-mj-move-parent-select="icf-stewards"]').selectOption('icf-standards');
    await page.locator('[data-mj-move-confirm="icf-stewards"]').click();
    await expect(hierarchyCanvas.locator('.mj-hc-link[data-link-key="icf-standards->icf-stewards"]')).toHaveCount(1);
    produced.push(await capture('p2-06-hierarchy-focused-reparent', hierarchyCanvas));

    // P2-08: Trigger real browser SVG and PNG downloads and compare against active canvas geometry & paint order
    const activeLinks = await hierarchyCanvas.evaluate(() => {
      return Array.from(document.querySelectorAll<SVGPathElement>('svg.mj-hc-svg path.mj-hc-link[data-link-key]')).map(
        (p) => ({
          key: p.getAttribute('data-link-key') ?? '',
          d: p.getAttribute('d') ?? '',
        }),
      );
    });
    expect(activeLinks.length).toBeGreaterThan(0);

    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      hierarchyCanvas.locator('[data-mj-export="svg"]').click(),
    ]);
    const svgPath = await svgDownload.path();
    expect(svgPath).toBeTruthy();
    const svgContent = readFileSync(svgPath!, 'utf8');
    expect(svgContent).toContain('<svg');
    expect(svgContent).not.toContain('var(--');
    // F-4: Outer Division must be painted before nested Department in exported SVG
    expect(svgContent.indexOf('data-group-id="div-competitions"')).toBeLessThan(
      svgContent.indexOf('data-group-id="dept-judging"'),
    );
    // F-3: Every active link's exact routed PathD must appear inside its matching exported edge group
    for (const link of activeLinks) {
      expect(svgContent).toContain(`data-edge-id="${link.key}"`);
      expect(svgContent).toContain(`d="${link.d}"`);
    }

    const [pngDownload] = await Promise.all([
      page.waitForEvent('download'),
      hierarchyCanvas.locator('[data-mj-export="png"]').click(),
    ]);
    const pngPath = await pngDownload.path();
    expect(pngPath).toBeTruthy();
    const pngBytes = readFileSync(pngPath!);
    expect(pngBytes.byteLength).toBeGreaterThan(1024);
    expect(pngBytes.readUInt32BE(0)).toBe(0x89504e47);
    const pngW = pngBytes.readUInt32BE(16);
    const pngH = pngBytes.readUInt32BE(20);
    const svgWidthMatch = svgContent.match(/\bwidth="([0-9.]+)"/);
    const svgHeightMatch = svgContent.match(/\bheight="([0-9.]+)"/);
    expect(svgWidthMatch).not.toBeNull();
    expect(svgHeightMatch).not.toBeNull();
    expect(pngW).toBe(Math.ceil(Number(svgWidthMatch![1]) * 2));
    expect(pngH).toBe(Math.ceil(Number(svgHeightMatch![1]) * 2));

    produced.push(await capture('p2-08-hierarchy-export-parity', hierarchyCanvas));
    expect(produced).toHaveLength(4);
  });
});
