import { describe, expect, it } from 'vitest';
import {
    BuildDiagramObstacleRects,
    BuildDiagramScene,
    BuildRoundedOrthogonalPath,
    ComputeCurvedRoute,
    ComputeDiagramEdgeRoute,
    ComputeDiagramPortPlacements,
    ComputeDiagramRoutes,
    ComputeOrthogonalRoute,
    ComputeStraightRoute,
    DiagramIdSet,
    DiagramRouteCache,
    ExportDiagramToSvg,
    ResolveDiagramPortPoint,
    ResolveEdgeEndpointGeometry,
    SegmentIntersectsRect,
    ValidateDiagramConnection,
    type DiagramDocument,
    type DiagramInflatedBox,
    type DiagramNode,
    type DiagramObstacleRect,
    type DiagramPoint,
    type DiagramRect,
} from '../index.js';

function rectBox(r: DiagramObstacleRect): DiagramInflatedBox {
    return { Left: r.X, Right: r.X + r.Width, Top: r.Y, Bottom: r.Y + r.Height };
}

function polylineHitsBox(points: readonly DiagramPoint[], box: DiagramInflatedBox): boolean {
    for (let i = 0; i < points.length - 1; i++) {
        if (SegmentIntersectsRect(points[i]!, points[i + 1]!, box)) return true;
    }
    return false;
}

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

    it('enforces port direction, disabled state, membership, and Multiple=false via ValidateDiagramConnection', () => {
        const doc: Pick<DiagramDocument, 'Nodes' | 'Edges'> = {
            Nodes: [
                {
                    ID: 'a',
                    Kind: 'process',
                    Label: 'A',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 100, Height: 60 },
                    Ports: [
                        { ID: 'a-in', Direction: 'input', Side: 'left', Multiple: false },
                        { ID: 'a-out', Direction: 'output', Side: 'right', Multiple: false },
                        { ID: 'a-dis', Direction: 'output', Side: 'bottom', Disabled: true },
                    ],
                },
                {
                    ID: 'b',
                    Kind: 'process',
                    Label: 'B',
                    Position: { X: 300, Y: 0 },
                    Size: { Width: 100, Height: 60 },
                    Ports: [
                        { ID: 'b-in', Direction: 'input', Side: 'left', Multiple: false },
                        { ID: 'b-out', Direction: 'output', Side: 'right', Multiple: true },
                    ],
                },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'a', SourcePortID: 'a-out', TargetNodeID: 'b', TargetPortID: 'b-in' }],
        };

        expect(ValidateDiagramConnection(doc, 'a', 'a-in', 'b', 'b-out').Valid).toBe(false);
        expect(ValidateDiagramConnection(doc, 'a', 'a-dis', 'b', 'b-in').Valid).toBe(false);
        expect(ValidateDiagramConnection(doc, 'a', 'a-out', 'b', 'b-in').Valid).toBe(false);
        expect(ValidateDiagramConnection(doc, 'a', 'missing-port', 'b', 'b-in').Valid).toBe(false);
        expect(ValidateDiagramConnection(doc, 'a', 'a-out', 'a', 'a-in').Valid).toBe(false);
    });

    it('resolves auto endpoints onto concrete borders and shares unified port ordering across mixed directions', () => {
        const nodeA: DiagramNode = {
            ID: 'nA',
            Kind: 'process',
            Label: 'A',
            Position: { X: 0, Y: 0 },
            Size: { Width: 100, Height: 100 },
            Ports: [
                { ID: 'p-in', Direction: 'input', Side: 'right' },
                { ID: 'p-out', Direction: 'output', Side: 'right' },
            ],
        };
        const placements = ComputeDiagramPortPlacements(nodeA);
        expect(placements[0]!.Ratio).toBeCloseTo(1 / 3, 2);
        expect(placements[1]!.Ratio).toBeCloseTo(2 / 3, 2);

        // Explicit 0 and 1 offsets are preserved without asymmetric clamping
        const cornerNode: DiagramNode = {
            ID: 'corner',
            Kind: 'process',
            Label: 'Corner',
            Position: { X: 0, Y: 0 },
            Size: { Width: 100, Height: 100 },
            Ports: [
                { ID: 'c0', Direction: 'output', Side: 'right', OffsetRatio: 0 },
                { ID: 'c1', Direction: 'output', Side: 'right', OffsetRatio: 1 },
            ],
        };
        const cornerPlacements = ComputeDiagramPortPlacements(cornerNode);
        expect(cornerPlacements[0]!.Point).toEqual({ X: 100, Y: 0 });
        expect(cornerPlacements[1]!.Point).toEqual({ X: 100, Y: 100 });

        // 'auto' resolves onto concrete border toward opposite node, never center (50, 50)
        const bareNode: DiagramNode = {
            ID: 'nB',
            Kind: 'process',
            Label: 'B',
            Position: { X: 0, Y: 0 },
            Size: { Width: 100, Height: 100 },
            Ports: [],
        };
        const src = ResolveEdgeEndpointGeometry(
            bareNode,
            { X: 0, Y: 0, Width: 100, Height: 100 },
            undefined,
            'auto',
            'output',
            'horizontal',
            { OppositeRect: { X: 400, Y: 0, Width: 100, Height: 100 } },
        );
        expect(src.Side).toBe('right');
        expect(src.Point).toEqual({ X: 100, Y: 50 });

        // Omitted port side defaults match host renderer conventions (e.g. Foblex output->bottom)
        const omittedPortNode: DiagramNode = {
            ID: 'f1',
            Kind: 'process',
            Label: 'F1',
            Position: { X: 0, Y: 0 },
            Size: { Width: 232, Height: 96 },
            Ports: [{ ID: 'f1-out', Direction: 'output', Side: 'auto' }],
        };
        const fSrc = ResolveEdgeEndpointGeometry(
            omittedPortNode,
            { X: 0, Y: 0, Width: 232, Height: 96 },
            'f1-out',
            undefined,
            'output',
            'horizontal',
            { OmittedSideDefaults: { Input: 'top', Output: 'bottom' } },
        );
        expect(fSrc.Side).toBe('bottom');
        expect(fSrc.Point).toEqual({ X: 116, Y: 96 });
    });

    it('recomputes sibling label placement on cache hit, handles in-place obstacle mutations, and prunes deleted edges', () => {
        const cache = new DiagramRouteCache();
        const obs: DiagramObstacleRect[] = [
            { ID: 'n1', X: 0, Y: 0, Width: 100, Height: 60 },
            { ID: 'n2', X: 500, Y: 0, Width: 100, Height: 60 },
        ];
        const doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> = {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Nodes: obs.map((o) => ({ ID: o.ID, Kind: 'process', Label: o.ID, Position: { X: o.X, Y: o.Y }, Size: { Width: o.Width, Height: o.Height }, Ports: [] })),
            Edges: [
                { ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Edge One' },
                { ID: 'e2', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Edge Two' },
            ],
        };
        const both = ComputeDiagramRoutes(doc, { Cache: cache, EstimateLabelSize: () => ({ Width: 120, Height: 28 }) });
        expect(Math.abs(both.Get('e1')!.LabelPoint.X - both.Get('e2')!.LabelPoint.X)).toBeGreaterThan(20);

        const onlyE2 = ComputeDiagramRoutes(
            { ...doc, Edges: [doc.Edges[1]!] },
            { Cache: cache, EstimateLabelSize: () => ({ Width: 120, Height: 28 }) },
        );
        expect(cache.Size).toBe(1);
        expect(Math.abs(onlyE2.Get('e2')!.LabelPoint.X - both.Get('e1')!.LabelPoint.X)).toBeLessThan(2);

        // In-place mutation of caller-owned obstacle rect invalidates cached route
        const mutableObs: DiagramObstacleRect[] = [{ ID: 'blocker', X: 220, Y: 200, Width: 80, Height: 60 }];
        const directCache = new DiagramRouteCache();
        directCache.SetObstacles(mutableObs);
        const beforeMove = directCache.GetOrCompute('e-direct', 's', 't', {
            Source: { X: 0, Y: 30 },
            SourceSide: 'right',
            Target: { X: 500, Y: 30 },
            TargetSide: 'left',
        });
        expect(beforeMove.Points).toHaveLength(2);

        mutableObs[0]!.Y = 0;
        directCache.SetObstacles(mutableObs);
        const afterMove = directCache.GetOrCompute('e-direct', 's', 't', {
            Source: { X: 0, Y: 30 },
            SourceSide: 'right',
            Target: { X: 500, Y: 30 },
            TargetSide: 'left',
        });
        expect(afterMove.Degraded).toBe(false);
        expect(polylineHitsBox(afterMove.Points, rectBox(mutableObs[0]!))).toBe(false);

        directCache.PruneEdges(new DiagramIdSet([]));
        expect(directCache.Size).toBe(0);
    });

    it('catches distant pruned obstacles via full-set retry and routes orthogonal waypoints around cards', () => {
        const obstacles: DiagramObstacleRect[] = [
            { ID: 'tall', X: 200, Y: -300, Width: 70, Height: 600 },
            { ID: 'cap', X: 200, Y: -326, Width: 70, Height: 20 },
        ];
        const route = ComputeOrthogonalRoute({
            Source: { X: 0, Y: 0 },
            SourceSide: 'right',
            Target: { X: 500, Y: 0 },
            TargetSide: 'left',
            Obstacles: obstacles,
        });
        expect(route.Degraded).toBe(false);
        expect(polylineHitsBox(route.Points, rectBox(obstacles[0]!))).toBe(false);
        expect(polylineHitsBox(route.Points, rectBox(obstacles[1]!))).toBe(false);

        const wpObstacle: DiagramObstacleRect = { ID: 'mid', X: 200, Y: 0, Width: 100, Height: 100 };
        const wpRoute = ComputeOrthogonalRoute({
            Source: { X: 100, Y: 50 },
            SourceSide: 'right',
            Target: { X: 400, Y: 50 },
            TargetSide: 'left',
            Obstacles: [wpObstacle],
            Waypoints: [{ X: 320, Y: 200 }],
        });
        expect(wpRoute.Degraded).toBe(false);
        expect(polylineHitsBox(wpRoute.Points, rectBox(wpObstacle))).toBe(false);
        expect(wpRoute.Points.some((p) => Math.abs(p.X - 320) < 1 && Math.abs(p.Y - 200) < 1)).toBe(true);
    });

    it('computes exact analytic cubic Bézier extrema in Curved Bounds so arcs are never clipped', () => {
        const curved = ComputeCurvedRoute({
            Source: { X: 50, Y: 0 },
            SourceSide: 'top',
            Target: { X: 450, Y: 100 },
            TargetSide: 'bottom',
            Obstacles: [],
        });
        expect(curved.Bounds.MinY).toBeLessThan(-40);
        expect(curved.Bounds.MaxY).toBeGreaterThan(140);
    });

    it('selects an available spare port when earlier Multiple:false ports are occupied (M5)', () => {
        const doc: Pick<DiagramDocument, 'Nodes' | 'Edges'> = {
            Nodes: [
                {
                    ID: 'src',
                    Kind: 'process',
                    Label: 'Source',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 160, Height: 80 },
                    Ports: [
                        { ID: 'out-1', Direction: 'output', Side: 'right', Multiple: false },
                        { ID: 'out-2', Direction: 'output', Side: 'right', Multiple: false },
                    ],
                },
                {
                    ID: 't1',
                    Kind: 'process',
                    Label: 'T1',
                    Position: { X: 300, Y: 0 },
                    Size: { Width: 160, Height: 80 },
                    Ports: [{ ID: 't1-in', Direction: 'input', Side: 'left', Multiple: false }],
                },
                {
                    ID: 't2',
                    Kind: 'process',
                    Label: 'T2',
                    Position: { X: 300, Y: 140 },
                    Size: { Width: 160, Height: 80 },
                    Ports: [
                        { ID: 't2-in-1', Direction: 'input', Side: 'left', Multiple: false },
                        { ID: 't2-in-2', Direction: 'input', Side: 'left', Multiple: false },
                    ],
                },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 'src', SourcePortID: 'out-1', TargetNodeID: 't1', TargetPortID: 't1-in' },
                { ID: 'e2', SourceNodeID: 't1', TargetNodeID: 't2', TargetPortID: 't2-in-1' },
            ],
        };
        const res = ValidateDiagramConnection(doc, 'src', undefined, 't2', undefined);
        expect(res.Valid).toBe(true);
        expect(res.SourcePort?.ID).toBe('out-2');
        expect(res.TargetPort?.ID).toBe('t2-in-2');
    });

    it('resolves opposite auto target sides facing the source and prioritizes live port sides over stale edge sides (M6, M7)', () => {
        const leftNode: DiagramNode = {
            ID: 'left-bare',
            Kind: 'process',
            Label: 'Left',
            Position: { X: 0, Y: 0 },
            Size: { Width: 100, Height: 80 },
            Ports: [],
        };
        const rightNode: DiagramNode = {
            ID: 'right-bare',
            Kind: 'process',
            Label: 'Right',
            Position: { X: 400, Y: 0 },
            Size: { Width: 100, Height: 80 },
            Ports: [],
        };
        const src = ResolveEdgeEndpointGeometry(
            leftNode,
            { X: 0, Y: 0, Width: 100, Height: 80 },
            undefined,
            'auto',
            'output',
            'horizontal',
            { OppositeRect: { X: 400, Y: 0, Width: 100, Height: 80 } },
        );
        const tgt = ResolveEdgeEndpointGeometry(
            rightNode,
            { X: 400, Y: 0, Width: 100, Height: 80 },
            undefined,
            'auto',
            'input',
            'horizontal',
            { OppositeRect: { X: 0, Y: 0, Width: 100, Height: 80 } },
        );
        expect(src.Side).toBe('right');
        expect(tgt.Side).toBe('left');
        expect(tgt.Point).toEqual({ X: 400, Y: 40 });

        // Live declared concrete port side ('bottom') overrides stale stored SourceSide ('right')
        const vertNode: DiagramNode = {
            ID: 'v1',
            Kind: 'process',
            Label: 'Vert',
            Position: { X: 100, Y: 100 },
            Size: { Width: 160, Height: 80 },
            Ports: [{ ID: 'v1-out', Direction: 'output', Side: 'bottom' }],
        };
        const resolved = ResolveEdgeEndpointGeometry(
            vertNode,
            { X: 100, Y: 100, Width: 160, Height: 80 },
            'v1-out',
            'right',
            'output',
            'vertical',
        );
        expect(resolved.Side).toBe('bottom');
        expect(resolved.Point).toEqual({ X: 180, Y: 180 });
    });

    it('shrinks cached route Bounds when a long label is shortened (M8)', () => {
        const cache = new DiagramRouteCache();
        const baseDoc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> = {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'N1', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                { ID: 'n2', Kind: 'process', Label: 'N2', Position: { X: 200, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'L' }],
        };
        const wide = ComputeDiagramRoutes(baseDoc, {
            Cache: cache,
            EstimateLabelSize: () => ({ Width: 300, Height: 28 }),
        });
        expect(wide.Get('e1')!.Bounds.Width).toBeGreaterThanOrEqual(299);

        const narrow = ComputeDiagramRoutes(
            { ...baseDoc, Edges: [{ ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'OK' }] },
            {
                Cache: cache,
                EstimateLabelSize: () => ({ Width: 36, Height: 24 }),
            },
        );
        expect(narrow.Get('e1')!.Bounds.Width).toBeLessThan(150);
    });

    it('avoids tightly adjacent sibling cards without endpoint IDs and routes clearance-margin waypoints cleanly (M9, M10)', () => {
        // M9: Source=(100,50) facing right with tightly adjacent sibling x=102..202 (no SourceObstacleID supplied)
        const sibling: DiagramObstacleRect = { ID: 'sib', X: 102, Y: 0, Width: 100, Height: 100 };
        const sibRoute = ComputeOrthogonalRoute({
            Source: { X: 100, Y: 50 },
            SourceSide: 'right',
            Target: { X: 500, Y: 50 },
            TargetSide: 'left',
            Obstacles: [sibling],
        });
        expect(sibRoute.Degraded).toBe(false);
        expect(polylineHitsBox(sibRoute.Points, rectBox(sibling))).toBe(false);

        // M10: Waypoint (190,50) lies inside the 16px clearance margin of obstacle (200,0,100,100) but outside the real card
        const obs: DiagramObstacleRect = { ID: 'mid', X: 200, Y: 0, Width: 100, Height: 100 };
        const wpRoute = ComputeOrthogonalRoute({
            Source: { X: 0, Y: 50 },
            SourceSide: 'right',
            Target: { X: 500, Y: 50 },
            TargetSide: 'left',
            Obstacles: [obs],
            Waypoints: [{ X: 190, Y: 50 }],
        });
        expect(wpRoute.Degraded).toBe(false);
        expect(polylineHitsBox(wpRoute.Points, rectBox(obs))).toBe(false);
        expect(wpRoute.Points.some((p) => Math.abs(p.X - 190) < 1 && Math.abs(p.Y - 50) < 1)).toBe(true);
    });

    it('resolves ResolveDiagramPortPoint auto targets toward source, aligns auto-port handles, shortens opposite-card stubs, and clamps rounded elbows outside obstacles (R3-M5..M8)', () => {
        // R3-M5: Target at X=250..350 with source at X=0..100 must land on X=250 (left), NOT X=350 (right)
        const targetPt = ResolveDiagramPortPoint(
            { X: 250, Y: 0, Width: 100, Height: 60 },
            'auto',
            0.5,
            { X: 0, Y: 0, Width: 100, Height: 60 },
            false,
        );
        expect(targetPt).toEqual({ X: 250, Y: 30 });

        // R3-M6: Declared Side:'auto' port stays attached to rendered handle even if edge has a stale explicit side
        const autoPortNode: DiagramNode = {
            ID: 'auto-p',
            Kind: 'process',
            Label: 'Auto',
            Position: { X: 0, Y: 0 },
            Size: { Width: 100, Height: 60 },
            Ports: [{ ID: 'p-out', Direction: 'output', Side: 'auto' }],
        };
        const geom = ResolveEdgeEndpointGeometry(
            autoPortNode,
            { X: 0, Y: 0, Width: 100, Height: 60 },
            'p-out',
            'bottom',
            'output',
            'horizontal',
        );
        expect(geom.Side).toBe('right');
        expect(geom.Point).toEqual({ X: 100, Y: 30 });

        // R3-M7: 10px gap right-to-top connection shortens source stub so wire never enters target card
        const srcCard: DiagramObstacleRect = { ID: 's', X: 0, Y: 0, Width: 100, Height: 100 };
        const tgtCard: DiagramObstacleRect = { ID: 't', X: 110, Y: 0, Width: 100, Height: 100 };
        const tightGapRoute = ComputeOrthogonalRoute({
            Source: { X: 100, Y: 50 },
            SourceSide: 'right',
            Target: { X: 160, Y: 0 },
            TargetSide: 'top',
            SourceObstacleID: 's',
            TargetObstacleID: 't',
            Obstacles: [srcCard, tgtCard],
        });
        expect(tightGapRoute.Degraded).toBe(false);
        expect(polylineHitsBox(tightGapRoute.Points, rectBox(tgtCard))).toBe(false);

        // R3-M8: Rounded SVG elbows around clearance-margin waypoints (250,-1),(301,-1) must NOT clip (200,0,100,100)
        const card: DiagramObstacleRect = { ID: 'c', X: 200, Y: 0, Width: 100, Height: 100 };
        const roundedRoute = ComputeOrthogonalRoute({
            Source: { X: 0, Y: 50 },
            SourceSide: 'right',
            Target: { X: 450, Y: 50 },
            TargetSide: 'left',
            Obstacles: [card],
            Waypoints: [
                { X: 250, Y: -1 },
                { X: 301, Y: -1 },
            ],
        });
        expect(roundedRoute.Degraded).toBe(false);
        // Check every Q quadratic curve segment in PathD stays outside card interior (200..300, 0..100)
        const qMatches = roundedRoute.PathD.matchAll(/L\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Q\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g);
        for (const m of qMatches) {
            const p0 = { X: Number(m[1]), Y: Number(m[2]) };
            const p1 = { X: Number(m[3]), Y: Number(m[4]) };
            const p2 = { X: Number(m[5]), Y: Number(m[6]) };
            for (const t of [0.25, 0.5, 0.75]) {
                const mt = 1 - t;
                const bx = mt * mt * p0.X + 2 * mt * t * p1.X + t * t * p2.X;
                const by = mt * mt * p0.Y + 2 * mt * t * p1.Y + t * t * p2.Y;
                const inside = bx > 200.1 && bx < 299.9 && by > 0.1 && by < 99.9;
                expect(inside).toBe(false);
            }
        }
    });

    it('separates sibling labels on uncached parallel curved and straight edges and matches cached placement (F-2)', () => {
        const rectsDisjoint = (a: DiagramRect, b: DiagramRect): boolean =>
            a.X + a.Width <= b.X || b.X + b.Width <= a.X || a.Y + a.Height <= b.Y || b.Y + b.Height <= a.Y;

        for (const routing of ['curved', 'straight'] as const) {
            const doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: `parallel-labels-${routing}`,
                Title: `Parallel ${routing} labels`,
                Direction: 'horizontal',
                DefaultRouting: routing,
                Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [
                    { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                    { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Decide', Position: { X: 600, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                ],
                Edges: [
                    { ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Approve', Routing: routing },
                    { ID: 'e2', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Reject', Routing: routing },
                    { ID: 'e3', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Escalate', Routing: routing },
                ],
            };

            const estimateLabelSize = (lbl: string) => ({ Width: Math.max(40, lbl.length * 7 + 12), Height: 22 });
            const uncached = ComputeDiagramRoutes(doc, { EstimateLabelSize: estimateLabelSize });
            const cached = ComputeDiagramRoutes(doc, { Cache: new DiagramRouteCache(), EstimateLabelSize: estimateLabelSize });

            const uncachedRoutes = ['e1', 'e2', 'e3'].map((id) => uncached.Get(id)!);
            const cachedRoutes = ['e1', 'e2', 'e3'].map((id) => cached.Get(id)!);

            // Uncached parallel edges must receive distinct, non-overlapping label positions
            const distinctXs = new Set(uncachedRoutes.map((r) => r.LabelPoint.X));
            expect(distinctXs.size).toBe(3);
            for (let i = 0; i < uncachedRoutes.length; i++) {
                expect(uncachedRoutes[i]!.LabelOverlapsObstacle).toBe(false);
                // Cached and uncached label placement must agree identically
                expect(uncachedRoutes[i]!.LabelPoint).toEqual(cachedRoutes[i]!.LabelPoint);
                expect(uncachedRoutes[i]!.LabelRect).toEqual(cachedRoutes[i]!.LabelRect);
                for (let j = i + 1; j < uncachedRoutes.length; j++) {
                    expect(rectsDisjoint(uncachedRoutes[i]!.LabelRect, uncachedRoutes[j]!.LabelRect)).toBe(true);
                }
            }

            // BuildDiagramScene and ExportDiagramToSvg must also keep sibling labels separated
            const scene = BuildDiagramScene(doc);
            const sceneBoxes = scene.Edges.map((e) => e.LabelBounds!);
            expect(sceneBoxes).toHaveLength(3);
            for (let i = 0; i < sceneBoxes.length; i++) {
                for (let j = i + 1; j < sceneBoxes.length; j++) {
                    expect(rectsDisjoint(sceneBoxes[i]!, sceneBoxes[j]!)).toBe(true);
                }
            }

            const svg = ExportDiagramToSvg(doc, { UseSemanticTokens: false });
            const labelCoords = ['Approve', 'Reject', 'Escalate'].map((word) => {
                const match = svg.match(new RegExp(`<text[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*>${word}</text>`));
                expect(match).not.toBeNull();
                return `${match![1]},${match![2]}`;
            });
            expect(new Set(labelCoords).size).toBe(3);
        }
    });
});
