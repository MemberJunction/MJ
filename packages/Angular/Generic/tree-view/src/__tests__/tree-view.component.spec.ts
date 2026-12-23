import { describe, it, expect } from 'vitest';
import { Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { MJTreeController } from '@memberjunction/display-core/dom';
import { TreeViewComponent } from '../lib/tree-view.component';
import { BeforeTreeNodeExpandEventArgs, BeforeTreeNodeSelectEventArgs } from '../lib/tree-view.events';
import { CreateTreeViewNode, type TreeViewNode } from '../lib/tree-view.types';

function makeNodes(): TreeViewNode[] {
  const leafA = CreateTreeViewNode({ ID: 'leaf-a', Label: 'Alpha', Type: 'leaf', ParentID: 'root-1', Level: 1 });
  const leafB = CreateTreeViewNode({ ID: 'leaf-b', Label: 'Beta', Type: 'leaf', ParentID: 'root-1', Level: 1 });
  const root1 = CreateTreeViewNode({ ID: 'root-1', Label: 'Group One', Type: 'branch', Children: [leafA, leafB], Level: 0 });
  const root2 = CreateTreeViewNode({ ID: 'root-2', Label: 'Group Two', Type: 'branch', Children: [], Level: 0 });
  return [root1, root2];
}

@Component({
  standalone: true,
  imports: [TreeViewComponent],
  template: `
    <ng-template #nodeTpl let-node>
      <span class="custom-tree-node" [attr.data-custom-node]="node.ID">{{ node.Label }}!</span>
    </ng-template>
    <mj-tree-view
      [Nodes]="Nodes"
      DefaultExpansion="all"
      [NodeTemplate]="nodeTpl" />
  `,
})
class TreeSlotHostComponent {
  public Nodes = makeNodes();
  @ViewChild(TreeViewComponent, { static: true }) Tree!: TreeViewComponent;
}

describe('TreeViewComponent (L1A Thin Containment over MJTreeController)', () => {
  it('mounts MJTreeController with WAI-ARIA tree and treeitem semantics and destroys cleanly', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'first-level', AriaLabel: 'Categories' },
    });
    const comp = fixture.componentInstance;
    expect(comp.Controller).toBeInstanceOf(MJTreeController);
    expect(query(fixture, '[role="tree"]')?.getAttribute('aria-label')).toBe('Categories');
    expect(queryAll(fixture, '[role="treeitem"]').length).toBe(4);

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });

  it('supports keyboard navigation, expand/collapse, and synchronous Before* cancellation', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none' },
    });
    const comp = fixture.componentInstance;

    const rootItem = query(fixture, '[data-tree-node-id="root-1"]') as HTMLElement;
    expect(rootItem).not.toBeNull();
    rootItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(comp.Nodes[0]!.Expanded).toBe(true);

    const leafAItem = query(fixture, '[data-tree-node-id="leaf-a"]') as HTMLElement;
    expect(leafAItem).not.toBeNull();
    leafAItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(comp.GetSelectedIDs()).toEqual(['leaf-a']);

    const cancelSelect = comp.BeforeNodeSelect.subscribe(
      (e: BeforeTreeNodeSelectEventArgs<Record<string, unknown>, TreeViewComponent>) => {
        e.Cancel = true;
      },
    );
    const leafBItem = query(fixture, '[data-tree-node-id="leaf-b"]') as HTMLElement;
    leafBItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(comp.GetSelectedIDs()).toEqual(['leaf-a']);
    cancelSelect.unsubscribe();

    const cancelExpand = comp.BeforeNodeExpand.subscribe(
      (e: BeforeTreeNodeExpandEventArgs<Record<string, unknown>, TreeViewComponent>) => {
        e.Cancel = true;
      },
    );
    const expandedRoot = query(fixture, '[data-tree-node-id="root-1"]') as HTMLElement;
    expandedRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(comp.Nodes[0]!.Expanded).toBe(false);

    const collapsedRoot = query(fixture, '[data-tree-node-id="root-1"]') as HTMLElement;
    collapsedRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(comp.Nodes[0]!.Expanded).toBe(false);
    cancelExpand.unsubscribe();
  });

  it('filters nodes, expands ancestors of matches, and resets cleanly', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none' },
    });
    const comp = fixture.componentInstance;
    const matched = comp.Filter('beta');
    expect(matched.map((n) => n.ID)).toEqual(['leaf-b']);
    expect(comp.Nodes[0]!.Expanded).toBe(true);
    expect(comp.Nodes[1]!.Visible).toBe(false);
    comp.ResetFilter();
    expect(comp.Nodes[1]!.Visible).toBe(true);
  });

  it('renders custom NodeTemplate slot via EmbeddedViewRef', () => {
    const slotFixture = TestBed.createComponent(TreeSlotHostComponent);
    slotFixture.detectChanges();
    const customNodes = slotFixture.nativeElement.querySelectorAll('.custom-tree-node');
    expect(customNodes.length).toBe(4);
    expect(customNodes[0].textContent).toBe('Group One!');
    slotFixture.destroy();
  });

  it('ignores keydown events originating inside .mj-tree-toolbar buttons', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none', ShowExpandCollapseAll: true },
    });
    const comp = fixture.componentInstance;
    const toolBtn = query(fixture, '.mj-tree-toolbar button[data-mj-tree-expand-all="true"]') as HTMLButtonElement;
    expect(toolBtn).not.toBeNull();
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    toolBtn.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(false);
    expect(comp.GetSelectedIDs()).toEqual([]);
  });
});
