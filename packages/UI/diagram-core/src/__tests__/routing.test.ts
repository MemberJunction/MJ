import { describe, expect, it } from 'vitest';
import {
    BuildDiagramObstacleRects,
    BuildRoundedOrthogonalPath,
    ComputeCurvedRoute,
    ComputeDiagramEdgeRoute,
    ComputeDiagramRoutes,
    ComputeOrthogonalRoute,
    ComputeStraightRoute,
    DiagramRouteCache,
    ResolveDiagramPortPoint,
    ResolveEdgeEndpointGeometry,
    SegmentIntersectsRect,
    type DiagramDocument,
    type DiagramNode,
    type DiagramObstacleRect,
    type DiagramPoint,
} from '../index.js';

function assertOrthogonal(points: readonly DiagramPoint[]): void {
    expect(points.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < points.length - 1; i++) {
        const dx = Math.abs(points[i + 1]!.X - points[i]!.X);
        const dy = Math.abs(points[i + 1]!.Y - points[i]!.Y);
        expect(dx < 0.5 || dy < 0.5).toBe(true);
    }
}

describe('Diagram Edge Routing Engine (L0)', () => {
    it('produces crisp orthogonal routes with rounded corners for unobstructed flow', () => {
        const res = ComputeOrthogonalRoute({
            Source: { X: 290, Y: 206 },
            SourceSide: 'right',
            Target: { X: 420, Y: 120 },
            TargetSide: 'left',
            Obstacles: [
                { ID: 'n1', X: 60, Y: 160, Width: 230, Height: 92 },
                { ID: 'n2', X: 420, Y: 74, Width: 230, Height: 92 },
            ],
            Radius: 10,
            Offset: 22,
        });

        assertOrthogonal(res.Points);
        expect(res.Degraded).toBe(false);
        expect(res.PathD).toMatch(/^M /);
        expect(res.PathD).toContain(' Q ');
        expect(res.LabelPosition).toBeGreaterThan(0.1);
        expect(res.LabelPosition).toBeLessThan(0.9);
    });

    it('routes cleanly around an intervening sibling node bounding box', () => {
        const sourceRect: DiagramObstacleRect = { ID: 'start', X: 0, Y: 100, Width: 200, Height: 90 };
        const blockerRect: DiagramObstacleRect = { ID: 'middle', X: 260, Y: 90, Width: 220, Height: 110 };
        const targetRect: DiagramObstacleRect = { ID: 'end', X: 560, Y: 100, Width: 200, Height: 90 };

        const res = ComputeOrthogonalRoute({
            Source: { X: 200, Y: 145 },
            SourceSide: 'right',
            Target: { X: 560, Y: 145 },
            TargetSide: 'left',
            Obstacles: [sourceRect, blockerRect, targetRect],
            Radius: 10,
            Offset: 22,
            Clearance: 16,
        });

        assertOrthogonal(res.Points);
        expect(res.Degraded).toBe(false);
        const blockerBox = {
            Left: blockerRect.X,
            Right: blockerRect.X + blockerRect.Width,
            Top: blockerRect.Y,
            Bottom: blockerRect.Y + blockerRect.Height,
        };
        for (let i = 0; i < res.Points.length - 1; i++) {
            expect(SegmentIntersectsRect(res.Points[i]!, res.Points[i + 1]!, blockerBox)).toBe(false);
        }
        expect(res.Points.some((p) => p.Y <= blockerRect.Y - 10 || p.Y >= blockerRect.Y + blockerRect.Height + 10)).toBe(true);
    });

    it('routes back-edges cleanly outside real source and target card borders', () => {
        const leftCard: DiagramObstacleRect = { ID: 'left', X: 60, Y: 120, Width: 220, Height: 90 };
        const rightCard: DiagramObstacleRect = { ID: 'right', X: 400, Y: 120, Width: 220, Height: 90 };

        const res = ComputeOrthogonalRoute({
            Source: { X: 620, Y: 165 },
            SourceSide: 'right',
            Target: { X: 60, Y: 165 },
            TargetSide: 'left',
            Obstacles: [leftCard, rightCard],
            Radius: 10,
            Offset: 24,
            Clearance: 16,
        });

        assertOrthogonal(res.Points);
        expect(res.Degraded).toBe(false);
        for (const card of [leftCard, rightCard]) {
            const exactBox = { Left: card.X, Right: card.X + card.Width, Top: card.Y, Bottom: card.Y + card.Height };
            for (let i = 0; i < res.Points.length - 1; i++) {
                expect(SegmentIntersectsRect(res.Points[i]!, res.Points[i + 1]!, exactBox)).toBe(false);
            }
        }
    });

    it('never penetrates a tightly packed sibling card 20px ahead of a port (regression)', () => {
        const manyObstacles: DiagramObstacleRect[] = [];
        for (let i = 0; i < 40; i++) {
            manyObstacles.push({ ID: `obs-${i}`, X: 300 + i * 30, Y: (i % 5) * 80, Width: 180, Height: 60 });
        }
        manyObstacles.push({ ID: 'tight', X: 220, Y: 110, Width: 180, Height: 90 });

        const res = ComputeOrthogonalRoute({
            Source: { X: 200, Y: 155 },
            SourceSide: 'right',
            Target: { X: 1600, Y: 155 },
            TargetSide: 'left',
            Obstacles: manyObstacles,
            Radius: 10,
            Offset: 22,
            Clearance: 16,
        });

        assertOrthogonal(res.Points);
        expect(res.Points[0]).toEqual({ X: 200, Y: 155 });
        expect(res.Points[res.Points.length - 1]).toEqual({ X: 1600, Y: 155 });

        const tightBox = { Left: 220, Right: 400, Top: 110, Bottom: 200 };
        const hitsTight = res.Points.slice(1).some((p, i) => SegmentIntersectsRect(res.Points[i]!, p, tightBox));
        expect(hitsTight).toBe(false);
        expect(res.Degraded).toBe(false);
    });

    it('draws a direct connector with zero hairpin loop for closely spaced facing cards (30px gap)', () => {
        const leftCard: DiagramObstacleRect = { ID: 'left', X: 40, Y: 120, Width: 260, Height: 90 };
        const rightCard: DiagramObstacleRect = { ID: 'right', X: 330, Y: 120, Width: 260, Height: 90 };

        const res = ComputeOrthogonalRoute({
            Source: { X: 300, Y: 165 },
            SourceSide: 'right',
            Target: { X: 330, Y: 165 },
            TargetSide: 'left',
            Obstacles: [leftCard, rightCard],
            Radius: 10,
            Offset: 22,
            Clearance: 16,
        });

        assertOrthogonal(res.Points);
        for (const pt of res.Points) {
            expect(Math.abs(pt.Y - 165)).toBeLessThan(1);
        }
    });

    it('splits fan-out branches cleanly onto dedicated horizontal wires', () => {
        const obstacles: DiagramObstacleRect[] = [
            { ID: 'score', X: 40, Y: 140, Width: 240, Height: 100 },
            { ID: 'flag', X: 500, Y: 40, Width: 240, Height: 100 },
            { ID: 'queue', X: 500, Y: 260, Width: 240, Height: 100 },
        ];
        const upper = ComputeOrthogonalRoute({
            Source: { X: 280, Y: 190 },
            SourceSide: 'right',
            Target: { X: 500, Y: 90 },
            TargetSide: 'left',
            Obstacles: obstacles,
            LabelWidth: 150,
        });
        const lower = ComputeOrthogonalRoute({
            Source: { X: 280, Y: 190 },
            SourceSide: 'right',
            Target: { X: 500, Y: 310 },
            TargetSide: 'left',
            Obstacles: obstacles,
            LabelWidth: 150,
        });

        expect(Math.abs(upper.LabelPoint.Y - 90)).toBeLessThan(2);
        expect(Math.abs(lower.LabelPoint.Y - 310)).toBeLessThan(2);
    });

    it('reports Degraded=true explicitly when overlapping obstacles make clearance impossible', () => {
        const overlapping: DiagramObstacleRect[] = [
            { ID: 'a', X: 0, Y: 0, Width: 300, Height: 300 },
            { ID: 'b', X: 50, Y: 50, Width: 300, Height: 300 },
        ];
        const fallback = ComputeOrthogonalRoute({
            Source: { X: 100, Y: 150 },
            SourceSide: 'right',
            Target: { X: 200, Y: 150 },
            TargetSide: 'left',
            Obstacles: overlapping,
        });
        expect(fallback.Points.length).toBeGreaterThanOrEqual(2);
        expect(fallback.PathD).toMatch(/^M /);
        expect(fallback.PathD).not.toContain('NaN');
        expect(fallback.Degraded).toBe(true);
    });

    it('clamps rounded corner radius safely on short segments', () => {
        const shortPath = BuildRoundedOrthogonalPath([{ X: 0, Y: 0 }, { X: 6, Y: 0 }, { X: 6, Y: 6 }], 20);
        expect(shortPath).toMatch(/^M 0 0 /);
        expect(shortPath).not.toContain('NaN');
    });

    it('supports curved cubic Bézier and straight routers via ComputeDiagramEdgeRoute', () => {
        const curved = ComputeDiagramEdgeRoute({
            Source: { X: 100, Y: 100 },
            SourceSide: 'right',
            Target: { X: 400, Y: 220 },
            TargetSide: 'left',
            Obstacles: [],
            Routing: 'curved',
        });
        expect(curved.PathD).toContain(' C ');
        expect(curved.LabelPosition).toBe(0.5);

        const directCurved = ComputeCurvedRoute({
            Source: { X: 100, Y: 100 },
            SourceSide: 'bottom',
            Target: { X: 100, Y: 300 },
            TargetSide: 'top',
            Obstacles: [],
        });
        expect(directCurved.SecondPoint.Y).toBeGreaterThan(100);
        expect(directCurved.PenultimatePoint.Y).toBeLessThan(300);

        const straight = ComputeStraightRoute({
            Source: { X: 0, Y: 0 },
            SourceSide: 'right',
            Target: { X: 300, Y: 120 },
            TargetSide: 'left',
            Obstacles: [],
            Waypoints: [{ X: 150, Y: 40 }],
        });
        expect(straight.Points).toEqual([{ X: 0, Y: 0 }, { X: 150, Y: 40 }, { X: 300, Y: 120 }]);
        expect(straight.PathD).toBe('M 0 0 L 150 40 L 300 120');
    });

    it('shifts sibling edge label anchors away from occupied label rects', () => {
        const first = ComputeOrthogonalRoute({
            Source: { X: 0, Y: 100 },
            SourceSide: 'right',
            Target: { X: 400, Y: 100 },
            TargetSide: 'left',
            Obstacles: [],
            LabelWidth: 110,
        });
        const second = ComputeOrthogonalRoute({
            Source: { X: 0, Y: 100 },
            SourceSide: 'right',
            Target: { X: 400, Y: 100 },
            TargetSide: 'left',
            Obstacles: [],
            LabelWidth: 110,
            OccupiedLabelRects: [first.LabelRect],
        });
        expect(Math.abs(second.LabelPoint.X - first.LabelPoint.X)).toBeGreaterThan(20);
        expect(second.LabelOverlapsObstacle).toBe(false);
    });

    it('resolves multi-port OffsetRatio positions along a shared node side', () => {
        const node: DiagramNode = {
            ID: 'dec-1',
            Kind: 'decision',
            Label: 'Check',
            Position: { X: 100, Y: 100 },
            Size: { Width: 200, Height: 120 },
            Ports: [
                { ID: 'out-a', Direction: 'output', Side: 'right' },
                { ID: 'out-b', Direction: 'output', Side: 'right' },
            ],
        };
        const rect = { X: 100, Y: 100, Width: 200, Height: 120 };
        const pA = ResolveEdgeEndpointGeometry(node, rect, 'out-a', undefined, 'output', 'horizontal');
        const pB = ResolveEdgeEndpointGeometry(node, rect, 'out-b', undefined, 'output', 'horizontal');
        expect(pA.Point.X).toBe(300);
        expect(pB.Point.X).toBe(300);
        expect(pA.Point.Y).toBeLessThan(pB.Point.Y);
        expect(ResolveDiagramPortPoint(rect, 'top', 0.25)).toEqual({ X: 150, Y: 100 });
    });

    it('caches unaffected routes on dense 100-node graphs and invalidates only incident/intersected edges', () => {
        const nodes: DiagramNode[] = [];
        const docEdges: DiagramDocument['Edges'] = [];
        for (let i = 0; i < 100; i++) {
            const col = i % 10;
            const row = Math.floor(i / 10);
            nodes.push({
                ID: `n-${i}`,
                Kind: 'process',
                Label: `Node ${i}`,
                Position: { X: col * 360, Y: row * 190 },
                Size: { Width: 220, Height: 90 },
                Ports: [
                    { ID: `n-${i}-in`, Direction: 'input', Side: 'left' },
                    { ID: `n-${i}-out`, Direction: 'output', Side: 'right' },
                ],
            });
            if (i > 0) {
                docEdges.push({
                    ID: `e-${i}`,
                    SourceNodeID: `n-${i - 1}`,
                    TargetNodeID: `n-${i}`,
                    SourceSide: 'right',
                    TargetSide: 'left',
                });
            }
        }

        const cache = new DiagramRouteCache();
        const rects = BuildDiagramObstacleRects(nodes);
        cache.SetObstacles(rects);

        for (const edge of docEdges) {
            const src = rects[Number(edge.SourceNodeID.slice(2))]!;
            const tgt = rects[Number(edge.TargetNodeID.slice(2))]!;
            cache.GetOrCompute(edge.ID, edge.SourceNodeID, edge.TargetNodeID, {
                Source: { X: src.X + src.Width, Y: src.Y + src.Height / 2 },
                SourceSide: 'right',
                Target: { X: tgt.X, Y: tgt.Y + tgt.Height / 2 },
                TargetSide: 'left',
            });
        }
        expect(cache.Size).toBe(99);

        // Move a single leaf node (n-99) far from earlier rows; most cached routes must stay warm
        const updated = rects.map((r) => (r.ID === 'n-99' ? { ...r, X: r.X + 40, Y: r.Y + 20 } : r));
        const t0 = performance.now();
        cache.SetObstacles(updated);
        const remainingCached = cache.Size;
        const elapsedMs = performance.now() - t0;

        expect(remainingCached).toBeGreaterThan(90);
        expect(elapsedMs).toBeLessThan(25);

        // Batch ComputeDiagramRoutes handles all edges cleanly
        const batch = ComputeDiagramRoutes({ Nodes: nodes.slice(0, 12), Edges: docEdges.slice(0, 11), Direction: 'horizontal' });
        expect(batch.Size).toBe(11);
    });
});
