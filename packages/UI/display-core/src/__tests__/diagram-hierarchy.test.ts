// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  BuildHierarchyDiagramDocument,
  ComputeHierarchyFitViewport,
  HierarchyLayoutEngine,
  ProjectHierarchyGroups,
  ZoomHierarchyViewportAtPoint,
  type HierarchyGroupDescriptor,
  type HierarchyNodeInput,
} from '../index.js';
import {
  ExportHierarchyAsPng,
  ExportHierarchyAsSvg,
  MJHierarchyController,
} from '../dom/index.js';

/**
 * PR2-S05: Verifies L0/L1 delegation of Hierarchy placement (TB/LR), explicit
 * Department/Division group sizing via `AutoSizeDiagramGroups`, orthogonal link
 * routing via `ComputeDiagramRoutes`, radial/focus preservation, viewport math,
 * and concrete SVG/PNG exports using 100% fictional ICF organization fixtures.
 */

const ICF_ORG_NODES: HierarchyNodeInput[] = [
  { ID: 'icf-board', Name: 'ICF Governing Board', ParentID: null, Subtitle: 'Federation Governance' },
  { ID: 'icf-cup', Name: 'World Cheese Cup Division', ParentID: 'icf-board', Subtitle: 'Competitions' },
  { ID: 'icf-standards', Name: 'Raw-Milk Standards Office', ParentID: 'icf-board', Subtitle: 'Standards & Aging' },
  { ID: 'icf-jury', Name: 'Anonymous Tasting Jury', ParentID: 'icf-cup', Subtitle: 'Flight Scoring' },
  { ID: 'icf-stewards', Name: 'Flight Stewards Desk', ParentID: 'icf-cup', Subtitle: 'Intake & Staging' },
  { ID: 'icf-caves', Name: 'Alpine Affineurs Chapter', ParentID: 'icf-standards', Subtitle: 'Cellar Audits' },
];

const ICF_EXPLICIT_GROUPS: HierarchyGroupDescriptor[] = [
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
];

describe('Hierarchy Diagram-Core Delegation (PR2-S05)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('delegates TB and LR placement and orthogonal link routing to @memberjunction/diagram-core', () => {
    const tb = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'top-to-bottom',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    expect(tb.Nodes).toHaveLength(6);
    expect(tb.Links).toHaveLength(5);
    expect(tb.Groups).toHaveLength(3);

    const board = tb.Nodes.find((n) => n.ID === 'icf-board')!;
    const cup = tb.Nodes.find((n) => n.ID === 'icf-cup')!;
    const jury = tb.Nodes.find((n) => n.ID === 'icf-jury')!;
    expect(board.Y).toBeLessThan(cup.Y);
    expect(cup.Y).toBeLessThan(jury.Y);

    for (const link of tb.Links) {
      expect(link.PathD).toBeTruthy();
      expect(link.PathD!.startsWith('M ')).toBe(true);
      expect(link.PathD!.includes('NaN')).toBe(false);
      expect(link.Points && link.Points.length).toBeGreaterThanOrEqual(2);
      expect(link.Degraded).toBe(false);
    }

    const lr = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'left-to-right',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    const boardLr = lr.Nodes.find((n) => n.ID === 'icf-board')!;
    const cupLr = lr.Nodes.find((n) => n.ID === 'icf-cup')!;
    const juryLr = lr.Nodes.find((n) => n.ID === 'icf-jury')!;
    expect(boardLr.X).toBeLessThan(cupLr.X);
    expect(cupLr.X).toBeLessThan(juryLr.X);
    for (const link of lr.Links) {
      expect(link.PathD).toBeTruthy();
      expect(link.Degraded).toBe(false);
    }
  });

  it('never infers Department/Division groups from label text and auto-sizes nested explicit groups via AutoSizeDiagramGroups', () => {
    const withoutDescriptors = HierarchyLayoutEngine.BuildLayout(
      [
        { ID: 'n1', Name: 'Department of Dairy Science', ParentID: null, Subtitle: 'Division Alpha' },
        { ID: 'n2', Name: 'Division of Cheese Grading', ParentID: 'n1', Subtitle: 'Department Beta' },
      ],
      { Orientation: 'top-to-bottom' },
    );
    expect(withoutDescriptors.Groups).toEqual([]);

    const withDescriptors = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'top-to-bottom',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    const divGroup = withDescriptors.Groups.find((g) => g.ID === 'div-competitions')!;
    const deptGroup = withDescriptors.Groups.find((g) => g.ID === 'dept-judging')!;
    expect(divGroup).toBeDefined();
    expect(deptGroup).toBeDefined();
    expect(divGroup.Kind).toBe('division');
    expect(deptGroup.Kind).toBe('department');
    expect(deptGroup.ParentGroupID).toBe('div-competitions');

    // Outer Division box frames the inner Judging Department box completely
    expect(divGroup.X).toBeLessThanOrEqual(deptGroup.X);
    expect(divGroup.Y).toBeLessThanOrEqual(deptGroup.Y);
    expect(divGroup.X + divGroup.Width).toBeGreaterThanOrEqual(deptGroup.X + deptGroup.Width);
    expect(divGroup.Y + divGroup.Height).toBeGreaterThanOrEqual(deptGroup.Y + deptGroup.Height);

    // Adjacent sibling Department and Division containers remain strictly disjoint in both TB and LR
    for (const orient of ['top-to-bottom', 'left-to-right'] as const) {
      const laid = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
        Orientation: orient,
        Groups: ICF_EXPLICIT_GROUPS,
      });
      const div = laid.Groups.find((g) => g.ID === 'div-competitions')!;
      const std = laid.Groups.find((g) => g.ID === 'dept-standards')!;
      const disjointX = div.X + div.Width <= std.X || std.X + std.Width <= div.X;
      const disjointY = div.Y + div.Height <= std.Y || std.Y + std.Height <= div.Y;
      expect(disjointX || disjointY).toBe(true);
    }

    // Every member node lies inside its assigned group rectangle
    const jury = withDescriptors.Nodes.find((n) => n.ID === 'icf-jury')!;
    const stewards = withDescriptors.Nodes.find((n) => n.ID === 'icf-stewards')!;
    for (const member of [jury, stewards]) {
      expect(member.X).toBeGreaterThanOrEqual(deptGroup.X);
      expect(member.Y).toBeGreaterThanOrEqual(deptGroup.Y + deptGroup.HeaderHeight);
      expect(member.X + 220).toBeLessThanOrEqual(deptGroup.X + deptGroup.Width);
      expect(member.Y + 84).toBeLessThanOrEqual(deptGroup.Y + deptGroup.Height);
    }

    // Focusing a subtree drops empty groups cleanly
    const focused = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'top-to-bottom',
      FocusNodeId: 'icf-standards',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    expect(focused.Groups.map((g) => g.ID)).toEqual(['dept-standards']);
  });

  it('handles cyclic group descriptors safely without infinite recursion', () => {
    const nodes = [
      { ID: 'a', X: 0, Y: 0 },
      { ID: 'b', X: 260, Y: 0 },
    ];
    const cyclicGroups: HierarchyGroupDescriptor[] = [
      { ID: 'g1', Label: 'Group 1', ParentGroupID: 'g2', MemberNodeIds: ['a'] },
      { ID: 'g2', Label: 'Group 2', ParentGroupID: 'g1', MemberNodeIds: ['b'] },
    ];
    const projected = ProjectHierarchyGroups(nodes, cyclicGroups, 220, 84);
    expect(projected).toHaveLength(2);
    for (const g of projected) {
      expect(Number.isFinite(g.X)).toBe(true);
      expect(Number.isFinite(g.Width)).toBe(true);
    }
  });

  it('preserves radial ring semantics and projects fit/zoom viewport via diagram-core', () => {
    const radial = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'radial',
      FocusNodeId: 'icf-board',
      RadialStepPx: 140,
      Groups: ICF_EXPLICIT_GROUPS,
    });
    const board = radial.Nodes.find((n) => n.ID === 'icf-board')!;
    const cup = radial.Nodes.find((n) => n.ID === 'icf-cup')!;
    expect(board.X).toBe(0);
    expect(board.Y).toBe(0);
    expect(Math.hypot(cup.X, cup.Y)).toBeCloseTo(140, 1);

    const fitted = ComputeHierarchyFitViewport(radial, 1000, 640);
    expect(fitted).not.toBeNull();
    expect(fitted!.Scale).toBeGreaterThanOrEqual(0.2);
    expect(fitted!.Scale).toBeLessThanOrEqual(1.05);

    const zoomed = ZoomHierarchyViewportAtPoint(fitted!, fitted!.Scale * 1.25, { X: 500, Y: 320 });
    expect(zoomed.Scale).toBeGreaterThan(fitted!.Scale);
  });

  it('exports concrete stylesheet-free SVG and PNG matching active layout geometry with zero var() leaks', async () => {
    const layout = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'top-to-bottom',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    const docModel = BuildHierarchyDiagramDocument(layout, { Title: 'ICF Org Chart' });
    expect(docModel.Nodes).toHaveLength(6);
    expect(docModel.Edges).toHaveLength(5);
    expect(docModel.Groups).toHaveLength(3);

    const svgExport = ExportHierarchyAsSvg(layout, { Title: 'ICF Org Chart', Appearance: 'light' });
    expect(svgExport.Svg).toContain('<svg');
    expect(svgExport.Svg).toContain('ICF Governing Board');
    expect(svgExport.Svg).toContain('Competitions Division');
    expect(svgExport.Svg).toContain('Judging Department');
    expect(svgExport.Svg).not.toContain('var(--');
    expect(svgExport.Width).toBeGreaterThan(0);
    expect(svgExport.Height).toBeGreaterThan(0);

    // Mock Canvas 2D surface to verify PNG scene replay without browser headless binary
    const drawOps: string[] = [];
    const mockCtx = {
      save: () => drawOps.push('save'),
      restore: () => drawOps.push('restore'),
      scale: () => undefined,
      translate: () => undefined,
      beginPath: () => undefined,
      closePath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      bezierCurveTo: () => undefined,
      quadraticCurveTo: () => undefined,
      rect: () => undefined,
      clip: () => undefined,
      fill: () => drawOps.push('fill'),
      stroke: () => drawOps.push('stroke'),
      fillRect: () => drawOps.push('fillRect'),
      fillText: (text: string) => drawOps.push(`text:${text}`),
      setLineDash: () => undefined,
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt' as CanvasLineCap,
      lineJoin: 'miter' as CanvasLineJoin,
      globalAlpha: 1,
      font: '12px sans-serif',
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'alphabetic' as CanvasTextBaseline,
    };
    const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngExport = await ExportHierarchyAsPng(layout, {
      Title: 'ICF Org Chart',
      Appearance: 'dark',
      Scale: 2,
      FontsReady: async () => true,
      CreateCanvas: (w, h) => ({
        width: w,
        height: h,
        getContext: () => mockCtx,
        convertToBlob: async () => new Blob([fakePngBytes], { type: 'image/png' }),
      }),
    });
    expect(pngExport.MimeType).toBe('image/png');
    expect(pngExport.Scale).toBe(2);
    expect(pngExport.Width).toBe(Math.ceil(svgExport.Width * 2));
    expect(pngExport.Height).toBe(Math.ceil(svgExport.Height * 2));
    expect(drawOps.some((op) => op.includes('ICF Governing Board'))).toBe(true);
    expect(drawOps.some((op) => op.includes('Competitions Division'))).toBe(true);
  });

  it('mounts MJHierarchyController with shaded groups, orthogonal links, toolbar exports, and preserved selection/focus on relayout', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const exportedFormats: Array<'svg' | 'png'> = [];
    const orientationEvents: string[] = [];

    const ctrl = new MJHierarchyController({
      Container: host,
      AriaLabel: 'ICF Organization Hierarchy',
      Records: ICF_ORG_NODES.map((n) => ({ ...n })),
      Groups: ICF_EXPLICIT_GROUPS,
      OnExportAction: (fmt) => exportedFormats.push(fmt),
      OnOrientationAction: (prev, next) => orientationEvents.push(`${prev}->${next}`),
    });

    expect(host.querySelectorAll('.mj-hc-group').length).toBe(3);
    expect(host.querySelectorAll('.mj-hc-link[data-routing="orthogonal"]').length).toBe(5);
    expect(host.querySelector('[data-mj-export="svg"]')).not.toBeNull();
    expect(host.querySelector('[data-mj-export="png"]')).not.toBeNull();

    // Select a node and switch orientation -> selection identity preserved across relayout
    ctrl.SelectNode('icf-jury');
    expect(ctrl.SelectedKeys).toEqual(['icf-jury']);
    ctrl.Orientation = 'left-to-right';
    expect(orientationEvents).toEqual(['top-to-bottom->left-to-right']);
    expect(ctrl.SelectedKeys).toEqual(['icf-jury']);
    expect(host.querySelector('[data-node-id="icf-jury"]')?.classList.contains('selected')).toBe(true);

    // Focus a subtree and update groups -> focus identity preserved
    ctrl.SetFocusNode('icf-cup');
    ctrl.SetGroups(ICF_EXPLICIT_GROUPS);
    expect(ctrl.GetState().focusRecordId).toBe('icf-cup');
    expect(host.querySelectorAll('.mj-hc-group').length).toBe(2); // div-competitions + dept-judging

    // Toolbar export buttons invoke OnExportAction cleanly
    host.querySelector<HTMLButtonElement>('[data-mj-export="svg"]')?.click();
    host.querySelector<HTMLButtonElement>('[data-mj-export="png"]')?.click();
    expect(exportedFormats).toEqual(['svg', 'png']);

    // Direct controller Export('svg') delegates to diagram-core concrete SVG
    const svgText = ctrl.Export('svg');
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('World Cheese Cup Division');
    expect(svgText).not.toContain('var(--');

    // BeforeExport cancel suppresses Export('svg')
    const cancelSpy = vi.fn((e: { Cancel: boolean }) => {
      e.Cancel = true;
    });
    ctrl.On('BeforeExport', cancelSpy);
    expect(ctrl.Export('svg')).toBe('');
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });
});
