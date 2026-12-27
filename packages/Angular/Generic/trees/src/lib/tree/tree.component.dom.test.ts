import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AgentComponentDirectory } from '@memberjunction/ui-primitives-core/angular';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComponentRef } from '@angular/core';
import { renderComponentFixture, query, queryAll, text, attr, hasClass, click, capture } from '@memberjunction/ng-test-utils';
import { MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { TreeViewComponent } from '@memberjunction/ng-tree-view';
import { TreeComponent } from './tree.component';
import { CreateDefaultTreeNode, TreeNode } from '../models/tree-types';
import { AfterNodeClickEventArgs } from '../events/tree-events';

/**
 * DOM tests for the generic mj-tree component.
 *
 * The tree's data-loading path (loadData -> RunView) is gated on AutoLoad &&
 * BranchConfig; we never set BranchConfig, so no provider/RunView is touched.
 * We drive the rendered output by setting the public `Nodes` array (and other
 * presentational state) in `setup`, BEFORE the first change-detection pass,
 * which keeps the tests NG0100-safe (see ANGULAR_TESTING_GUIDE §5).
 */
function renderTree(options: { inputs?: Record<string, unknown>; setup?: (i: TreeComponent, r: ComponentRef<TreeComponent>) => void } = {}) {
  return renderComponentFixture(TreeComponent, {
    imports: [CommonModule, FormsModule, MJEmptyStateComponent, TreeViewComponent],
    declarations: [TreeComponent],
    inputs: { AutoLoad: false, ...(options.inputs ?? {}) },
    setup: options.setup,
  });
}

function branch(partial: Partial<TreeNode>): TreeNode {
  return CreateDefaultTreeNode({ Type: 'branch', ...partial });
}
function leaf(partial: Partial<TreeNode>): TreeNode {
  return CreateDefaultTreeNode({ Type: 'leaf', ...partial });
}

describe('TreeComponent (DOM)', () => {
  it('exposes rendered labels only, rejects hidden descendants, and honors selection cancellation', async () => {
    const child = leaf({ Label: 'Orders', ID: 'internal-id', Data: { private: 'never-send' } });
    const parent = branch({ Label: 'Reports', Children: [child] });
    const fixture = renderTree({ setup: tree => { tree.Nodes = [parent]; } });
    const directory = TestBed.inject(AgentComponentDirectory);
    const targets = (await directory.Dispatch({ operation: 'describe' })).Data?.Components;
    if (!Array.isArray(targets)) throw new Error('Tree unavailable');
    const component = String(targets[0].ID);
    const inspect = async () => {
      const data = (await directory.Dispatch({ operation: 'inspect', component })).Data;
      expect(JSON.stringify(data)).not.toMatch(/never-send|internal-id/);
      return data?.State;
    };
    const act = (action: string, ref: string) => directory.Dispatch({ operation: 'execute', component, action, parameters: { ref } });
    expect(await inspect()).toMatchObject({ count: 1, items: [{ label: 'Reports', ref: 'n1' }] });
    expect((await act('expand', 'n1')).Success).toBe(true);
    expect(await inspect()).toMatchObject({ count: 2 });
    const subscription = fixture.componentInstance.BeforeNodeSelect.subscribe(event => { event.Cancel = true; });
    expect((await act('select', 'n2')).Success).toBe(false);
    subscription.unsubscribe();
    expect((await act('select', 'n2')).Success).toBe(true);
    expect(child.Selected).toBe(true);
    await act('collapse', 'n1');
    expect((await act('select', 'n2')).Success).toBe(false);
  });
  describe('loading state', () => {
    it('shows the loading block when IsLoading and ShowLoading', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.IsLoading = true;
        },
      });
      expect(query(fixture, '.tree-loading')).not.toBeNull();
      expect(text(fixture, '.tree-loading__text')).toBe('Loading...');
    });

    it('hides the loading block when ShowLoading is false', () => {
      const fixture = renderTree({
        inputs: { ShowLoading: false },
        setup: (i) => {
          i.IsLoading = true;
        },
      });
      expect(query(fixture, '.tree-loading')).toBeNull();
    });
  });

  describe('error state', () => {
    it('renders the error message and a retry button when ErrorMessage is set and not loading', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.ErrorMessage = 'Boom';
        },
      });
      expect(text(fixture, '.tree-error__message')).toBe('Boom');
      expect(query(fixture, '.tree-error__retry')).not.toBeNull();
    });

    it('suppresses the error block while loading', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.ErrorMessage = 'Boom';
          i.IsLoading = true;
        },
      });
      expect(query(fixture, '.tree-error')).toBeNull();
    });
  });

  describe('empty state', () => {
    it('shows the empty message+icon when loaded with no nodes', () => {
      const fixture = renderTree({
        inputs: { EmptyMessage: 'Nothing here', EmptyIcon: 'fa-solid fa-ghost' },
        setup: (i) => {
          i.IsLoaded = true;
        },
      });
      expect(text(fixture, 'mj-empty-state.tree-empty .mj-empty-state__title')).toBe('Nothing here');
      expect(attr(fixture, 'mj-empty-state.tree-empty .mj-empty-state__icon', 'class')).toContain('fa-ghost');
    });

    it('does not show the empty state before load completes', () => {
      const fixture = renderTree();
      expect(query(fixture, '.tree-empty')).toBeNull();
    });
  });

  describe('toolbar (expand/collapse all)', () => {
    it('renders the toolbar only when ShowExpandCollapseAll and there are nodes', () => {
      const fixture = renderTree({
        inputs: { ShowExpandCollapseAll: true },
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'A' })];
        },
      });
      expect(queryAll(fixture, '.tree-toolbar__btn').length).toBe(2);
    });

    it('omits the toolbar when ShowExpandCollapseAll is false', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'A' })];
        },
      });
      expect(query(fixture, '.tree-toolbar')).toBeNull();
    });

    it('ExpandAll button click expands a collapsed branch with children', () => {
      const child = leaf({ ID: 'c', Label: 'Child', Level: 1, ParentID: 'a' });
      const fixture = renderTree({
        inputs: { ShowExpandCollapseAll: true },
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'A', Children: [child], Expanded: false })];
        },
      });
      // collapsed: child treeitem is not rendered until ExpandAll runs through <mj-tree-view>
      expect(query(fixture, 'mj-tree-view')).not.toBeNull();
      expect(query(fixture, '[data-node-id="c"]')).toBeNull();
      click(fixture, '.tree-toolbar__btn:first-child');
      fixture.detectChanges();
      expect(query(fixture, '[data-node-id="c"]')).not.toBeNull();
    });
  });

  describe('DefaultExpansion', () => {
    /** Nested fixture: root branch A → child branch B → leaf L, all collapsed. */
    function nestedNodes(): TreeNode[] {
      const grandchild = leaf({ ID: 'l', Label: 'Leaf', Level: 2, ParentID: 'b' });
      const child = branch({ ID: 'b', Label: 'B', Level: 1, ParentID: 'a', Children: [grandchild], Expanded: false });
      return [branch({ ID: 'a', Label: 'A', Children: [child], Expanded: false })];
    }

    it("'all' expands every branch, nested included", () => {
      const fixture = renderTree({
        inputs: { DefaultExpansion: 'all' },
        setup: (i) => {
          i.Nodes = nestedNodes();
          i['applyInitialExpansion']();
        },
      });
      expect(queryAll(fixture, '[role="treeitem"]').length).toBe(3);
    });

    it("'none' leaves everything collapsed", () => {
      const fixture = renderTree({
        inputs: { DefaultExpansion: 'none' },
        setup: (i) => {
          i.Nodes = nestedNodes();
          i['applyInitialExpansion']();
        },
      });
      expect(queryAll(fixture, '[role="treeitem"]').length).toBe(1);
    });

    it("default ('first-level') expands only root branches", () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = nestedNodes();
          i['applyInitialExpansion']();
        },
      });
      expect(queryAll(fixture, '[role="treeitem"]').length).toBe(2);
    });
  });

  describe('node rendering', () => {
    it('renders one treeitem per visible root node with data attributes', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'Alpha' }), leaf({ ID: 'b', Label: 'Beta' })];
        },
      });
      const items = queryAll(fixture, '[role="treeitem"]');
      expect(items.length).toBe(2);
      expect(attr(fixture, '[data-node-id="a"]', 'data-node-type')).toBe('branch');
      expect(attr(fixture, '[data-node-id="b"]', 'data-node-type')).toBe('leaf');
    });

    it('does not render a node whose Visible flag is false', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'Alpha' }), branch({ ID: 'hidden', Label: 'Hidden', Visible: false })];
        },
      });
      expect(query(fixture, '[data-node-id="a"]')).not.toBeNull();
      expect(query(fixture, '[data-node-id="hidden"]')).toBeNull();
    });

    it('sets aria-expanded on a branch and aria-selected from node state', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'A', Expanded: true, Selected: true })];
        },
      });
      expect(attr(fixture, '[data-node-id="a"]', 'aria-expanded')).toBe('true');
      expect(attr(fixture, '[data-node-id="a"]', 'aria-selected')).toBe('true');
    });

    it('applies the selected class and renders the selection indicator for a selected node', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B', Selected: true })];
        },
      });
      expect(hasClass(fixture, '[data-node-id="b"]', 'tree-node--selected')).toBe(true);
      expect(query(fixture, '[data-node-id="b"] .tree-node-selected-indicator')).not.toBeNull();
    });

    it('renders the icon span when ShowIcons is true (default)', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B' })];
        },
      });
      expect(query(fixture, '.tree-node-icon')).not.toBeNull();
    });

    it('omits the icon span when ShowIcons is false', () => {
      const fixture = renderTree({
        inputs: { ShowIcons: false },
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B' })];
        },
      });
      expect(query(fixture, '.tree-node-icon')).toBeNull();
    });

    it('renders a badge only when ShowBadges and node.Badge are present', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'withBadge', Label: 'W', Badge: '5' }), leaf({ ID: 'noBadge', Label: 'N' })];
        },
      });
      expect(text(fixture, '[data-node-id="withBadge"] .tree-node-badge')).toBe('5');
      expect(query(fixture, '[data-node-id="noBadge"] .tree-node-badge')).toBeNull();
    });

    it('renders the chevron-right toggle for a collapsed branch with children', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [branch({ ID: 'a', Label: 'A', Children: [leaf({ ID: 'c', Label: 'C', ParentID: 'a' })], Expanded: false })];
        },
      });
      const icon = query(fixture, '[data-mj-expand-btn="a"] .fa-chevron-right');
      expect(icon).not.toBeNull();
      expect(icon!.className).toContain('fa-chevron-right');
    });
  });

  describe('node interaction', () => {
    it('emits AfterNodeClick when a node row is clicked', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B' })];
        },
      });
      const emitted = capture<AfterNodeClickEventArgs>(fixture.componentInstance.AfterNodeClick);
      click(fixture, '[data-node-id="b"]');
      expect(emitted.length).toBe(1);
      expect(emitted[0].Node.ID).toBe('b');
    });

    it('emits SelectionChange and marks the node selected when a selectable leaf is clicked', () => {
      const fixture = renderTree({
        inputs: { SelectionMode: 'single', SelectableTypes: 'both' },
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B' })];
        },
      });
      const emitted = capture<TreeNode[]>(fixture.componentInstance.SelectionChange);
      click(fixture, '[data-node-id="b"]');
      fixture.detectChanges();
      expect(emitted.length).toBeGreaterThan(0);
      expect(hasClass(fixture, '[data-node-id="b"]', 'tree-node--selected')).toBe(true);
    });

    it('does not select when SelectionMode is none', () => {
      const fixture = renderTree({
        inputs: { SelectionMode: 'none' },
        setup: (i) => {
          i.Nodes = [leaf({ ID: 'b', Label: 'B' })];
        },
      });
      const emitted = capture<TreeNode[]>(fixture.componentInstance.SelectionChange);
      click(fixture, '[data-node-id="b"]');
      fixture.detectChanges();
      expect(emitted.length).toBe(0);
      expect(hasClass(fixture, '[data-node-id="b"]', 'tree-node--selected')).toBe(false);
    });
  });

  describe('container classes', () => {
    it('adds the loading modifier class while loading', () => {
      const fixture = renderTree({
        setup: (i) => {
          i.IsLoading = true;
        },
      });
      expect(hasClass(fixture, '.tree-container', 'tree-container--loading')).toBe(true);
    });
  });

  describe('ExpandToNode / ExpandToNodes', () => {
    /** Point the component's node lookup at the given nodes, as a load would. */
    const withNodeMap = (i: TreeComponent, nodes: TreeNode[]): void => {
      (i as unknown as { nodeMap: Map<string, TreeNode> }).nodeMap = new Map(nodes.map(n => [n.ID, n]));
    };
    const cdrOf = (i: TreeComponent) => (i as unknown as { cdr: { detectChanges(): void } }).cdr;

    it('returns on a parent cycle instead of looping, expanding each ancestor once', () => {
      const fixture = renderTree();
      const i = fixture.componentInstance;
      const a = branch({ ID: 'a', ParentID: 'b' });
      const b = branch({ ID: 'b', ParentID: 'a' });
      const c = leaf({ ID: 'c', ParentID: 'a' });
      withNodeMap(i, [a, b, c]);

      expect(i.ExpandToNode('c')).toBe(c);
      expect(a.Expanded).toBe(true);
      expect(b.Expanded).toBe(true);
    });

    it('expands many matches with one change-detection pass', () => {
      const fixture = renderTree();
      const i = fixture.componentInstance;
      const root = branch({ ID: 'root' });
      const mid = branch({ ID: 'mid', ParentID: 'root' });
      const leaves = [1, 2, 3].map(n => leaf({ ID: `l${n}`, ParentID: 'mid' }));
      withNodeMap(i, [root, mid, ...leaves]);
      const detect = vi.spyOn(cdrOf(i), 'detectChanges');

      const found = i.ExpandToNodes(['l1', 'l2', 'missing', 'l3']);

      expect(found.map(n => n.ID)).toEqual(['l1', 'l2', 'l3']);
      expect(root.Expanded && mid.Expanded).toBe(true);
      expect(detect).toHaveBeenCalledTimes(1);
    });

    it('leaves change detection to the caller when asked, while still syncing tree view expanded IDs', () => {
      const fixture = renderTree();
      const i = fixture.componentInstance;
      const root = branch({ ID: 'root' });
      const x = leaf({ ID: 'x', ParentID: 'root' });
      root.Children = [x];
      i.Nodes = [root];
      withNodeMap(i, [root, x]);
      const detect = vi.spyOn(cdrOf(i), 'detectChanges');

      i.ExpandToNodes(['x'], false);
      expect(i.EffectiveExpandedViewIDs).toContain('root');

      root.Expanded = false;
      (i as unknown as { syncTreeViewInputs(): void }).syncTreeViewInputs();
      expect(i.EffectiveExpandedViewIDs).not.toContain('root');

      i.ExpandToNode('x', false);
      expect(i.EffectiveExpandedViewIDs).toContain('root');
      expect(detect).not.toHaveBeenCalled();
    });
  });
});
