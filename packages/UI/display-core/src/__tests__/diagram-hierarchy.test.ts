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

  it('F-3: exported SVG and PNG scene edges match active TB and LR layout link points and paths identically (with and without groups)', () => {
    for (const orientation of ['top-to-bottom', 'left-to-right'] as const) {
      for (const groups of [undefined, ICF_EXPLICIT_GROUPS] as const) {
        const layout = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
          Orientation: orientation,
          Groups: groups,
        });
        const exported = ExportHierarchyAsSvg(layout, { Title: 'ICF Parity', Appearance: 'light' });
        expect(exported.Scene.Edges).toHaveLength(layout.Links.length);

        for (const link of layout.Links) {
          const edgeKey = `${link.ParentID}->${link.ChildID}`;
          const sceneEdge = exported.Scene.Edges.find((e) => e.ID === edgeKey);
          expect(sceneEdge).toBeDefined();
          expect(sceneEdge!.Points).toEqual(link.Points);
          expect(sceneEdge!.PathD).toBe(link.PathD);
        }
      }
    }
  });

  it('F-4: paints parent Divisions before nested Departments in both SVG and PNG even when child ID sorts before parent ID', async () => {
    const cases: ReadonlyArray<{ Name: string; Groups: HierarchyGroupDescriptor[]; DivLabel: string; DeptLabel: string; DivID: string; DeptID: string }> = [
      {
        Name: 'dept-judging < div-competitions',
        Groups: ICF_EXPLICIT_GROUPS,
        DivLabel: 'Competitions Division',
        DeptLabel: 'Judging Department',
        DivID: 'div-competitions',
        DeptID: 'dept-judging',
      },
      {
        Name: 'dept-j < zz-comp',
        Groups: [
          { ID: 'zz-comp', Label: 'Competitions Division', Kind: 'division', MemberNodeIds: ['icf-cup'] },
          { ID: 'dept-j', Label: 'Judging Department', Kind: 'department', ParentGroupID: 'zz-comp', MemberNodeIds: ['icf-jury', 'icf-stewards'] },
        ],
        DivLabel: 'Competitions Division',
        DeptLabel: 'Judging Department',
        DivID: 'zz-comp',
        DeptID: 'dept-j',
      },
    ];

    for (const c of cases) {
      const layout = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
        Orientation: 'top-to-bottom',
        Groups: c.Groups,
      });
      const svgRes = ExportHierarchyAsSvg(layout, { Title: c.Name, Appearance: 'light' });
      const paintIds = svgRes.Scene.PaintOrder.map((p) => `${p.Kind}:${p.ID}`);
      const divIdx = paintIds.indexOf(`group:${c.DivID}`);
      const deptIdx = paintIds.indexOf(`group:${c.DeptID}`);
      const firstEdgeIdx = paintIds.findIndex((p) => p.startsWith('edge:'));
      const firstNodeIdx = paintIds.findIndex((p) => p.startsWith('node:'));
      expect(divIdx).toBeGreaterThanOrEqual(0);
      expect(deptIdx).toBeGreaterThan(divIdx);
      expect(firstEdgeIdx).toBeGreaterThan(deptIdx);
      expect(firstNodeIdx).toBeGreaterThan(firstEdgeIdx);

      // SVG markup paint order: outer Division appears before nested Department
      expect(svgRes.Svg.indexOf(`data-group-id="${c.DivID}"`)).toBeLessThan(
        svgRes.Svg.indexOf(`data-group-id="${c.DeptID}"`),
      );
      expect(svgRes.Svg.indexOf(c.DivLabel)).toBeLessThan(svgRes.Svg.indexOf(c.DeptLabel));

      // PNG Canvas 2D draw order: outer Division text drawn before nested Department text
      const drawTexts: string[] = [];
      const mockCtx = {
        save: () => undefined, restore: () => undefined, scale: () => undefined, translate: () => undefined,
        beginPath: () => undefined, closePath: () => undefined, moveTo: () => undefined, lineTo: () => undefined,
        bezierCurveTo: () => undefined, quadraticCurveTo: () => undefined, rect: () => undefined, clip: () => undefined,
        fill: () => undefined, stroke: () => undefined, fillRect: () => undefined, setLineDash: () => undefined,
        fillText: (text: string) => drawTexts.push(text),
        fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineCap: 'butt' as CanvasLineCap,
        lineJoin: 'miter' as CanvasLineJoin, globalAlpha: 1, font: '12px sans-serif',
        textAlign: 'left' as CanvasTextAlign, textBaseline: 'alphabetic' as CanvasTextBaseline,
      };
      const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await ExportHierarchyAsPng(layout, {
        Title: c.Name,
        Appearance: 'light',
        Scale: 2,
        FontsReady: async () => true,
        CreateCanvas: (w, h) => ({
          width: w,
          height: h,
          getContext: () => mockCtx,
          convertToBlob: async () => new Blob([fakePng], { type: 'image/png' }),
        }),
      });
      const divTextIdx = drawTexts.findIndex((t) => t.includes(c.DivLabel));
      const deptTextIdx = drawTexts.findIndex((t) => t.includes(c.DeptLabel));
      expect(divTextIdx).toBeGreaterThanOrEqual(0);
      expect(deptTextIdx).toBeGreaterThan(divTextIdx);
    }
  });

  it('F-5: keeps Department/Division boxes strictly member-only and disjoint on unbalanced trees, leaf siblings beside wide departments, and cross-department reparents in TB and LR', () => {
    const overlaps = (
      a: { X: number; Y: number; Width: number; Height: number },
      b: { X: number; Y: number; Width: number; Height: number },
    ): boolean => a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;

    const assertGroupIntegrity = (
      layout: ReturnType<typeof HierarchyLayoutEngine.BuildLayout>,
      nodeW = 220,
      nodeH = 84,
    ): void => {
      const byId = new Map(layout.Groups.map((g) => [g.ID, g]));
      const isAnc = (ancId: string, descId: string): boolean => {
        let cur = byId.get(descId)?.ParentGroupID ?? null;
        while (cur) {
          if (cur === ancId) return true;
          cur = byId.get(cur)?.ParentGroupID ?? null;
        }
        return false;
      };
      for (const g of layout.Groups) {
        const gRect = { X: g.X, Y: g.Y, Width: g.Width, Height: g.Height };
        const fullMembers = new Set<string>(g.MemberNodeIds);
        for (const other of layout.Groups) {
          if (other.ID !== g.ID && isAnc(g.ID, other.ID)) {
            for (const m of other.MemberNodeIds) fullMembers.add(m);
          }
        }
        // Every non-member node must sit strictly outside this group's rectangle
        for (const n of layout.Nodes) {
          if (fullMembers.has(n.ID)) continue;
          expect(overlaps(gRect, { X: n.X, Y: n.Y, Width: nodeW, Height: nodeH })).toBe(false);
        }
        // Unrelated groups must never overlap each other
        for (const other of layout.Groups) {
          if (other.ID === g.ID || isAnc(g.ID, other.ID) || isAnc(other.ID, g.ID)) continue;
          expect(overlaps(gRect, { X: other.X, Y: other.Y, Width: other.Width, Height: other.Height })).toBe(false);
        }
      }
    };

    // Unbalanced tree: wide 5-child Judging dept + ungrouped Legal leaf + Press dept
    const unbalancedNodes: HierarchyNodeInput[] = [
      { ID: 'board', Name: 'ICF Board', ParentID: null },
      { ID: 'judging', Name: 'A Judging', ParentID: 'board' },
      { ID: 'j1', Name: 'Panel 1', ParentID: 'judging' },
      { ID: 'j2', Name: 'Panel 2', ParentID: 'judging' },
      { ID: 'j3', Name: 'Panel 3', ParentID: 'judging' },
      { ID: 'j4', Name: 'Panel 4', ParentID: 'judging' },
      { ID: 'j5', Name: 'Panel 5', ParentID: 'judging' },
      { ID: 'legal', Name: 'B Legal', ParentID: 'board' },
      { ID: 'press', Name: 'C Press', ParentID: 'board' },
    ];
    const judgingOnly: HierarchyGroupDescriptor[] = [
      { ID: 'dept-judging', Label: 'Judging Department', Kind: 'department', MemberNodeIds: ['judging', 'j1', 'j2', 'j3', 'j4', 'j5'] },
    ];
    const judgingAndPress: HierarchyGroupDescriptor[] = [
      ...judgingOnly,
      { ID: 'dept-press', Label: 'Press Department', Kind: 'department', MemberNodeIds: ['press'] },
    ];

    // Cross-department post-reparent: icf-stewards moved under icf-standards while still in dept-judging
    const reparentedNodes = ICF_ORG_NODES.map((n) =>
      n.ID === 'icf-stewards' ? { ...n, ParentID: 'icf-standards' } : n,
    );

    for (const orientation of ['top-to-bottom', 'left-to-right'] as const) {
      assertGroupIntegrity(HierarchyLayoutEngine.BuildLayout(unbalancedNodes, { Orientation: orientation, Groups: judgingOnly }));
      assertGroupIntegrity(HierarchyLayoutEngine.BuildLayout(unbalancedNodes, { Orientation: orientation, Groups: judgingAndPress }));
      assertGroupIntegrity(HierarchyLayoutEngine.BuildLayout(reparentedNodes, { Orientation: orientation, Groups: ICF_EXPLICIT_GROUPS }));
    }

    // Direct ProjectHierarchyGroups fallback: interleaved positions trigger split-box fallback with diagnostic
    const interleaved = [
      { ID: 'm1', X: 0, Y: 0 },
      { ID: 'outsider', X: 300, Y: 0 },
      { ID: 'm2', X: 600, Y: 0 },
    ];
    const split = ProjectHierarchyGroups(
      interleaved,
      [{ ID: 'dept-split', Label: 'Split Dept', Kind: 'department', MemberNodeIds: ['m1', 'm2'] }],
      220,
      84,
    );
    expect(split.length).toBe(2);
    expect(split.every((g) => g.IsSplit === true && g.SplitFromGroupID === 'dept-split' && Boolean(g.Diagnostic))).toBe(true);
    for (const part of split) {
      expect(overlaps({ X: part.X, Y: part.Y, Width: part.Width, Height: part.Height }, { X: 300, Y: 0, Width: 220, Height: 84 })).toBe(false);
    }
  });

  it('F-1, F-2, F-6 (L1 controller): SetGroups no-ops on identical descriptors, pan notifies OnViewportChange without AfterViewportChange, and default toolbar exports download & announce errors', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const viewportNotifications: Array<{ X: number; Y: number; Reason: string }> = [];
    let afterViewportCount = 0;
    let afterRefreshCount = 0;

    const ctrl = new MJHierarchyController({
      Container: host,
      AriaLabel: 'ICF Org Chart',
      Records: ICF_ORG_NODES.map((n) => ({ ...n })),
      Groups: ICF_EXPLICIT_GROUPS,
      OnViewportChange: (vp, reason) => viewportNotifications.push({ X: vp.X, Y: vp.Y, Reason: reason }),
    });
    ctrl.On('AfterViewportChange', () => {
      afterViewportCount++;
    });
    ctrl.On('AfterRefresh', () => {
      afterRefreshCount++;
    });

    // F-1: SetGroups with structurally equal array does NOT rebuild DOM cards
    const cardBefore = host.querySelector('[data-node-id="icf-board"]');
    ctrl.SetGroups(ICF_EXPLICIT_GROUPS.map((g) => ({ ...g, MemberNodeIds: [...g.MemberNodeIds] })));
    expect(afterRefreshCount).toBe(0);
    expect(host.querySelector('[data-node-id="icf-board"]')).toBe(cardBefore);

    // F-6: Pointer drag pan updates viewport and fires OnViewportChange('pan') with 0 AfterViewportChange events
    const svg = host.querySelector('svg.mj-hc-svg')!;
    const vpBeforePan = ctrl.Viewport;
    viewportNotifications.length = 0;
    const mkPtr = (type: string, x: number, y: number): Event => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(ev, 'pointerId', { value: 1 });
      return ev;
    };
    svg.dispatchEvent(mkPtr('pointerdown', 100, 100));
    svg.dispatchEvent(mkPtr('pointermove', 250, 180));
    svg.dispatchEvent(mkPtr('pointerup', 250, 180));
    expect(ctrl.Viewport.X).toBeCloseTo(vpBeforePan.X + 150, 2);
    expect(ctrl.Viewport.Y).toBeCloseTo(vpBeforePan.Y + 80, 2);
    expect(afterViewportCount).toBe(0);
    expect(viewportNotifications).toEqual([{ X: vpBeforePan.X + 150, Y: vpBeforePan.Y + 80, Reason: 'pan' }]);

    // F-2: Default L1 toolbar SVG button triggers named download and revokes object URL
    const createdBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    const clickedDownloads: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      return `blob:mock-${createdBlobs.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });

    try {
      host.querySelector<HTMLButtonElement>('[data-mj-export="svg"]')?.click();
      await Promise.resolve();
      expect(clickedDownloads).toEqual(['icf-org-chart.svg']);
      expect(createdBlobs).toHaveLength(1);
      expect(createdBlobs[0]!.size).toBeGreaterThan(100);
      expect(revokedUrls).toEqual(['blob:mock-1']);

      // Canceled BeforeExport suppresses download
      const cancelExport = (e: { Cancel: boolean }): void => {
        e.Cancel = true;
      };
      ctrl.On('BeforeExport', cancelExport);
      host.querySelector<HTMLButtonElement>('[data-mj-export="svg"]')?.click();
      await Promise.resolve();
      expect(clickedDownloads).toEqual(['icf-org-chart.svg']);
      ctrl.Off('BeforeExport', cancelExport);

      // PNG failure in jsdom announces failure assertively rather than silently swallowing
      const announceSpy = vi.spyOn(ctrl as unknown as { Announce: (m: string, p?: string) => void }, 'Announce');
      const pngOk = await ctrl.DownloadExport('png');
      expect(pngOk).toBe(false);
      expect(announceSpy).toHaveBeenCalledWith(expect.stringContaining('PNG export failed'), 'assertive');
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      ctrl.Destroy();
    }
  });

  it('supports touch one-finger pan, two-finger pinch-zoom, and sets touch-action: none (F-1)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJHierarchyController({
      Container: host,
      AriaLabel: 'ICF Touch Org Chart',
      Config: { parentField: 'ParentID', nameField: 'Name', allowDragDropReparent: true },
      Records: [
        { ID: 'root', ParentID: null, Name: 'ICF Board' },
        { ID: 'child', ParentID: 'root', Name: 'Standards' },
      ],
    });
    try {
      const svg = host.querySelector('svg.mj-hc-svg') as SVGSVGElement;
      expect(svg).toBeTruthy();
      expect(svg.style.touchAction).toBe('none');
      svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });

      const dispatchPointer = (type: string, init: Record<string, unknown>, target: EventTarget = svg): void => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>;
        Object.assign(ev, init);
        target.dispatchEvent(ev as unknown as Event);
      };

      const startVp = { ...ctrl.Viewport };
      // One-finger touch pan starting on a node card pans cleanly even when allowDragDropReparent=true
      const card = host.querySelector('.mj-node-card') as HTMLElement;
      expect(card).toBeTruthy();
      dispatchPointer('pointerdown', { pointerId: 11, pointerType: 'touch', button: 0, clientX: 200, clientY: 200 }, card);
      dispatchPointer('pointermove', { pointerId: 11, pointerType: 'touch', button: 0, clientX: 150, clientY: 120 }, svg);
      dispatchPointer('pointerup', { pointerId: 11, pointerType: 'touch', button: 0, clientX: 150, clientY: 120 }, svg);
      expect(ctrl.Viewport.X).toBeCloseTo(startVp.X - 50, 1);
      expect(ctrl.Viewport.Y).toBeCloseTo(startVp.Y - 80, 1);

      // Two-finger pinch doubles distance -> zooms in cleanly; 3rd pointer ignored
      const prePinchScale = ctrl.Viewport.Scale;
      dispatchPointer('pointerdown', { pointerId: 21, pointerType: 'touch', button: 0, clientX: 300, clientY: 250 });
      dispatchPointer('pointerdown', { pointerId: 22, pointerType: 'touch', button: 0, clientX: 400, clientY: 250 });
      dispatchPointer('pointerdown', { pointerId: 23, pointerType: 'touch', button: 0, clientX: 500, clientY: 250 });
      dispatchPointer('pointermove', { pointerId: 21, pointerType: 'touch', button: 0, clientX: 250, clientY: 250 });
      dispatchPointer('pointermove', { pointerId: 22, pointerType: 'touch', button: 0, clientX: 450, clientY: 250 });
      dispatchPointer('pointerup', { pointerId: 22, pointerType: 'touch', button: 0, clientX: 450, clientY: 250 });
      dispatchPointer('pointerup', { pointerId: 21, pointerType: 'touch', button: 0, clientX: 250, clientY: 250 });
      expect(ctrl.Viewport.Scale).toBeGreaterThan(prePinchScale * 1.5);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('allows mouse pan from node cards when allowDragDropReparent is false and suppresses trailing click (F-2)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJHierarchyController({
      Container: host,
      AriaLabel: 'ICF ReadOnly Org Chart',
      Config: { parentField: 'ParentID', nameField: 'Name', allowDragDropReparent: false },
      Records: [
        { ID: 'root', ParentID: null, Name: 'ICF Board' },
        { ID: 'child', ParentID: 'root', Name: 'Standards' },
      ],
    });
    const selected: string[] = [];
    ctrl.On('AfterNodeSelect', (e) => selected.push(e.NodeID));
    try {
      const svg = host.querySelector('svg.mj-hc-svg') as SVGSVGElement;
      const card = host.querySelector('.mj-node-card') as HTMLElement;
      const before = { ...ctrl.Viewport };
      const dispatchPointer = (type: string, init: Record<string, unknown>, target: EventTarget): void => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as Record<string, unknown>;
        Object.assign(ev, init);
        target.dispatchEvent(ev as unknown as Event);
      };
      dispatchPointer('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 }, card);
      dispatchPointer('pointermove', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 180, clientY: 160 }, svg);
      dispatchPointer('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 180, clientY: 160 }, svg);
      card.click(); // Trailing click after real pan must be suppressed
      expect(ctrl.Viewport.X).toBeCloseTo(before.X + 80, 1);
      expect(ctrl.Viewport.Y).toBeCloseTo(before.Y + 60, 1);
      expect(selected).toHaveLength(0);

      // Normal click without pan still selects node
      card.click();
      expect(selected).toHaveLength(1);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('never throws on invalid free-form colors or unlisted CSS variables and preserves depth accents & header overlay (F-3, F-4, F-5)', () => {
    const layout = HierarchyLayoutEngine.BuildLayout(
      [
        { ID: 'root', ParentID: null, Name: 'ICF Root', Color: 'fa-red' },
        { ID: 'c1', ParentID: 'root', Name: 'Blue Team', Color: 'Blue-ish' },
        { ID: 'c2', ParentID: 'root', Name: 'Warn Token', Color: 'var(--mj-color-warning-500)' },
        { ID: 'c3', ParentID: 'c1', Name: 'Default Depth Accent' },
      ],
      {
        Orientation: 'top-to-bottom',
        Groups: [
          { ID: 'dept-1', Label: 'Education Department', Kind: 'department', MemberNodeIds: ['c1', 'c3'], AccentColor: 'not-a-color' },
        ],
      },
    );

    const exported = ExportHierarchyAsSvg(layout, { Appearance: 'light' });
    expect(exported.Svg).toContain('<svg');
    expect(exported.Svg).not.toContain('var(--');
    expect(exported.Svg).toContain('class="mj-hc-group-labels"');
    expect(exported.Svg).toContain('Education Department');
    // Depth-based accent fallback preserved for node without Color (depth 2 -> status-success token)
    const c3Doc = BuildHierarchyDiagramDocument(layout).Nodes.find((n) => n.ID === 'c3');
    expect(c3Doc?.AccentColor).toBe('var(--mj-status-success)');

    // Live controller paints group header labels AFTER links layer
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJHierarchyController({
      Container: host,
      AriaLabel: 'ICF Color Guard Chart',
      Config: { parentField: 'ParentID', nameField: 'Name', colorField: 'Color' },
      Records: [
        { ID: 'root', ParentID: null, Name: 'ICF Root', Color: 'fa-red' },
        { ID: 'c1', ParentID: 'root', Name: 'Blue Team', Color: 'Blue-ish' },
        { ID: 'c3', ParentID: 'c1', Name: 'Default Depth Accent' },
      ],
      Groups: [{ ID: 'dept-1', Label: 'Education Department', Kind: 'department', MemberNodeIds: ['c1', 'c3'] }],
    });
    try {
      const zoomChildren = Array.from(host.querySelector('.mj-hc-zoom-layer')?.children ?? []).map((el) => el.getAttribute('class'));
      expect(zoomChildren.indexOf('mj-hc-group-labels')).toBeGreaterThan(zoomChildren.indexOf('mj-hc-links'));
      expect(() => ctrl.ExportSvg()).not.toThrow();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('preserves named, oklch, and color-mix colors while guarding malformed rgb()/hsl() without throwing (C4-2)', () => {
    const layout = HierarchyLayoutEngine.BuildLayout(
      [
        { ID: 'n-red', ParentID: null, Name: 'Named Red', Color: 'red' },
        { ID: 'n-oklch', ParentID: 'n-red', Name: 'OKLCH Teal', Color: 'oklch(0.7 0.1 200)' },
        { ID: 'n-mix', ParentID: 'n-red', Name: 'Color Mix', Color: 'color-mix(in srgb, #ff0000 50%, #0000ff)' },
        { ID: 'n-bad-rgb', ParentID: 'n-red', Name: 'Bad RGB', Color: 'rgb(999)' },
        { ID: 'n-bad-hsl', ParentID: 'n-red', Name: 'Bad HSL', Color: 'hsl(foo)' },
      ],
      { Orientation: 'top-to-bottom' },
    );

    const exported = ExportHierarchyAsSvg(layout, { Appearance: 'light' });
    const byId = new Map(exported.Document.Nodes.map((n) => [n.ID, n.AccentColor]));
    expect(byId.get('n-red')).toBe('#ff0000');
    expect(byId.get('n-oklch')).not.toBe(exported.Theme.Primary);
    expect(byId.get('n-mix')).toBe('#800080');
    expect(byId.get('n-bad-rgb')).toBe(exported.Theme.Primary);
    expect(byId.get('n-bad-hsl')).toBe(exported.Theme.Primary);
    expect(exported.Svg).not.toContain('var(--');
  });

  it('paints group header overlay pills and titles AFTER connector strokes in PNG export (C4-3)', async () => {
    const layout = HierarchyLayoutEngine.BuildLayout(ICF_ORG_NODES, {
      Orientation: 'top-to-bottom',
      Groups: ICF_EXPLICIT_GROUPS,
    });
    const ops: string[] = [];
    const fakeCtx = {
      save: () => {},
      restore: () => {},
      scale: () => {},
      translate: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {}, bezierCurveTo: () => {}, arc: () => {}, ellipse: () => {}, strokeText: () => {},
      arcTo: () => {},
      rect: () => {},
      clip: () => {},
      fill: () => {},
      stroke: () => { ops.push('stroke'); },
      fillRect: () => { ops.push('fillRect'); },
      strokeRect: () => {},
      setLineDash: () => {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      fillText: (t: string) => { ops.push(`fillText:${t}`); },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
    };
    const fakeCanvas = {
      width: 100,
      height: 100,
      getContext: () => fakeCtx,
      convertToBlob: async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    };

    const png = await ExportHierarchyAsPng(layout, {
      Appearance: 'light',
      CreateCanvas: () => fakeCanvas as unknown as HTMLCanvasElement,
    });
    expect(png.Bytes.byteLength).toBeGreaterThan(0);
    const lastStrokeIdx = ops.lastIndexOf('stroke');
    const lastHeaderTextIdx = ops.findLastIndex((entry) => entry.includes('Judging Department'));
    expect(lastStrokeIdx).toBeGreaterThan(-1);
    expect(lastHeaderTextIdx).toBeGreaterThan(lastStrokeIdx);
  });
});
