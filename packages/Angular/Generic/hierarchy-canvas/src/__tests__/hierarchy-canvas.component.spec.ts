import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { HierarchyCanvasComponent } from '../lib/hierarchy-canvas.component';
import { BeforeNodeReparentEventArgs } from '../lib/hierarchy-canvas.events';
import type { HierarchyCanvasNode } from '../lib/hierarchy-canvas.types';

const SAMPLE_NODES: HierarchyCanvasNode[] = [
  { ID: 'root', Name: 'HQ', ParentID: null },
  { ID: 'eng', Name: 'Engineering', ParentID: 'root' },
  { ID: 'sales', Name: 'Sales', ParentID: 'root' },
  { ID: 'web', Name: 'Web Platform', ParentID: 'eng' },
];

describe('HierarchyCanvasComponent (L1A standalone — Pure Containment)', () => {
  it('mounts MJHierarchyController into .mj-ng-l1-host and destroys cleanly on unmount', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES },
    });
    const comp = fixture.componentInstance;
    const ctrl = comp.Controller;
    expect(ctrl).not.toBeNull();
    expect(ctrl?.IsMounted).toBe(true);
    expect(query(fixture, '[data-mj-hierarchy="true"]')).not.toBeNull();
    expect(query(fixture, 'svg.mj-hc-svg')).not.toBeNull();

    fixture.destroy();
    expect(ctrl?.IsDestroyed).toBe(true);
    expect(comp.Controller).toBeNull();
  });

  it('lays out top-down, left-to-right, and radial orientations via MJHierarchyController', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES, Orientation: 'top-to-bottom' },
    });
    const comp = fixture.componentInstance;
    expect(comp.RenderedNodes.length).toBe(4);
    expect(comp.RenderedLinks.length).toBe(3);

    comp.SetOrientation('left-to-right');
    expect(comp.Orientation).toBe('left-to-right');
    expect(comp.RenderedNodes.length).toBe(4);

    comp.SetOrientation('radial');
    expect(comp.Orientation).toBe('radial');
    expect(comp.RenderedNodes.length).toBe(4);
  });

  it('supports path search and ancestor auto-expansion', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES },
    });
    const comp = fixture.componentInstance;
    comp.CollapseNode('eng');
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(false);

    comp.Search('web');
    expect(comp.MatchingNodeCount).toBe(1);
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(true);
  });

  it('supports cancelable BeforeNodeReparent and keyboard move mode', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES, AllowDragDropReparent: true },
    });
    const comp = fixture.componentInstance;

    // Prevent cycles
    expect(comp.ReparentNode('root', 'web')).toBe(false);

    // Cancelable BeforeNodeReparent
    let sawBefore = false;
    const sub = comp.BeforeNodeReparent.subscribe((e: BeforeNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
      sawBefore = true;
      e.Cancel = true;
    });
    expect(comp.ReparentNode('web', 'sales')).toBe(false);
    expect(sawBefore).toBe(true);
    expect(comp.Nodes.find((n) => n.ID === 'web')?.ParentID).toBe('eng');
    sub.unsubscribe();

    // Commit when allowed
    expect(comp.ReparentNode('web', 'sales')).toBe(true);
    expect(comp.Nodes.find((n) => n.ID === 'web')?.ParentID).toBe('sales');

    // Keyboard move mode
    comp.StartKeyboardMove('web');
    expect(comp.KeyboardMoveSourceId).toBe('web');
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(comp.KeyboardMoveSourceId).toBeNull();
  });

  it('supports subtree focus and accessible outline table toggle', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES },
    });
    const comp = fixture.componentInstance;
    expect(query(fixture, 'table')).not.toBeNull();
    expect(comp.SetFocusRoot('eng')).toBe(true);
    expect(comp.RenderedNodes.map((n) => n.ID).sort()).toEqual(['eng', 'web']);
    comp.ResetFocus();
    expect(comp.RenderedNodes.length).toBe(4);
    comp.ToggleAccessibleTable();
    expect(comp.ShowAccessibleTable).toBe(true);
  });

  it('auto-fits once when Nodes arrive asynchronously after view init without emitting ZoomChange (F-1)', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: [] },
    });
    const comp = fixture.componentInstance;
    const zoomEmissions: number[] = [];
    comp.ZoomChange.subscribe((z: number) => zoomEmissions.push(z));

    expect(comp.CanvasTransform).toBe('translate(0, 0) scale(1)');
    fixture.componentRef.setInput('Nodes', SAMPLE_NODES);
    fixture.detectChanges();

    expect(comp.CanvasTransform).not.toBe('translate(0, 0) scale(1)');
    expect(zoomEmissions).toEqual([]);

    const transformAfterFirstFit = comp.CanvasTransform;
    comp.SetZoomLevel(0.6, false);
    const customTransform = comp.CanvasTransform;
    fixture.componentRef.setInput('Nodes', [
      ...SAMPLE_NODES,
      { ID: 'mobile', Name: 'Mobile', ParentID: 'eng' },
    ]);
    fixture.detectChanges();

    // Auto-fit does not re-run after first non-empty fit
    expect(comp.CanvasTransform).toBe(customTransform);
    expect(comp.CanvasTransform).not.toBe(transformAfterFirstFit);
    expect(zoomEmissions).toEqual([]);
  });

  it('preserves saved ZoomLevel during initial synchronous auto-fit and skips ZoomChange (F-1)', () => {
    const zoomEmissions: number[] = [];
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES, ZoomLevel: 0.75 },
      setup: (instance: HierarchyCanvasComponent) => {
        instance.ZoomChange.subscribe((z: number) => zoomEmissions.push(z));
      },
    });
    const comp = fixture.componentInstance;
    expect(comp.ZoomLevel).toBeCloseTo(0.75, 5);
    expect(comp.CanvasTransform).toContain('scale(0.750)');
    expect(comp.CanvasTransform).not.toBe('translate(0, 0) scale(1)');
    expect(zoomEmissions).toEqual([]);
  });

  it('seeds collapsedIds once from InitialExpandDepth and allows expanding and selecting without re-applying depth (F-2)', () => {
    const fixture = renderComponentFixture(HierarchyCanvasComponent, {
      imports: [HierarchyCanvasComponent],
      inputs: { Nodes: SAMPLE_NODES, InitialExpandDepth: 1 },
    });
    const comp = fixture.componentInstance;

    // Depth 0 (root) expanded; depth 1 node with children (eng) collapsed -> web hidden
    expect(comp.RenderedNodes.some((n) => n.ID === 'eng')).toBe(true);
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(false);
    expect(comp.RenderedNodes.find((n) => n.ID === 'eng')?.IsExpanded).toBe(false);

    // Selecting a node must NOT suddenly expand collapsed branches
    comp.OnNodeClick(comp.RenderedNodes.find((n) => n.ID === 'sales')!, new MouseEvent('click'));
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(false);

    // Expanding a node at InitialExpandDepth must work and show its children
    expect(comp.ExpandNode('eng')).toBe(true);
    expect(comp.RenderedNodes.find((n) => n.ID === 'eng')?.IsExpanded).toBe(true);
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(true);

    // CollapseAll + ExpandAll work purely via collapsedIds
    comp.CollapseAll();
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(false);
    comp.ExpandAll();
    expect(comp.RenderedNodes.some((n) => n.ID === 'web')).toBe(true);
  });
});
