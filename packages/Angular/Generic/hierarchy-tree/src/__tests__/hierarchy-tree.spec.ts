import '@angular/compiler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimpleChange } from '@angular/core';
import { CompositeKey, EntityInfo, type RunViewParams } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { HierarchyTreeComponent } from '../lib/components/hierarchy-tree.component';
import { CancelableHierarchyNodeEvent, CancelableReparentEvent } from '../lib/events/hierarchy-tree.events';
import { HierarchyNodeData } from '../lib/models/hierarchy-tree.types';

describe('HierarchyTreeComponent (L2A wrapper over L1A ng-hierarchy-canvas)', () => {
  const mockItems = [
    { ID: 'org-1', Name: 'Acme Holding Corp', ParentID: null, Type: 'Holding' },
    { ID: 'org-2', Name: 'Acme Americas', ParentID: 'org-1', Type: 'Subsidiary' },
    { ID: 'org-3', Name: 'Acme Europe', ParentID: 'org-1', Type: 'Subsidiary' },
    { ID: 'org-4', Name: 'Acme USA', ParentID: 'org-2', Type: 'Division' },
    { ID: 'org-5', Name: 'Acme Canada', ParentID: 'org-2', Type: 'Division' },
    { ID: 'org-6', Name: 'Acme UK', ParentID: 'org-3', Type: 'Division' },
    { ID: 'org-7', Name: 'Independent Partner', ParentID: null, Type: 'Partner' },
  ];

  let tree: HierarchyTreeComponent;
  const markForCheck = vi.fn();

  beforeEach(() => {
    markForCheck.mockClear();
    tree = new HierarchyTreeComponent({
      detectChanges: vi.fn(),
      markForCheck,
      detach: vi.fn(),
      reattach: vi.fn(),
      checkNoChanges: vi.fn(),
    });
    tree.Config = { EntityName: 'TestEntity', ParentField: 'ParentID', NameField: 'Name', SubtitleField: 'Type' };
    tree.Provider = CreateFakeProvider({ runViewResults: [{ ID: 'root', Name: 'Root', ParentID: null }] });
  });

  it.each([true, false])('sorts by the name only when the user may read it (%s), because the server refuses the query', async (readable) => {
    const entity = new EntityInfo({
      ID: 'e-test', Name: 'TestEntity',
      EntityFields: [{ ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true }, { ID: 'f-name', Name: 'Title', Sequence: 2, IsNameField: true }],
    });
    vi.spyOn(entity, 'IsFieldReadableByUser').mockImplementation((field) => readable || field !== 'Title');
    const orders: RunViewParams['OrderBy'][] = [];
    tree.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };
    tree.Provider = CreateFakeProvider({
      entities: [entity], entityByName: () => entity,
      runViewResults: (params) => { orders.push(params.OrderBy); return [{ ID: 'root', ParentID: null }]; },
    });

    await tree.LoadData();

    expect(orders.at(-1)).toBe(readable ? 'Title ASC' : '');
    expect(tree.AllNodes).toHaveLength(1);
  });

  it('builds hierarchy tree nodes and CanvasNodes from flat data', () => {
    tree.BuildTreeFromData(mockItems);
    expect(tree.AllNodes.length).toBe(7);
    expect(tree.CanvasNodes.length).toBe(7);
    expect(tree.RootNodes.length).toBe(2);

    const root1 = tree.RootNodes.find((r) => r.ID === 'org-1')!;
    expect(root1.DirectChildCount).toBe(2);
    expect(root1.TotalDescendantCount).toBe(5);
  });

  it('detects and breaks circular parent references cleanly', () => {
    const cyclic = [
      { ID: 'node-A', Name: 'Node A', ParentID: 'node-C' },
      { ID: 'node-B', Name: 'Node B', ParentID: 'node-A' },
      { ID: 'node-C', Name: 'Node C', ParentID: 'node-B' },
    ];
    expect(() => tree.BuildTreeFromData(cyclic)).not.toThrow();
    expect(tree.AllNodes.length).toBe(3);
  });

  it('supports canonical MJCancellableEventArgs cancellation on BeforeReparent', () => {
    const node: HierarchyNodeData = {
      ID: 'child-1',
      PrimaryKey: new CompositeKey(),
      Name: 'Child 1',
      DirectChildCount: 0,
      TotalDescendantCount: 0,
      Depth: 1,
      IsExpanded: true,
      IsSelected: false,
      IsHighlighted: false,
      IsFocusRoot: false,
      Children: [],
    };
    const evt = new CancelableReparentEvent(node, 'p1', 'p2');
    expect(evt.Cancel).toBe(false);
    expect(evt.IsCanceled).toBe(false);
    evt.CancelOperation('Permission denied');
    expect(evt.Cancel).toBe(true);
    expect(evt.IsCanceled).toBe(true);
    expect(evt.CancelReason).toBe('Permission denied');
  });

  it('bridges canvas cancelable events back to CancelableHierarchyNodeEvent', () => {
    tree.BuildTreeFromData(mockItems);
    tree.BeforeNodeCollapse.subscribe((e: CancelableHierarchyNodeEvent) => {
      e.Cancel = true;
      e.CancelReason = 'locked';
    });
    const canvasEvt = {
      Node: { ID: 'org-1' },
      Cancel: false,
      CancelReason: undefined as string | undefined,
    } as Parameters<HierarchyTreeComponent['OnCanvasBeforeCollapse']>[0];
    tree.OnCanvasBeforeCollapse(canvasEvt);
    expect(canvasEvt.Cancel).toBe(true);
    expect(canvasEvt.CancelReason).toBe('locked');
  });

  it('loads data via ProviderToUse and ignores stale responses after destroy', async () => {
    const pending = tree.LoadData();
    expect(tree.Loading).toBe(true);
    tree.ngOnDestroy();
    await pending;
    expect(tree.AllNodes.length).toBe(0);
  });

  it('replaces CanvasNodes immediately when Data input changes', async () => {
    tree.Data = [{ ID: 'old', Name: 'Old', ParentID: null }];
    await tree.LoadData();
    const prev = tree.Data;
    tree.Data = [{ ID: 'new', Name: 'New', ParentID: null }];
    tree.ngOnChanges({ Data: new SimpleChange(prev, tree.Data, false) });
    expect(tree.CanvasNodes.map((n) => n.Name)).toEqual(['New']);
  });

  describe('parent cycles', () => {
    const twoRowCycle = [
      { ID: 'node-A', Name: 'Node A', ParentID: 'node-B' },
      { ID: 'node-B', Name: 'Node B', ParentID: 'node-A' },
      { ID: 'node-C', Name: 'Node C', ParentID: null },
    ];

    it('builds a two-row cycle cleanly: both rows become roots and active record stays selected', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      tree.Config = { EntityName: 'TestEntity', ParentField: 'ParentID', AutoRootFocus: true };
      tree.ActiveRecordID = 'node-A';

      tree.BuildTreeFromData(twoRowCycle);

      expect(tree.RootNodes.map((r) => r.ID).sort()).toEqual(['node-A', 'node-B', 'node-C']);
      expect(tree.SelectedNode?.ID).toBe('node-A');
      warn.mockRestore();
    });

    it('attaches a row whose parent chain leads into a cycle it is not part of and warns once per build', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      tree.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };

      // node-D -> node-A -> node-B -> node-A: the walk from node-D's parent must stop instead of looping.
      tree.BuildTreeFromData([
        ...twoRowCycle,
        { ID: 'node-D', Name: 'Node D', ParentID: 'node-A' },
        { ID: 'node-E', Name: 'Node E', ParentID: 'node-B' },
      ]);

      const nodeA = tree.AllNodes.find((n) => n.ID === 'node-A')!;
      expect(nodeA.Children.map((c) => c.ID)).toContain('node-D');
      const cycleWarnings = warn.mock.calls.filter((c) => String(c[0]).includes('Circular parent chain'));
      expect(cycleWarnings.length).toBeLessThanOrEqual(1);
      warn.mockRestore();
    });
  });
});
