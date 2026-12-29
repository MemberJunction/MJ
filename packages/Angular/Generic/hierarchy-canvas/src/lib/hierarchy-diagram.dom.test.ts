import { Component, TemplateRef, ViewChild, signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { HierarchyCanvasComponent } from './hierarchy-canvas.component';
import {
  BeforeNodeReparentEventArgs,
  HierarchyExportRequestedEventArgs,
} from './hierarchy-canvas.events';
import type {
  HierarchyCanvasGroup,
  HierarchyCanvasNode,
  HierarchyNodeSlotContext,
  HierarchyToolbarSlotContext,
} from './hierarchy-canvas.types';

/**
 * PR2-S06: Verifies `<mj-hierarchy-canvas>` diagram-core adoption (§5.6):
 * - Optional explicit Department/Division grouping via `[Groups]` (never inferred from labels)
 * - Toolbar SVG/PNG export actions with cancelable `ExportRequested`
 * - Orthogonal TB/LR routes, preserved radial & focus semantics, and preserved selection across relayouts
 * - Keyboard navigation & move mode, TemplateRef slots (Node, DetailDrawer, Toolbar), search, and canceled reparent
 */

const ICF_NODES: HierarchyCanvasNode<{ unit: string }>[] = [
  { ID: 'icf-board', Name: 'ICF Governing Board', ParentID: null, Subtitle: 'Governance', Data: { unit: 'Board' } },
  { ID: 'icf-cup', Name: 'World Cheese Cup Division', ParentID: 'icf-board', Subtitle: 'Competitions', Data: { unit: 'Cup' } },
  { ID: 'icf-standards', Name: 'Raw-Milk Standards Office', ParentID: 'icf-board', Subtitle: 'Standards', Data: { unit: 'Standards' } },
  { ID: 'icf-jury', Name: 'Anonymous Tasting Jury', ParentID: 'icf-cup', Subtitle: 'Scoring', Data: { unit: 'Jury' } },
  { ID: 'icf-stewards', Name: 'Flight Stewards Desk', ParentID: 'icf-cup', Subtitle: 'Staging', Data: { unit: 'Stewards' } },
];

const ICF_GROUPS: HierarchyCanvasGroup[] = [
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
    MemberNodeIds: ['icf-standards'],
  },
];

@Component({
  standalone: true,
  imports: [HierarchyCanvasComponent],
  template: `
    <mj-hierarchy-canvas
      [Nodes]="Nodes"
      [Groups]="Groups()"
      [Orientation]="Orientation"
      [AllowDragDropReparent]="true"
      [DetailDrawerTemplate]="detailTpl"
      [ToolbarActionsTemplate]="toolbarTpl"
      (ExportRequested)="OnExportRequested($event)">
    </mj-hierarchy-canvas>
    <ng-template #detailTpl let-node>
      <div class="icf-detail-slot" [attr.data-detail-node]="node.ID">Unit: {{ node.Data?.unit }}</div>
    </ng-template>
    <ng-template #toolbarTpl let-orientation="Orientation" let-count="NodeCount">
      <span class="icf-toolbar-slot">{{ orientation }}:{{ count }}</span>
    </ng-template>
  `,
})
class GroupedHierarchyHostComponent {
  @ViewChild(HierarchyCanvasComponent, { static: true })
  public Canvas!: HierarchyCanvasComponent<{ unit: string }>;
  @ViewChild('detailTpl', { static: true })
  public DetailTpl!: TemplateRef<HierarchyNodeSlotContext<{ unit: string }>>;
  @ViewChild('toolbarTpl', { static: true })
  public ToolbarTpl!: TemplateRef<HierarchyToolbarSlotContext>;

  public Nodes = ICF_NODES;
  public Groups = signal<HierarchyCanvasGroup[]>(ICF_GROUPS);
  public Orientation: 'top-to-bottom' | 'left-to-right' | 'radial' = 'top-to-bottom';
  public ExportTrace: string[] = [];
  public CancelExports = false;

  public OnExportRequested(args: HierarchyExportRequestedEventArgs<HierarchyCanvasComponent<{ unit: string }>>): void {
    this.ExportTrace.push(args.Format);
    if (this.CancelExports) {
      args.Cancel = true;
    }
  }
}

describe('HierarchyCanvasComponent Diagram-Core Adoption (PR2-S06)', () => {
  it('renders explicit Department/Division groups, orthogonal TB/LR links, and concrete SVG exports', () => {
    const fixture = renderComponentFixture(GroupedHierarchyHostComponent, {
      imports: [GroupedHierarchyHostComponent],
    });
    fixture.detectChanges();

    const host = fixture.componentInstance;
    const canvas = host.Canvas;
    expect(canvas.RenderedGroups).toHaveLength(3);
    expect(canvas.RenderedLinks).toHaveLength(4);
    expect(fixture.nativeElement.querySelectorAll('.mj-hc-group').length).toBe(3);
    expect(fixture.nativeElement.querySelectorAll('.mj-hc-link[data-routing="orthogonal"]').length).toBe(4);

    for (const link of canvas.RenderedLinks) {
      expect(link.PathData.startsWith('M ')).toBe(true);
      expect(link.Degraded).toBe(false);
    }

    // ExportAsSVG produces standalone concrete SVG without unresolved var() tokens
    const svg = canvas.ExportAsSVG();
    expect(svg).toContain('<svg');
    expect(svg).toContain('ICF Governing Board');
    expect(svg).toContain('Competitions Division');
    expect(svg).toContain('Judging Department');
    expect(svg).not.toContain('var(--');

    // Removing explicit Groups removes group containers (never inferred from label text)
    host.Groups.set([]);
    fixture.detectChanges();
    expect(canvas.RenderedGroups).toEqual([]);
    expect(fixture.nativeElement.querySelectorAll('.mj-hc-group').length).toBe(0);
  });

  it('wires toolbar export actions, cancelable ExportRequested, and detail drawer TemplateRef', () => {
    const fixture = renderComponentFixture(GroupedHierarchyHostComponent, {
      imports: [GroupedHierarchyHostComponent],
    });
    fixture.detectChanges();

    const host = fixture.componentInstance;
    const canvas = host.Canvas;
    host.CancelExports = true;

    const svgBtn = fixture.nativeElement.querySelector('[data-mj-export="svg"]') as HTMLButtonElement | null;
    const pngBtn = fixture.nativeElement.querySelector('[data-mj-export="png"]') as HTMLButtonElement | null;
    expect(svgBtn).not.toBeNull();
    expect(pngBtn).not.toBeNull();

    svgBtn!.click();
    pngBtn!.click();
    expect(host.ExportTrace).toEqual(['svg', 'png']);

    // Double-clicking a node mounts the DetailDrawerTemplate slot
    const juryNode = canvas.RenderedNodes.find((n) => n.ID === 'icf-jury')!;
    canvas.OnNodeDoubleClick(juryNode, new MouseEvent('dblclick'));
    fixture.detectChanges();
    const detailSlot = fixture.nativeElement.querySelector('.icf-detail-slot');
    expect(detailSlot).not.toBeNull();
    expect(detailSlot?.textContent).toContain('Unit: Jury');
  });

  it('preserves selected and focused identity across orientation relayouts, search, keyboard moves, and canceled reparent', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: {
        Nodes: ICF_NODES,
        Groups: ICF_GROUPS,
        AllowDragDropReparent: true,
      },
    });
    const comp = fixture.componentInstance;

    // Select & switch TB -> LR -> radial -> TB while preserving selection
    comp.SelectItems(['icf-jury']);
    expect(comp.SelectedNodeId).toBe('icf-jury');
    comp.SetOrientation('left-to-right');
    expect(comp.SelectedNodeId).toBe('icf-jury');
    expect(comp.RenderedNodes.find((n) => n.ID === 'icf-jury')?.IsSelected).toBe(true);

    comp.SetOrientation('radial');
    expect(comp.SelectedNodeId).toBe('icf-jury');
    expect(query(fixture, '.mj-hc-link[data-routing="straight"]')).not.toBeNull();

    comp.SetOrientation('top-to-bottom');
    expect(comp.SelectedNodeId).toBe('icf-jury');

    // Focus subtree filters visible groups and preserves focus across group updates
    expect(comp.SetFocusRoot('icf-cup')).toBe(true);
    expect(comp.RenderedGroups.map((g) => g.ID).sort()).toEqual(['dept-judging', 'div-competitions']);
    comp.Groups = [...ICF_GROUPS];
    expect(comp.FocusNodeId).toBe('icf-cup');
    comp.ResetFocus();

    // Search expands collapsed ancestors
    comp.CollapseNode('icf-cup');
    expect(comp.RenderedNodes.some((n) => n.ID === 'icf-stewards')).toBe(false);
    comp.Search('Stewards');
    expect(comp.MatchingNodeCount).toBe(1);
    expect(comp.RenderedNodes.some((n) => n.ID === 'icf-stewards')).toBe(true);
    comp.ClearSearch();

    // Keyboard move mode + canceled reparent keeps parent unchanged
    const cancelSub = comp.BeforeNodeReparent.subscribe(
      (e: BeforeNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
        e.Cancel = true;
      },
    );
    comp.StartKeyboardMove('icf-stewards');
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(comp.Nodes.find((n) => n.ID === 'icf-stewards')?.ParentID).toBe('icf-cup');
    cancelSub.unsubscribe();

    // Allowing reparent moves node cleanly and updates orthogonal links
    const afterSpy = vi.fn();
    comp.AfterNodeReparent.subscribe(afterSpy);
    expect(comp.ReparentNode('icf-stewards', 'icf-standards')).toBe(true);
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(comp.Nodes.find((n) => n.ID === 'icf-stewards')?.ParentID).toBe('icf-standards');
  });

  it('F-2: uncanceled toolbar Export SVG and PNG clicks trigger named downloads and revoke object URLs while canceled clicks download nothing', async () => {
    const fixture = renderComponentFixture(GroupedHierarchyHostComponent, {
      imports: [GroupedHierarchyHostComponent],
    });
    fixture.detectChanges();

    const host = fixture.componentInstance;
    const canvas = host.Canvas;
    const blobs: Blob[] = [];
    const revoked: string[] = [];
    const downloads: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return `blob:canvas-${blobs.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => revoked.push(url));
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngSpy = vi.spyOn(canvas, 'ExportAsPNG').mockResolvedValue({
      Blob: new Blob([fakePngBytes], { type: 'image/png' }),
      Bytes: fakePngBytes,
      Width: 640,
      Height: 360,
      Scale: 2,
      MimeType: 'image/png',
    });

    try {
      const svgBtn = fixture.nativeElement.querySelector('[data-mj-export="svg"]') as HTMLButtonElement;
      const pngBtn = fixture.nativeElement.querySelector('[data-mj-export="png"]') as HTMLButtonElement;

      // Canceled clicks trigger 0 downloads
      host.CancelExports = true;
      svgBtn.click();
      pngBtn.click();
      await Promise.resolve();
      expect(downloads).toEqual([]);
      expect(blobs).toHaveLength(0);

      // Uncanceled clicks trigger non-empty SVG & PNG downloads and revoke URLs
      host.CancelExports = false;
      svgBtn.click();
      pngBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(downloads).toEqual(['interactive-hierarchy-canvas.svg', 'interactive-hierarchy-canvas.png']);
      expect(blobs).toHaveLength(2);
      expect(blobs[0]!.size).toBeGreaterThan(100);
      expect(blobs[1]!.size).toBe(fakePngBytes.byteLength);
      expect(revoked).toEqual(['blob:canvas-1', 'blob:canvas-2']);

      // PNG rejection announces failure instead of swallowing silently
      pngSpy.mockRejectedValueOnce(new Error('Canvas context unavailable'));
      const announceSpy = vi.spyOn(canvas.Controller!, 'AnnounceStatus');
      pngBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(announceSpy).toHaveBeenCalledWith(expect.stringContaining('PNG export failed'), 'assertive');
    } finally {
      clickSpy.mockRestore();
      pngSpy.mockRestore();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('F-1 & F-6: preserves pointer pan across GetState, equivalent Groups updates, Nodes updates, and center-anchored ZoomIn without spurious ZoomChange', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: {
        Nodes: ICF_NODES,
        Groups: ICF_GROUPS,
      },
    });
    const comp = fixture.componentInstance;
    const zoomEmissions: number[] = [];
    comp.ZoomChange.subscribe((z: number) => zoomEmissions.push(z));

    const svg = fixture.nativeElement.querySelector('svg.mj-hc-svg') as SVGSVGElement;
    const cardBefore = fixture.nativeElement.querySelector('[data-node-id="icf-board"]');
    const stateBefore = comp.GetState();

    const mkPtr = (type: string, x: number, y: number): Event => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(ev, 'pointerId', { value: 7 });
      return ev;
    };
    svg.dispatchEvent(mkPtr('pointerdown', 100, 100));
    svg.dispatchEvent(mkPtr('pointermove', 240, 190));
    svg.dispatchEvent(mkPtr('pointerup', 240, 190));

    // Pan synced immediately into GetState() with zero spurious ZoomChange emissions
    const stateAfterPan = comp.GetState();
    expect(stateAfterPan.PanX).toBeCloseTo(stateBefore.PanX + 140, 2);
    expect(stateAfterPan.PanY).toBeCloseTo(stateBefore.PanY + 90, 2);
    expect(zoomEmissions).toEqual([]);

    // Re-binding an equivalent Groups array is a strict no-op (card identity & transform unchanged)
    comp.Groups = ICF_GROUPS.map((g) => ({ ...g, MemberNodeIds: [...g.MemberNodeIds] }));
    expect(fixture.nativeElement.querySelector('[data-node-id="icf-board"]')).toBe(cardBefore);
    expect(comp.GetState().PanX).toBeCloseTo(stateAfterPan.PanX, 2);
    expect(comp.GetState().PanY).toBeCloseTo(stateAfterPan.PanY, 2);

    // Updating Nodes preserves panned PanX/PanY instead of jumping back to pre-pan origin
    comp.Nodes = [
      ...ICF_NODES,
      { ID: 'icf-auditors', Name: 'Cellar Auditors', ParentID: 'icf-standards', Subtitle: 'Audits' },
    ];
    expect(comp.GetState().PanX).toBeCloseTo(stateAfterPan.PanX, 2);
    expect(comp.GetState().PanY).toBeCloseTo(stateAfterPan.PanY, 2);

    // ZoomIn delegates to center-anchored controller.SetZoomLevel (shifts PanX/PanY around viewport center, not origin)
    const preZoom = comp.GetState();
    comp.ZoomIn();
    const postZoom = comp.GetState();
    expect(postZoom.ZoomLevel).toBeGreaterThan(preZoom.ZoomLevel);
    expect(postZoom.PanX).not.toBeCloseTo(preZoom.PanX, 1);
    expect(zoomEmissions).toHaveLength(1);
  });
});
