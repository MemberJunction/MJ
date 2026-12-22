import { describe, expect, it } from 'vitest';
import { GraphLayoutEngine, HierarchyLayoutEngine } from '../index.js';

describe('GraphLayoutEngine', () => {
  const nodes = [
    { ID: 'A', Label: 'Alpha', Category: 'org' },
    { ID: 'B', Label: 'Beta', Category: 'org' },
    { ID: 'C', Label: 'Gamma', Category: 'person' },
    { ID: 'D', Label: 'Delta', Category: 'person' },
    { ID: 'ISOLATED', Label: 'Island', Category: 'note' },
  ];
  const edges = [
    { ID: 'e1', SourceID: 'A', TargetID: 'B' },
    { ID: 'e2', SourceID: 'B', TargetID: 'C' },
    { ID: 'e3', SourceID: 'C', TargetID: 'A' }, // cycle!
    { ID: 'e4', SourceID: 'C', TargetID: 'D' },
  ];

  it('produces deterministic layouts across all 4 modes', () => {
    for (const Mode of ['force', 'circular', 'hierarchy', 'grid'] as const) {
      const first = GraphLayoutEngine.ComputeLayout(nodes, edges, { Mode });
      const second = GraphLayoutEngine.ComputeLayout(nodes, edges, { Mode });
      expect(first.Nodes).toEqual(second.Nodes);
      expect(first.HasCycles).toBe(true);
      expect(first.ConnectedComponents).toEqual([['A', 'B', 'C', 'D'], ['ISOLATED']]);
    }
  });

  it('filters N-hop neighborhood safely on cyclic graphs', () => {
    const hop1 = GraphLayoutEngine.FilterNeighborhood(nodes, edges, 'A', 1);
    expect(hop1.Nodes.map((n) => n.ID)).toEqual(['A', 'B', 'C']);
    expect(hop1.Nodes.find((n) => n.ID === 'A')?.HopDistance).toBe(0);
    expect(hop1.Nodes.find((n) => n.ID === 'C')?.HopDistance).toBe(1);
    expect(hop1.Edges.some((e) => e.TargetID === 'D')).toBe(false);
  });
});

describe('HierarchyLayoutEngine', () => {
  const tree = [
    { ID: 'root', Name: 'Company', ParentID: null },
    { ID: 'eng', Name: 'Engineering', ParentID: 'root' },
    { ID: 'sales', Name: 'Sales', ParentID: 'root' },
    { ID: 'fe', Name: 'Frontend', ParentID: 'eng' },
    { ID: 'be', Name: 'Backend', ParentID: 'eng' },
  ];

  it('computes top-down, left-to-right, and radial layouts deterministically', () => {
    for (const Orientation of ['top-to-bottom', 'left-to-right', 'radial'] as const) {
      const layout = HierarchyLayoutEngine.BuildLayout(tree, { Orientation });
      expect(layout.Nodes).toHaveLength(5);
      expect(layout.Links).toHaveLength(4);
      expect(layout.BrokenCycleEdges).toEqual([]);
      expect(layout.Nodes.find((n) => n.ID === 'root')?.TotalDescendantCount).toBe(4);
    }
  });

  it('expands collapsed ancestors automatically for path search and supports subtree focus', () => {
    const res = HierarchyLayoutEngine.BuildLayout(tree, {
      CollapsedNodeIds: ['root', 'eng'],
      SearchQuery: 'Frontend',
    });
    expect(res.MatchedNodeIds).toEqual(['fe']);
    expect(res.ExpandedForSearchIds).toContain('root');
    expect(res.ExpandedForSearchIds).toContain('eng');
    expect(res.Nodes.some((n) => n.ID === 'fe')).toBe(true);

    const focused = HierarchyLayoutEngine.BuildLayout(tree, { FocusNodeId: 'eng' });
    expect(focused.Nodes.map((n) => n.ID).sort()).toEqual(['be', 'eng', 'fe']);
    expect(HierarchyLayoutEngine.GetAncestorPath(tree, 'fe')).toEqual(['root', 'eng']);
  });

  it('breaks parent cycles cleanly without infinite recursion', () => {
    const cyclic = [
      { ID: '1', Name: 'One', ParentID: '2' },
      { ID: '2', Name: 'Two', ParentID: '1' },
      { ID: '3', Name: 'Self', ParentID: '3' },
    ];
    const res = HierarchyLayoutEngine.BuildLayout(cyclic);
    expect(res.Nodes).toHaveLength(3);
    expect(res.BrokenCycleEdges.length).toBeGreaterThanOrEqual(2);
  });
});
