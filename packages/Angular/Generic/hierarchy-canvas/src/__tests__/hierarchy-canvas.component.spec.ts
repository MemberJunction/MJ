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

describe('HierarchyCanvasComponent (L1A standalone)', () => {
  it('lays out top-down, left-to-right, and radial orientations via HierarchyLayoutEngine', () => {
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
    expect(query(fixture, 'table.mj-hc-table')).not.toBeNull();
    expect(comp.SetFocusRoot('eng')).toBe(true);
    expect(comp.RenderedNodes.map((n) => n.ID).sort()).toEqual(['eng', 'web']);
    comp.ResetFocus();
    expect(comp.RenderedNodes.length).toBe(4);
    comp.ToggleAccessibleTable();
    expect(comp.ShowAccessibleTable).toBe(true);
  });
});
