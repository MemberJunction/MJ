import { describe, expect, it } from 'vitest';
import {
    AlignDiagramNodes,
    AutoLayoutDiagramDocument,
    AutoSizeDiagramGroups,
    CanonicalDiagramKey,
    CanvasToScreenPoint,
    ComputeAlignmentGuides,
    ComputeDocumentBounds,
    ComputeFitViewport,
    ComputeGroupBoundsForChildren,
    ComputeHierarchicalLayout,
    ComputeMarqueeSelection,
    DEFAULT_DIAGRAM_NODE_HEIGHT,
    DEFAULT_DIAGRAM_NODE_SEPARATION,
    DEFAULT_DIAGRAM_NODE_WIDTH,
    DEFAULT_HORIZONTAL_RANK_GUTTER,
    DEFAULT_MAX_FIT_SCALE,
    DiagramIdMap,
    DiagramIdsEqual,
    DistributeDiagramNodes,
    EstimateDiagramEdgeLabelSize,
    ScreenToCanvasPoint,
    SnapPointToGrid,
    ZoomViewportAtPoint,
    type DiagramDocument,
    type DiagramGroup,
    type DiagramNode,
} from '../index.js';

function makeNode(id: string, x: number, y: number, w = DEFAULT_DIAGRAM_NODE_WIDTH, h = DEFAULT_DIAGRAM_NODE_HEIGHT, groupID?: string): DiagramNode {
    return {
        ID: id,
        Kind: 'process',
        Label: id,
        Position: { X: x, Y: y },
        Size: { Width: w, Height: h },
        GroupID: groupID,
        Ports: [
            { ID: `${id}-in`, Direction: 'input', Side: 'left' },
            { ID: `${id}-out`, Direction: 'output', Side: 'right' },
        ],
    };
}

describe('Canonical Diagram IDs (UUID-aware, opaque-case-preserving)', () => {
    it('normalizes RFC-4122 UUIDs and UUID-derived port IDs while preserving opaque string case', () => {
        const upper = 'A1B2C3D4-E5F6-4789-ABCD-0123456789EF';
        const lower = upper.toLowerCase();
        expect(DiagramIdsEqual(upper, lower)).toBe(true);
        expect(CanonicalDiagramKey(`${upper}-output`)).toBe(`${lower}-output`);
        expect(DiagramIdsEqual(`${upper}:in`, `${lower}:in`)).toBe(true);

        // Opaque non-UUID IDs must NOT be conflated across case
        expect(DiagramIdsEqual('StepA', 'stepa')).toBe(false);
        const map = new DiagramIdMap<number>();
        map.Set('StepA', 1);
        map.Set('stepa', 2);
        map.Set(upper, 3);
        expect(map.Get('StepA')).toBe(1);
        expect(map.Get('stepa')).toBe(2);
        expect(map.Get(lower)).toBe(3);
    });
});

describe('Label-Aware Hierarchical Layout, Align, Distribute, Snap & Groups (L0)', () => {
    it('provides generous LR rank gutters for labeled branches and sibling separation', () => {
        const nodes = [makeNode('s1', 0, 0), makeNode('s2', 0, 0), makeNode('s3', 0, 0), makeNode('s4', 0, 0)];
        const edges = [
            { SourceNodeID: 's1', TargetNodeID: 's2', Label: 'All loaded submissions' },
            { SourceNodeID: 's2', TargetNodeID: 's3', Label: 'High-impact score >= 80' },
            { SourceNodeID: 's2', TargetNodeID: 's4', Label: 'Standard review queue' },
        ];

        const result = ComputeHierarchicalLayout(nodes, edges, { Direction: 'horizontal' });
        const p1 = result.Positions.get('s1')!;
        const p2 = result.Positions.get('s2')!;
        const p3 = result.Positions.get('s3')!;
        const p4 = result.Positions.get('s4')!;

        const gap12 = p2.X - (p1.X + DEFAULT_DIAGRAM_NODE_WIDTH);
        expect(gap12).toBeGreaterThanOrEqual(Math.max(DEFAULT_HORIZONTAL_RANK_GUTTER, EstimateDiagramEdgeLabelSize('All loaded submissions').Width + 56));
        const gap23 = p3.X - (p2.X + DEFAULT_DIAGRAM_NODE_WIDTH);
        expect(gap23).toBeGreaterThanOrEqual(Math.max(DEFAULT_HORIZONTAL_RANK_GUTTER, EstimateDiagramEdgeLabelSize('High-impact score >= 80').Width + 56));
        expect(Math.abs(p4.Y - p3.Y) - DEFAULT_DIAGRAM_NODE_HEIGHT).toBeGreaterThanOrEqual(DEFAULT_DIAGRAM_NODE_SEPARATION - 4);
    });

    it('matches mixed-case UUID edges to nodes cleanly during Dagre layout', () => {
        const id1 = '11111111-2222-4333-8444-555555555551';
        const id2 = '11111111-2222-4333-8444-555555555552';
        const result = ComputeHierarchicalLayout(
            [makeNode(id1, 0, 0), makeNode(id2, 0, 0)],
            [{ SourceNodeID: id1.toUpperCase(), TargetNodeID: id2.toUpperCase(), Label: 'Approved' }],
            { Direction: 'horizontal' },
        );
        expect(result.Positions.get(id2)!.X).toBeGreaterThan(result.Positions.get(id1)!.X + DEFAULT_DIAGRAM_NODE_WIDTH);
    });

    it('keeps mixed-height siblings aligned on the same row in top-to-bottom layout', () => {
        const nodes = [
            makeNode('root', 0, 0, 256, 100),
            makeNode('short', 0, 0, 256, 80),
            makeNode('tall', 0, 0, 272, 180),
            makeNode('end', 0, 0, 256, 100),
        ];
        const edges = [
            { SourceNodeID: 'root', TargetNodeID: 'short', Label: 'Fast path' },
            { SourceNodeID: 'root', TargetNodeID: 'tall', Label: 'Batch items' },
            { SourceNodeID: 'short', TargetNodeID: 'end' },
            { SourceNodeID: 'tall', TargetNodeID: 'end' },
        ];

        const result = ComputeHierarchicalLayout(nodes, edges, { Direction: 'vertical' });
        const shortCenterY = result.Positions.get('short')!.Y + 40;
        const tallCenterY = result.Positions.get('tall')!.Y + 90;
        expect(Math.abs(shortCenterY - tallCenterY)).toBeLessThan(12);
        expect(result.Positions.get('end')!.Y).toBeGreaterThan(result.Positions.get('tall')!.Y + 180);
    });

    it('aligns and distributes unlocked nodes accurately while skipping locked nodes', () => {
        const n1 = makeNode('n1', 10, 20, 100, 60);
        const n2 = makeNode('n2', 90, 140, 120, 80);
        const n3 = makeNode('n3', 410, 80, 100, 60);
        const locked = { ...makeNode('locked', 500, 500, 100, 60), Locked: true };

        const alignedLeft = AlignDiagramNodes([n1, n2, n3, locked], 'left');
        expect(alignedLeft.get('n1')!.X).toBe(10);
        expect(alignedLeft.get('n2')!.X).toBe(10);
        expect(alignedLeft.get('n3')!.X).toBe(10);
        expect(alignedLeft.has('locked')).toBe(false);

        const alignedCenterY = AlignDiagramNodes([n1, n2], 'center-y');
        expect(alignedCenterY.get('n1')!.Y + 30).toBe(alignedCenterY.get('n2')!.Y + 40);

        const distH = DistributeDiagramNodes([n1, n2, n3], 'horizontal');
        const gap1 = distH.get('n2')!.X - (distH.get('n1')!.X + n1.Size.Width);
        const gap2 = distH.get('n3')!.X - (distH.get('n2')!.X + n2.Size.Width);
        expect(Math.abs(gap1 - gap2)).toBeLessThanOrEqual(1);
    });

    it('snaps coordinates to grid and emits magnetic alignment guides', () => {
        expect(SnapPointToGrid({ X: 27, Y: 53 }, 20)).toEqual({ X: 20, Y: 60 });
        const snap = ComputeAlignmentGuides(
            { X: 104, Y: 203, Width: 200, Height: 100 },
            [{ X: 100, Y: 20, Width: 200, Height: 100 }, { X: 420, Y: 200, Width: 180, Height: 100 }],
            8,
        );
        expect(snap.Position).toEqual({ X: 100, Y: 200 });
        expect(snap.Guides.length).toBe(2);
    });

    it('auto-sizes swimlanes/groups around children and guards against cyclic parent groups', () => {
        const g1: DiagramGroup = { ID: 'g1', Kind: 'swimlane', Label: 'Lane 1', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 100 }, ParentGroupID: 'g2' };
        const g2: DiagramGroup = { ID: 'g2', Kind: 'group', Label: 'Outer', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 100 }, ParentGroupID: 'g1' };
        const nodes = [makeNode('a', 120, 120, 200, 80, 'g1'), makeNode('b', 420, 140, 200, 80, 'g1')];

        const bounds = ComputeGroupBoundsForChildren(g1, [{ X: 120, Y: 120, Width: 200, Height: 80 }]);
        expect(bounds.Size.Width).toBeGreaterThanOrEqual(260);
        expect(bounds.Position.X).toBeLessThan(120);

        const resized = AutoSizeDiagramGroups({ Nodes: nodes, Groups: [g1, g2] });
        expect(resized.length).toBe(2);
        const lane = resized.find((g) => g.ID === 'g1')!;
        expect(lane.Position.X).toBeLessThan(120);
        expect(lane.Position.X + lane.Size.Width).toBeGreaterThan(620);

        const doc: DiagramDocument = {
            ID: 'd1',
            Nodes: nodes,
            Edges: [{ ID: 'e1', SourceNodeID: 'a', TargetNodeID: 'b', Label: 'Next' }],
            Groups: [{ ...g1, ParentGroupID: null }],
        };
        const arranged = AutoLayoutDiagramDocument(doc, { Direction: 'horizontal' });
        expect(arranged.Groups[0]!.Size.Width).toBeGreaterThan(400);
    });

    it('lays out prototype-colliding opaque IDs like constructor and honors MeasuredSizes for locked-node clearance (R3-M9, R3-M10)', () => {
        const nodes = [makeNode('constructor', 0, 0), makeNode('__proto__', 0, 0), makeNode('toString', 0, 0)];
        const edges = [
            { SourceNodeID: 'constructor', TargetNodeID: '__proto__' },
            { SourceNodeID: '__proto__', TargetNodeID: 'toString' },
        ];
        const laid = ComputeHierarchicalLayout(nodes, edges, { Direction: 'horizontal' });
        expect(laid.Positions.get('constructor')).toBeDefined();
        expect(laid.Positions.get('__proto__')).toBeDefined();
        expect(laid.Positions.get('toString')!.X).toBeGreaterThan(laid.Positions.get('constructor')!.X);

        // R3-M10: Locked card stored at 60px high but measured at 300px high must clear movable nodes cleanly
        const lockedDoc: DiagramDocument = {
            ID: 'locked-measured',
            Direction: 'horizontal',
            Nodes: [
                { ...makeNode('locked', 48, 48, 180, 60), Locked: true },
                makeNode('free', 60, 60, 180, 80),
            ],
            Edges: [],
            Groups: [],
        };
        const arranged = AutoLayoutDiagramDocument(lockedDoc, {
            Direction: 'horizontal',
            MeasuredSizes: { Get: (id) => (id === 'locked' ? { Width: 180, Height: 300 } : undefined) },
        });
        const freeAfter = arranged.Nodes.find((n) => n.ID === 'free')!;
        expect(freeAfter.Position.Y).toBeGreaterThanOrEqual(48 + 300);

        // R4-L3: AutoSizeDiagramGroups / AutoLayoutDiagramDocument honors MeasuredSizes for child nodes
        const grpDoc: DiagramDocument = {
            ID: 'grp-measured',
            Direction: 'horizontal',
            Nodes: [{ ...makeNode('child', 100, 100, 120, 60), GroupID: 'g1' }],
            Edges: [],
            Groups: [{ ID: 'g1', Kind: 'swimlane', Label: 'Lane', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 120 } }],
        };
        const sizedGroups = AutoSizeDiagramGroups(grpDoc, {
            Get: (id) => (id === 'child' ? { Width: 360, Height: 240 } : undefined),
        });
        expect(sizedGroups[0]!.Size.Width).toBeGreaterThanOrEqual(360 + 48);
        expect(sizedGroups[0]!.Size.Height).toBeGreaterThanOrEqual(240 + 48);
    });
});

describe('Viewport Math & Marquee Selection (L0)', () => {
    it('fits rects capped at DEFAULT_MAX_FIT_SCALE and preserves cursor anchor on zoom', () => {
        const fit = ComputeFitViewport([{ X: 100, Y: 80, Width: 220, Height: 90 }], 1200, 700);
        expect(fit).not.toBeNull();
        expect(fit!.Scale).toBe(DEFAULT_MAX_FIT_SCALE);

        const vp = { X: 120, Y: 80, Scale: 0.8 };
        const anchor = { X: 400, Y: 250 };
        const worldBefore = ScreenToCanvasPoint(anchor, vp);
        const zoomed = ZoomViewportAtPoint(vp, 1.4, anchor);
        const screenAfter = CanvasToScreenPoint(worldBefore, zoomed);
        expect(Math.abs(screenAfter.X - anchor.X)).toBeLessThanOrEqual(2);
        expect(Math.abs(screenAfter.Y - anchor.Y)).toBeLessThanOrEqual(2);
    });

    it('selects nodes, groups, and internal edges via marquee intersect and contain modes', () => {
        const u1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1';
        const u2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2';
        const doc: DiagramDocument = {
            ID: 'm1',
            Nodes: [makeNode(u1, 50, 50, 120, 80), makeNode(u2, 220, 50, 120, 80), makeNode('far', 900, 900, 120, 80)],
            Edges: [{ ID: 'e1', SourceNodeID: u1.toUpperCase(), TargetNodeID: u2.toUpperCase() }],
            Groups: [{ ID: 'g1', Kind: 'group', Label: 'G1', Position: { X: 30, Y: 20 }, Size: { Width: 340, Height: 150 } }],
        };

        const intersect = ComputeMarqueeSelection(doc, { X: 100, Y: 40, Width: 150, Height: 60 }, 'intersect');
        expect(intersect.NodeIDs).toEqual([u1, u2]);
        expect(intersect.EdgeIDs).toEqual(['e1']);
        expect(intersect.GroupIDs).toEqual(['g1']);

        const contain = ComputeMarqueeSelection(doc, { X: 40, Y: 40, Width: 140, Height: 100 }, 'contain');
        expect(contain.NodeIDs).toEqual([u1]);
        expect(contain.EdgeIDs).toEqual([]);

        const bounds = ComputeDocumentBounds(doc);
        expect(bounds).not.toBeNull();
        expect(bounds!.MinX).toBe(30);
        expect(bounds!.MaxX).toBe(1020);
    });
});
