import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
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

describe('TreeViewComponent (L1A standalone)', () => {
  it('renders WAI-ARIA tree, treeitem, and group semantics', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'first-level', AriaLabel: 'Categories' },
    });
    expect(query(fixture, '[role="tree"]')?.getAttribute('aria-label')).toBe('Categories');
    expect(queryAll(fixture, '[role="treeitem"]').length).toBe(4);
    expect(query(fixture, '[role="group"]')).not.toBeNull();
  });

  it('supports keyboard navigation, expand/collapse, and cancelable events', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none' },
    });
    const comp = fixture.componentInstance;
    expect(comp.FocusedNode?.ID).toBe('root-1');

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.Nodes[0].Expanded).toBe(true);

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.FocusedNode?.ID).toBe('leaf-a');

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(comp.GetSelectedIDs()).toEqual(['leaf-a']);

    comp.BeforeNodeSelect.subscribe((e: BeforeTreeNodeSelectEventArgs<Record<string, unknown>, TreeViewComponent>) => {
      e.Cancel = true;
    });
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(comp.GetSelectedIDs()).toEqual(['leaf-a']);

    comp.BeforeNodeCollapse.subscribe(() => undefined);
    comp.BeforeNodeExpand.subscribe((e: BeforeTreeNodeExpandEventArgs<Record<string, unknown>, TreeViewComponent>) => {
      e.Cancel = true;
    });
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(comp.Nodes[0].Expanded).toBe(false);
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.Nodes[0].Expanded).toBe(false);
  });

  it('filters nodes and expands ancestors of matches', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none' },
    });
    const comp = fixture.componentInstance;
    const matched = comp.Filter('beta');
    expect(matched.map((n) => n.ID)).toEqual(['leaf-b']);
    expect(comp.Nodes[0].Expanded).toBe(true);
    expect(comp.Nodes[1].Visible).toBe(false);
    comp.ResetFilter();
    expect(comp.Nodes[1].Visible).toBe(true);
  });

  it('ignores keydown events originating inside .mj-tv-toolbar (F-9)', () => {
    const fixture = renderComponentFixture(TreeViewComponent, {
      imports: [TreeViewComponent],
      inputs: { Nodes: makeNodes(), DefaultExpansion: 'none', ShowExpandCollapseAll: true },
    });
    const comp = fixture.componentInstance;
    const toolBtn = query(fixture, '.mj-tv-toolbar button.mj-tv-tool-btn');
    expect(toolBtn).not.toBeNull();

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    toolBtn!.dispatchEvent(enterEvent);

    expect(enterEvent.defaultPrevented).toBe(false);
    expect(comp.GetSelectedIDs()).toEqual([]);
  });
});
