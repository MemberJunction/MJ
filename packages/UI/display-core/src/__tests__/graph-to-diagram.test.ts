import * as d3 from 'd3';
import { describe, expect, it } from 'vitest';
import {
  BuildDiagramScene,
  RenderDiagramSceneToSvg,
  ResolveDiagramExportTheme,
  ValidateDiagramDocument,
  type DiagramGroup,
  type DiagramNode,
} from '@memberjunction/diagram-core';
import {
  ConvertGraphSubsetToDiagram,
  ExtractAuthorizedGraphSubset,
  GraphLayoutEngine,
  type AuthorizedGraphEdgeDto,
  type AuthorizedGraphNodeDto,
} from '../engines/graph-layout.engine.js';

type NodeWithHiddenProvenance = AuthorizedGraphNodeDto & {
  TData?: Record<string, unknown>;
  SourceChunks?: string[];
  RecordUrl?: string;
  Provenance?: string;
};

type EdgeWithHiddenProvenance = AuthorizedGraphEdgeDto & {
  TData?: Record<string, unknown>;
  SourceChunks?: string[];
};

describe('PR3-S05: Authorized graph subset extraction & MJ Diagram conversion', () => {
  const sampleNodes: NodeWithHiddenProvenance[] = [
    {
      ID: 'icf-claire-intake',
      Label: 'Claire Dubois Intake',
      Category: 'Governance',
      X: 100,
      Y: 120,
      TData: { SecretBudget: '$480,000', InternalMemo: 'SENTINEL-PROVENANCE-1' },
      SourceChunks: ['chunk-secret-alpha'],
      RecordUrl: 'https://internal.example/secret/1',
      Provenance: 'HIDDEN-TABLE-ROW-99',
    },
    {
      ID: 'icf-judging',
      Label: 'World Cheese Cup Judging',
      Category: 'Competitions',
      X: 420,
      Y: 120,
      ParentID: 'hidden-secret-root',
      TData: { PrivateScore: 98.5 },
    },
    {
      ID: 'icf-standards',
      Label: 'Raw-Milk Aging Standards',
      Category: 'Governance',
      X: 420,
      Y: 320,
    },
    {
      ID: 'icf-sponsorship',
      Label: 'ICF-SPN-2026-001 Renewal',
      Category: 'Partnerships',
      X: 740,
      Y: 220,
    },
  ];

  const sampleEdges: EdgeWithHiddenProvenance[] = [
    {
      ID: 'e-1',
      SourceID: 'icf-claire-intake',
      TargetID: 'icf-judging',
      Label: 'routes to',
      Directed: true,
      TData: { HiddenWeightFormula: 'SENTINEL-EDGE-DATA' },
    },
    {
      ID: 'e-2',
      SourceID: 'icf-claire-intake',
      TargetID: 'icf-standards',
      Label: 'checks policy',
      Directed: true,
      LineStyle: 'dashed',
    },
    {
      ID: 'e-3',
      SourceID: 'icf-judging',
      TargetID: 'icf-sponsorship',
      Label: 'informs',
      Directed: false,
    },
    {
      ID: 'e-hidden-endpoint',
      SourceID: 'icf-judging',
      TargetID: 'filtered-out-secret-node',
      Label: 'SECRET-LINK',
    },
  ];

  it('extracts multi-selection induced edges, selected edge, 1-hop neighborhood, and full visible graph while omitting filtered edges', () => {
    // 1. Multi-selection: only visible induced edges between selected nodes
    const multi = ExtractAuthorizedGraphSubset(sampleNodes, sampleEdges, {
      SelectedNodeIDs: ['icf-claire-intake', 'icf-judging'],
    });
    expect(multi.Scope).toBe('multi-selection');
    expect(multi.Nodes.map((n) => n.ID)).toEqual(['icf-claire-intake', 'icf-judging']);
    expect(multi.Edges.map((e) => e.ID)).toEqual(['e-1']);
    expect(multi.OmittedEdgeCount).toBe(1);

    // 2. Selected edge: returns endpoints + that edge only
    const edgeScope = ExtractAuthorizedGraphSubset(sampleNodes, sampleEdges, {
      SelectedEdgeID: 'e-2',
    });
    expect(edgeScope.Scope).toBe('selected-edge');
    expect(edgeScope.Nodes.map((n) => n.ID)).toEqual(['icf-claire-intake', 'icf-standards']);
    expect(edgeScope.Edges.map((e) => e.ID)).toEqual(['e-2']);

    // 3. Single node: returns visible 1-hop neighborhood
    const oneHop = ExtractAuthorizedGraphSubset(sampleNodes, sampleEdges, {
      SelectedNodeIDs: ['icf-claire-intake'],
    });
    expect(oneHop.Scope).toBe('single-node-neighborhood');
    expect(oneHop.Nodes.map((n) => n.ID)).toEqual(['icf-claire-intake', 'icf-judging', 'icf-standards']);
    expect(oneHop.Edges.map((e) => e.ID)).toEqual(['e-1', 'e-2']);

    // 4. No selection: all filtered visible nodes and visible edges (omitting hidden endpoint edge)
    const full = ExtractAuthorizedGraphSubset(sampleNodes, sampleEdges);
    expect(full.Scope).toBe('visible-graph');
    expect(full.Nodes).toHaveLength(4);
    expect(full.Edges.map((e) => e.ID)).toEqual(['e-1', 'e-2', 'e-3']);
    expect(full.OmittedEdgeCount).toBe(1);
  });

  it('strips raw TData, source chunks, URLs, and hidden ParentID provenance from converted diagrams', () => {
    const subset = ExtractAuthorizedGraphSubset(sampleNodes, sampleEdges);
    const result = ConvertGraphSubsetToDiagram(subset, { Title: 'ICF Concept Map' });

    const serialized = JSON.stringify(result.Document);
    expect(serialized).not.toContain('SENTINEL-PROVENANCE-1');
    expect(serialized).not.toContain('chunk-secret-alpha');
    expect(serialized).not.toContain('https://internal.example/secret/1');
    expect(serialized).not.toContain('HIDDEN-TABLE-ROW-99');
    expect(serialized).not.toContain('SENTINEL-EDGE-DATA');
    expect(serialized).not.toContain('hidden-secret-root');
    expect(serialized).not.toContain('filtered-out-secret-node');
    expect(serialized).not.toContain('SECRET-LINK');
    expect(serialized).not.toContain('TData');

    // Deterministic clusters use semantic tokens (zero hardcoded hex)
    expect(result.ClusterCount).toBe(3);
    for (const group of result.Document.Groups) {
      expect(group.AccentColor).toMatch(/^var\(--mj-/);
    }

    // Resulting document passes canonical DiagramDocument validation cleanly
    const issues = ValidateDiagramDocument(result.Document);
    expect(issues.filter((i) => i.Severity === 'error')).toHaveLength(0);
  });

  it('remaps colliding IDs deterministically and computes shared layout when coordinates are missing', () => {
    const collidingNodes: AuthorizedGraphNodeDto[] = [
      { ID: 'NodeA', Label: 'Alpha', Category: 'Tier 1' },
      { ID: 'nodea', Label: 'Alpha Variant', Category: 'Tier 1' },
      { ID: 'NodeB', Label: 'Beta', Category: 'Tier 2' },
    ];
    const edges: AuthorizedGraphEdgeDto[] = [
      { ID: 'Edge1', SourceID: 'NodeA', TargetID: 'nodea', Label: 'links' },
      { ID: 'edge1', SourceID: 'nodea', TargetID: 'NodeB', Directed: false },
    ];

    const subset = ExtractAuthorizedGraphSubset(collidingNodes, edges);
    const first = ConvertGraphSubsetToDiagram(subset, { Title: 'Collision Test', Direction: 'vertical' });
    const second = ConvertGraphSubsetToDiagram(subset, { Title: 'Collision Test', Direction: 'vertical' });

    expect(first.Document).toEqual(second.Document);
    expect(first.NodeCount).toBe(3);
    expect(first.EdgeCount).toBe(2);
    expect(new Set(first.Document.Nodes.map((n) => n.ID.toLowerCase())).size).toBe(3);
    expect(new Set(first.Document.Edges.map((e) => e.ID.toLowerCase())).size).toBe(2);

    // Coordinates computed deterministically via shared layout
    const positions = first.Document.Nodes.map((n) => `${n.Position.X},${n.Position.Y}`);
    expect(new Set(positions).size).toBe(3);
    const undirected = first.Document.Edges.find((e) => e.EndMarker === 'none');
    expect(undirected).toBeDefined();
    expect(ValidateDiagramDocument(first.Document).filter((i) => i.Severity === 'error')).toHaveLength(0);
  });

  it('matches UUIDs case-insensitively across selection/edges/parents and resolves all semantic tokens in standalone SVG export', () => {
    const parentUuid = '11111111-1111-4111-8111-111111111111';
    const childUuid = '22222222-2222-4222-8222-222222222222';
    const nodes: AuthorizedGraphNodeDto[] = [
      { ID: parentUuid.toLowerCase(), Label: 'ICF Governance Council', Category: 'Governance' },
      { ID: childUuid.toLowerCase(), Label: 'Standards Subcommittee', ParentID: parentUuid.toUpperCase() },
    ];
    const edges: AuthorizedGraphEdgeDto[] = [
      {
        ID: '33333333-3333-4333-8333-333333333333',
        SourceID: parentUuid.toUpperCase(),
        TargetID: childUuid.toUpperCase(),
        Label: 'oversees',
      },
    ];

    const subset = ExtractAuthorizedGraphSubset(nodes, edges, {
      SelectedNodeIDs: [parentUuid.toUpperCase(), childUuid.toUpperCase()],
    });
    expect(subset.Scope).toBe('multi-selection');
    expect(subset.Nodes).toHaveLength(2);
    expect(subset.Edges).toHaveLength(1);
    expect(subset.ClusterCount).toBe(1);
    expect(subset.Clusters[0].NodeIDs).toEqual([parentUuid.toLowerCase(), childUuid.toLowerCase()]);

    const converted = ConvertGraphSubsetToDiagram(subset, { Title: 'ICF Governance Graph' });
    expect(ValidateDiagramDocument(converted.Document).filter((i) => i.Severity === 'error')).toHaveLength(0);

    // Standalone SVG scene resolves all var(--mj-*) cluster tokens cleanly with zero unresolved CSS vars
    const theme = ResolveDiagramExportTheme('light');
    const scene = BuildDiagramScene(converted.Document, converted.Document.Pages![0].ID, theme);
    const svg = RenderDiagramSceneToSvg(scene);
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('var(--');
  });

  it('F-3: eliminates card and cluster group overlaps when converting dense force/hierarchy/circular/grid graph coordinates', () => {
    const icfNodes: AuthorizedGraphNodeDto[] = [
      { ID: 'n-01', Label: 'ICF Bylaws Core', Category: 'Domain' },
      { ID: 'n-02', Label: 'Member Standing Charter', Category: 'Domain' },
      { ID: 'n-03', Label: '60-Day Cave Cure Policy', Category: 'Policy' },
      { ID: 'n-04', Label: 'Raw-Milk Labeling Policy', Category: 'Policy' },
      { ID: 'n-05', Label: 'Renewal Grace Policy', Category: 'Policy' },
      { ID: 'n-06', Label: 'Cup Blind Flight Review', Category: 'Process' },
      { ID: 'n-07', Label: 'Evidence Provenance Check', Category: 'Process' },
      { ID: 'n-08', Label: 'Dues Escalation Workflow', Category: 'Process' },
      { ID: 'n-09', Label: 'Claire Dubois Review Desk', Category: 'Role' },
      { ID: 'n-10', Label: 'Jury Calibration Chair', Category: 'Role' },
      { ID: 'n-11', Label: 'Net Member Retention Rate', Category: 'Metric' },
      { ID: 'n-12', Label: 'Cave Humidity Compliance', Category: 'Metric' },
    ];
    const icfEdges: AuthorizedGraphEdgeDto[] = [
      { ID: 'e-01', SourceID: 'n-01', TargetID: 'n-03', Label: 'Governs' },
      { ID: 'e-02', SourceID: 'n-01', TargetID: 'n-04', Label: 'Governs' },
      { ID: 'e-03', SourceID: 'n-02', TargetID: 'n-05', Label: 'Governs' },
      { ID: 'e-04', SourceID: 'n-03', TargetID: 'n-06', Label: 'Applies To' },
      { ID: 'e-05', SourceID: 'n-04', TargetID: 'n-07', Label: 'Applies To' },
      { ID: 'e-06', SourceID: 'n-05', TargetID: 'n-08', Label: 'Triggers' },
      { ID: 'e-07', SourceID: 'n-06', TargetID: 'n-10', Label: 'Chaired By' },
      { ID: 'e-08', SourceID: 'n-07', TargetID: 'n-09', Label: 'Reviewed By' },
      { ID: 'e-09', SourceID: 'n-08', TargetID: 'n-09', Label: 'Escalates To' },
      { ID: 'e-10', SourceID: 'n-09', TargetID: 'n-11', Label: 'Tracks' },
      { ID: 'e-11', SourceID: 'n-10', TargetID: 'n-12', Label: 'Audits' },
      { ID: 'e-12', SourceID: 'n-03', TargetID: 'n-12', Label: 'Measured By' },
      { ID: 'e-13', SourceID: 'n-05', TargetID: 'n-11', Label: 'Measured By' },
      { ID: 'e-14', SourceID: 'n-06', TargetID: 'n-07', Label: 'Cross-Checks' },
    ];

    const boxesOverlap = (
      a: { X: number; Y: number; Width: number; Height: number },
      b: { X: number; Y: number; Width: number; Height: number },
    ): boolean =>
      a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;

    const assertZeroOverlaps = (nodes: readonly DiagramNode[], groups: readonly DiagramGroup[]): void => {
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = { X: nodes[i]!.Position.X, Y: nodes[i]!.Position.Y, Width: nodes[i]!.Size.Width, Height: nodes[i]!.Size.Height };
          const b = { X: nodes[j]!.Position.X, Y: nodes[j]!.Position.Y, Width: nodes[j]!.Size.Width, Height: nodes[j]!.Size.Height };
          expect(boxesOverlap(a, b)).toBe(false);
        }
      }
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const gi = groups[i]!;
          const gj = groups[j]!;
          if (gi.ParentGroupID === gj.ID || gj.ParentGroupID === gi.ID) continue;
          const a = { X: gi.Position.X, Y: gi.Position.Y, Width: gi.Size.Width, Height: gi.Size.Height };
          const b = { X: gj.Position.X, Y: gj.Position.Y, Width: gj.Size.Width, Height: gj.Size.Height };
          expect(boxesOverlap(a, b)).toBe(false);
        }
      }
      for (const group of groups) {
        const gBox = { X: group.Position.X, Y: group.Position.Y, Width: group.Size.Width, Height: group.Size.Height };
        for (const node of nodes) {
          const nBox = { X: node.Position.X, Y: node.Position.Y, Width: node.Size.Width, Height: node.Size.Height };
          if (node.GroupID === group.ID) {
            expect(nBox.X).toBeGreaterThanOrEqual(gBox.X);
            expect(nBox.Y).toBeGreaterThanOrEqual(gBox.Y);
            expect(nBox.X + nBox.Width).toBeLessThanOrEqual(gBox.X + gBox.Width);
            expect(nBox.Y + nBox.Height).toBeLessThanOrEqual(gBox.Y + gBox.Height);
          } else {
            expect(boxesOverlap(nBox, gBox)).toBe(false);
          }
        }
      }
    };

    // 1. Real D3 force warmup mirroring MJGraphController (85px link distance, -140 charge, 80 ticks)
    const baseForce = GraphLayoutEngine.ComputeLayout(icfNodes, icfEdges, { Mode: 'force', Width: 960, Height: 640 });
    type SimNode = d3.SimulationNodeDatum & { ID: string; x: number; y: number };
    const simNodes: SimNode[] = baseForce.Nodes.map((n) => ({ ID: n.ID, x: n.X, y: n.Y }));
    const simLinks = baseForce.Edges.map((e) => ({ source: e.SourceID, target: e.TargetID }));
    const sim = d3
      .forceSimulation<SimNode>(simNodes)
      .force('link', d3.forceLink<SimNode, { source: string; target: string }>(simLinks).id((d) => d.ID).distance(85))
      .force('charge', d3.forceManyBody<SimNode>().strength(-140))
      .force('center', d3.forceCenter(480, 320))
      .force('x', d3.forceX(480).strength(0.14))
      .force('y', d3.forceY(320).strength(0.14))
      .force('collide', d3.forceCollide<SimNode>(34))
      .stop();
    sim.tick(80);
    const forcePosById = new Map(simNodes.map((n) => [n.ID, { X: n.x, Y: n.y }]));
    const forcePositionedNodes = icfNodes.map((n) => ({ ...n, ...forcePosById.get(n.ID)! }));

    const forceSubset = ExtractAuthorizedGraphSubset(forcePositionedNodes, icfEdges);
    const forceDiagram = ConvertGraphSubsetToDiagram(forceSubset, { Title: 'ICF Force Graph Diagram' });
    expect(forceDiagram.NodeCount).toBe(12);
    expect(forceDiagram.EdgeCount).toBe(14);
    expect(forceDiagram.ClusterCount).toBe(5);
    assertZeroOverlaps(forceDiagram.Document.Nodes, forceDiagram.Document.Groups);
    expect(ValidateDiagramDocument(forceDiagram.Document).filter((i) => i.Severity === 'error')).toHaveLength(0);

    // 2. All four GraphLayoutEngine modes (force, hierarchy, circular, grid)
    for (const mode of ['force', 'hierarchy', 'circular', 'grid'] as const) {
      const laid = GraphLayoutEngine.ComputeLayout(icfNodes, icfEdges, { Mode: mode, Width: 960, Height: 640 });
      const posById = new Map(laid.Nodes.map((n) => [n.ID, { X: n.X, Y: n.Y }]));
      const positioned = icfNodes.map((n) => ({ ...n, ...posById.get(n.ID)! }));
      const subset = ExtractAuthorizedGraphSubset(positioned, icfEdges);
      const diagram = ConvertGraphSubsetToDiagram(subset, { Title: `ICF ${mode} Diagram` });
      expect(diagram.NodeCount).toBe(12);
      expect(diagram.ClusterCount).toBe(5);
      assertZeroOverlaps(diagram.Document.Nodes, diagram.Document.Groups);
      expect(ValidateDiagramDocument(diagram.Document).filter((i) => i.Severity === 'error')).toHaveLength(0);
    }
  });
});
