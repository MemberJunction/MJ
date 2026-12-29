import { describe, expect, it } from 'vitest';
import {
    BuildGroupHeaderObstacleRects,
    ComputeDiagramRoutes,
    ComputeOrthogonalRoute,
    DiagramIdSet,
    DiagramObstacleSpatialIndex,
    DiagramRouteCache,
    ExportDiagramToSvg,
    SegmentIntersectsRect,
    type DiagramDocument,
    type DiagramGroup,
    type DiagramInflatedBox,
    type DiagramNode,
    type DiagramObstacleRect,
    type DiagramPoint,
} from '../index.js';

function toBox(r: DiagramObstacleRect): DiagramInflatedBox {
    return { Left: r.X, Right: r.X + r.Width, Top: r.Y, Bottom: r.Y + r.Height };
}

function hitsAny(points: readonly DiagramPoint[], rects: readonly DiagramObstacleRect[]): boolean {
    for (let i = 0; i < points.length - 1; i++) {
        for (const r of rects) {
            if (SegmentIntersectsRect(points[i]!, points[i + 1]!, toBox(r))) {
                return true;
            }
        }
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

describe('ERD Corridor-Indexed Routing & Cardinality (PR2-S02)', () => {
    it('indexes cards and oversized schema headers with zero false negatives in collision verification', () => {
        const wideHeader: DiagramObstacleRect = {
            ID: 'header:icf_membership',
            Kind: 'header',
            X: 0,
            Y: 0,
            Width: 8000,
            Height: 40,
        };
        const cards: DiagramObstacleRect[] = [
            { ID: 'icf-members', Kind: 'card', X: 40, Y: 80, Width: 220, Height: 120 },
            { ID: 'icf-entries', Kind: 'card', X: 360, Y: 80, Width: 220, Height: 120 },
        ];
        const index = new DiagramObstacleSpatialIndex([...cards, wideHeader]);
        expect(index.Count).toBe(3);
        expect(index.HeaderCount).toBe(1);

        // A vertical line crossing the wide header at X=4000 must be caught despite oversized bucket
        expect(index.CountRealCollisions([{ X: 4000, Y: -20 }, { X: 4000, Y: 100 }])).toBe(1);
        expect(index.CountRealCollisions([{ X: 4000, Y: 60 }, { X: 4000, Y: 200 }])).toBe(0);

        const tightCorridor = index.QuerySegmentCorridor(
            [{ X: 260, Y: 120 }, { X: 360, Y: 120 }],
            60,
            ['icf-members', 'icf-entries'],
        );
        expect(tightCorridor.Obstacles.some((o) => o.ID === 'icf-members')).toBe(true);
        expect(tightCorridor.Obstacles.some((o) => o.ID === 'icf-entries')).toBe(true);
        expect(tightCorridor.Obstacles.some((o) => o.ID === 'header:icf_membership')).toBe(false);

        const headerCorridor = index.QuerySegmentCorridor(
            [{ X: 260, Y: 120 }, { X: 360, Y: 120 }],
            85,
            ['icf-members', 'icf-entries'],
        );
        expect(headerCorridor.Obstacles.some((o) => o.ID === 'header:icf_membership')).toBe(true);
    });

    it('never routes through SQL schema headers even when a table card sits directly beneath the header', () => {
        const schemaHeader: DiagramObstacleRect = {
            ID: 'header:icf_competitions',
            Kind: 'header',
            X: 20,
            Y: 40,
            Width: 680,
            Height: 42,
        };
        const srcCard: DiagramObstacleRect = { ID: 'tbl-a', Kind: 'card', X: 48, Y: 96, Width: 220, Height: 120 };
        const midCard: DiagramObstacleRect = { ID: 'tbl-b', Kind: 'card', X: 316, Y: 96, Width: 220, Height: 120 };
        const tgtCard: DiagramObstacleRect = { ID: 'tbl-c', Kind: 'card', X: 584, Y: 96, Width: 220, Height: 120 };

        const route = ComputeOrthogonalRoute({
            Source: { X: 268, Y: 140 },
            SourceSide: 'right',
            Target: { X: 584, Y: 118 },
            TargetSide: 'left',
            Obstacles: [srcCard, midCard, tgtCard],
            HeaderObstacles: [schemaHeader],
            SourceObstacleID: 'tbl-a',
            TargetObstacleID: 'tbl-c',
            PinnedRowYs: [140, 118],
            StartMarker: 'one-or-many',
            EndMarker: 'one',
            SourceCardinality: 'one-or-many',
            TargetCardinality: 'one',
        });

        assertOrthogonal(route.Points);
        expect(route.Degraded).toBe(false);
        expect(hitsAny(route.Points, [srcCard, midCard, tgtCard, schemaHeader])).toBe(false);
        expect(route.SourceCardinality).toBe('one-or-many');
        expect(route.TargetCardinality).toBe('one');
        expect(route.StartMarker).toBe('one-or-many');
        expect(route.EndMarker).toBe('one');
        // Row pin kept horizontal exit stub straight from the FK row
        expect(route.Points[0]).toEqual({ X: 268, Y: 140 });
        expect(route.SecondPoint.Y).toBe(140);
        expect(route.SecondPoint.X - route.Points[0]!.X).toBeGreaterThanOrEqual(18);
    });

    it('routes self-referencing FK loopbacks around the card without hitting the card or schema header above it', () => {
        const header: DiagramObstacleRect = {
            ID: 'header:icf_committees',
            Kind: 'header',
            X: 20,
            Y: 40,
            Width: 320,
            Height: 40,
        };
        const selfCard: DiagramObstacleRect = {
            ID: 'icf-committee',
            Kind: 'card',
            X: 48,
            Y: 96,
            Width: 220,
            Height: 110,
        };

        const route = ComputeOrthogonalRoute({
            Source: { X: 268, Y: 158 },
            SourceSide: 'right',
            Target: { X: 268, Y: 136 },
            TargetSide: 'right',
            Obstacles: [selfCard],
            HeaderObstacles: [header],
            SourceObstacleID: 'icf-committee',
            TargetObstacleID: 'icf-committee',
            PinnedRowYs: [158, 136],
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'zero-or-one',
        });

        assertOrthogonal(route.Points);
        expect(route.Points.length).toBeGreaterThanOrEqual(4);
        expect(route.Degraded).toBe(false);
        expect(hitsAny(route.Points, [selfCard, header])).toBe(false);
        expect(route.SourceCardinality).toBe('zero-or-many');
        expect(route.TargetCardinality).toBe('zero-or-one');
    });

    it('separates multiple parallel foreign keys and avoids group headers via ComputeDiagramRoutes', () => {
        const group: DiagramGroup = {
            ID: 'grp-icf',
            Kind: 'group',
            Label: 'icf_competitions',
            Position: { X: 20, Y: 20 },
            Size: { Width: 620, Height: 260 },
            HeaderHeight: 40,
        };
        const nodes: DiagramNode[] = [
            {
                ID: 'entries',
                Kind: 'table',
                Label: 'ICF Cup Entries',
                GroupID: 'grp-icf',
                Position: { X: 48, Y: 84 },
                Size: { Width: 220, Height: 140 },
                Ports: [
                    { ID: 'entries-pk', Direction: 'input', Side: 'left', OffsetRatio: 0.35 },
                    { ID: 'entries-fk-1', Direction: 'output', Side: 'right', OffsetRatio: 0.52 },
                    { ID: 'entries-fk-2', Direction: 'output', Side: 'right', OffsetRatio: 0.72 },
                ],
            },
            {
                ID: 'members',
                Kind: 'table',
                Label: 'ICF Member Profiles',
                GroupID: 'grp-icf',
                Position: { X: 380, Y: 84 },
                Size: { Width: 220, Height: 120 },
                Ports: [{ ID: 'members-pk', Direction: 'input', Side: 'left', OffsetRatio: 0.4 }],
            },
        ];
        const doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting' | 'Groups'> = {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Groups: [group],
            Nodes: nodes,
            Edges: [
                {
                    ID: 'fk-producer',
                    SourceNodeID: 'entries',
                    SourcePortID: 'entries-fk-1',
                    TargetNodeID: 'members',
                    TargetPortID: 'members-pk',
                    Label: 'ProducerMemberID',
                    SourceCardinality: 'one-or-many',
                    TargetCardinality: 'one',
                },
                {
                    ID: 'fk-steward',
                    SourceNodeID: 'entries',
                    SourcePortID: 'entries-fk-2',
                    TargetNodeID: 'members',
                    TargetPortID: 'members-pk',
                    Label: 'StewardMemberID',
                    SourceCardinality: 'zero-or-many',
                    TargetCardinality: 'zero-or-one',
                },
            ],
        };

        const headerRects = BuildGroupHeaderObstacleRects([group]);
        const cache = new DiagramRouteCache();
        const routes = ComputeDiagramRoutes(doc, {
            Cache: cache,
            IncludeGroupHeaderObstacles: true,
            EstimateLabelSize: (lbl) => ({ Width: (lbl?.length ?? 0) * 6.5 + 16, Height: 22 }),
        });

        const r1 = routes.Get('fk-producer')!;
        const r2 = routes.Get('fk-steward')!;
        expect(r1.Degraded).toBe(false);
        expect(r2.Degraded).toBe(false);
        expect(r1.PathD).not.toBe(r2.PathD);
        expect(r1.SourceCardinality).toBe('one-or-many');
        expect(r2.SourceCardinality).toBe('zero-or-many');
        expect(hitsAny(r1.Points, headerRects)).toBe(false);
        expect(hitsAny(r2.Points, headerRects)).toBe(false);

        // Expanding 'entries' height invalidates its incident edges in DiagramRouteCache
        const expandedNodes = nodes.map((n) => (n.ID === 'entries' ? { ...n, Size: { Width: 220, Height: 260 } } : n));
        const afterExpand = ComputeDiagramRoutes(
            { ...doc, Nodes: expandedNodes },
            { Cache: cache, IncludeGroupHeaderObstacles: true },
        );
        expect(afterExpand.Get('fk-producer')!.Points[0]!.Y).not.toBe(r1.Points[0]!.Y);
        expect(afterExpand.Get('fk-producer')!.Degraded).toBe(false);
    });

    it('widens corridor once on distant obstruction and reports fallback and label overlap separately', () => {
        const obstacles: DiagramObstacleRect[] = [];
        for (let i = 0; i < 80; i++) {
            obstacles.push({ ID: `pad-${i}`, Kind: 'card', X: 2000 + (i % 10) * 260, Y: Math.floor(i / 10) * 140, Width: 200, Height: 80 });
        }
        // Tall blocker spanning far past tight corridor margin (84/140px)
        const tallBlocker: DiagramObstacleRect = { ID: 'tall', Kind: 'card', X: 220, Y: -220, Width: 80, Height: 480 };
        const distantCap: DiagramObstacleRect = { ID: 'cap', Kind: 'card', X: 220, Y: -256, Width: 80, Height: 26 };
        obstacles.push(tallBlocker, distantCap);

        const route = ComputeOrthogonalRoute({
            Source: { X: 100, Y: 20 },
            SourceSide: 'right',
            Target: { X: 460, Y: 20 },
            TargetSide: 'left',
            Obstacles: obstacles,
            LabelWidth: 110,
            LabelHeight: 24,
        });

        assertOrthogonal(route.Points);
        expect(route.Degraded).toBe(false);
        expect(hitsAny(route.Points, [tallBlocker, distantCap])).toBe(false);
        expect(typeof route.UsedFallback).toBe('boolean');
        expect(typeof route.LabelOverlapsObstacle).toBe('boolean');
    });

    it('honors SQL schema header obstacles by default during ComputeDiagramRoutes and ExportDiagramToSvg (F-6)', () => {
        const groups: DiagramGroup[] = [
            { ID: 'schema:icf_a', Kind: 'group', Label: 'icf_a', Position: { X: 20, Y: 20 }, Size: { Width: 300, Height: 260 }, HeaderHeight: 40 },
            { ID: 'schema:icf_b', Kind: 'group', Label: 'icf_b', Position: { X: 380, Y: 20 }, Size: { Width: 300, Height: 260 }, HeaderHeight: 40 },
            { ID: 'schema:icf_c', Kind: 'group', Label: 'icf_c', Position: { X: 740, Y: 20 }, Size: { Width: 300, Height: 260 }, HeaderHeight: 40 },
        ];
        const nodes: DiagramNode[] = [
            {
                ID: 'tbl-a1', Kind: 'table', Label: 'Members', GroupID: 'schema:icf_a',
                Position: { X: 60, Y: 80 }, Size: { Width: 220, Height: 140 },
                Ports: [{ ID: 'a1-out', Direction: 'output', Side: 'right', OffsetRatio: 0.25 }],
            },
            {
                ID: 'tbl-b1', Kind: 'table', Label: 'Blocker', GroupID: 'schema:icf_b',
                Position: { X: 420, Y: 80 }, Size: { Width: 220, Height: 140 },
                Ports: [],
            },
            {
                ID: 'tbl-c1', Kind: 'table', Label: 'Reviews', GroupID: 'schema:icf_c',
                Position: { X: 780, Y: 80 }, Size: { Width: 220, Height: 140 },
                Ports: [{ ID: 'c1-in', Direction: 'input', Side: 'left', OffsetRatio: 0.25 }],
            },
        ];
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'erd-hdr-export-test',
            Title: 'ICF Header Exclusion Test',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Groups: groups,
            Nodes: nodes,
            Edges: [
                {
                    ID: 'e-ac',
                    SourceNodeID: 'tbl-a1',
                    SourcePortID: 'a1-out',
                    TargetNodeID: 'tbl-c1',
                    TargetPortID: 'c1-in',
                    Label: 'MemberID',
                    Routing: 'orthogonal',
                },
            ],
            SemanticModel: {
                Kind: 'er',
                Entities: {
                    'tbl-a1': [{ Name: 'ID', Type: 'uniqueidentifier', PK: true }],
                    'tbl-b1': [{ Name: 'ID', Type: 'uniqueidentifier', PK: true }],
                    'tbl-c1': [{ Name: 'ID', Type: 'uniqueidentifier', PK: true }, { Name: 'MemberID', Type: 'uniqueidentifier', FK: true }],
                },
            },
        };

        // Calling ComputeDiagramRoutes WITHOUT explicit HeaderObstacles or IncludeGroupHeaderObstacles (as ExportDiagramToSvg does)
        const exportedRoutes = ComputeDiagramRoutes(doc);
        const headerRects = BuildGroupHeaderObstacleRects(groups);
        const route = exportedRoutes.Get('e-ac')!;
        expect(route).toBeDefined();
        expect(route.Degraded).toBe(false);
        expect(hitsAny(route.Points, headerRects)).toBe(false);

        // ExportDiagramToSvg emits the same header-avoiding path
        const svg = ExportDiagramToSvg(doc, { UseSemanticTokens: false });
        expect(svg).toContain(route.PathD);
    });

    it('strictly honors OnlyEdgeIDs without re-caching evicted edges outside the batch (F-1)', () => {
        const cache = new DiagramRouteCache();
        const baseNodes: DiagramNode[] = [
            { ID: 'n1', Kind: 'table', Label: 'Hub', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 80 }, Ports: [] },
            { ID: 'n2', Kind: 'table', Label: 'Left', Position: { X: 260, Y: 0 }, Size: { Width: 120, Height: 80 }, Ports: [] },
            { ID: 'n3', Kind: 'table', Label: 'Right', Position: { X: 260, Y: 220 }, Size: { Width: 120, Height: 80 }, Ports: [] },
        ];
        const baseDoc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> = {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Nodes: baseNodes,
            Edges: [
                { ID: 'e-incident', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'HubRef' },
                { ID: 'e-other', SourceNodeID: 'n2', TargetNodeID: 'n3', Label: 'OtherRef' },
            ],
        };
        ComputeDiagramRoutes(baseDoc, { Cache: cache });
        expect(cache.HasCachedEdge('e-incident')).toBe(true);
        expect(cache.HasCachedEdge('e-other')).toBe(true);

        // Move n1 across e-other's vertical path so SetObstacles evicts both edges
        const movedNodes = baseNodes.map((n) => (n.ID === 'n1' ? { ...n, Position: { X: 260, Y: 100 } } : n));
        const evicted = cache.SetObstacles(
            movedNodes.map((n) => ({ ID: n.ID, Kind: 'card', X: n.Position.X, Y: n.Position.Y, Width: n.Size.Width, Height: n.Size.Height })),
        );
        expect(evicted.Has('e-incident')).toBe(true);
        expect(evicted.Has('e-other')).toBe(true);
        expect(cache.HasCachedEdge('e-other')).toBe(false);

        // Incremental pass routing ONLY e-incident must NOT silently compute/re-cache e-other
        const partial = ComputeDiagramRoutes(
            { ...baseDoc, Nodes: movedNodes },
            { Cache: cache, OnlyEdgeIDs: new DiagramIdSet(['e-incident']) },
        );
        expect(partial.Has('e-incident')).toBe(true);
        expect(partial.Has('e-other')).toBe(false);
        expect(cache.HasCachedEdge('e-other')).toBe(false);
    });

    it('keeps orthogonal edge labels clear of terminal cardinality marker stubs and flags cramped labels (F-4)', () => {
        const srcCard: DiagramObstacleRect = { ID: 'src', Kind: 'card', X: 0, Y: 40, Width: 220, Height: 120 };
        const tgtCard: DiagramObstacleRect = { ID: 'tgt', Kind: 'card', X: 356, Y: 40, Width: 220, Height: 120 };

        // 136px gap between cards: 18px start marker stub (220..238) and 18px end marker stub (338..356)
        // A 76px label fits cleanly between 238 and 338 without touching either marker stub
        const mediumRoute = ComputeOrthogonalRoute({
            Source: { X: 220, Y: 100 },
            SourceSide: 'right',
            Target: { X: 356, Y: 100 },
            TargetSide: 'left',
            Obstacles: [srcCard, tgtCard],
            SourceObstacleID: 'src',
            TargetObstacleID: 'tgt',
            StartMarker: 'zero-or-many',
            EndMarker: 'zero-or-one',
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'zero-or-one',
            LabelWidth: 76,
            LabelHeight: 18,
        });
        expect(mediumRoute.LabelOverlapsObstacle).toBe(false);
        expect(mediumRoute.LabelRect.X).toBeGreaterThanOrEqual(220 + 18);
        expect(mediumRoute.LabelRect.X + mediumRoute.LabelRect.Width).toBeLessThanOrEqual(356 - 18);

        // A 116px label fits between cards (136px) ONLY by overlapping the 18px terminal marker stubs -> must flag overlap!
        const stubOverlapRoute = ComputeOrthogonalRoute({
            Source: { X: 220, Y: 100 },
            SourceSide: 'right',
            Target: { X: 356, Y: 100 },
            TargetSide: 'left',
            Obstacles: [srcCard, tgtCard],
            SourceObstacleID: 'src',
            TargetObstacleID: 'tgt',
            StartMarker: 'zero-or-many',
            EndMarker: 'zero-or-one',
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'zero-or-one',
            LabelWidth: 116,
            LabelHeight: 18,
        });
        expect(stubOverlapRoute.LabelOverlapsObstacle).toBe(true);

        // Cached routing must agree with uncached routing on terminal marker stub overlap
        const cache = new DiagramRouteCache();
        const doc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> = {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Nodes: [
                { ID: 'src', Kind: 'table', Label: 'Src', Position: { X: 0, Y: 40 }, Size: { Width: 220, Height: 120 }, Ports: [{ ID: 'src:r', Direction: 'output', Side: 'right', OffsetRatio: 0.5 }] },
                { ID: 'tgt', Kind: 'table', Label: 'Tgt', Position: { X: 356, Y: 40 }, Size: { Width: 220, Height: 120 }, Ports: [{ ID: 'tgt:l', Direction: 'input', Side: 'left', OffsetRatio: 0.5 }] },
            ],
            Edges: [
                {
                    ID: 'e-stub',
                    SourceNodeID: 'src',
                    SourcePortID: 'src:r',
                    TargetNodeID: 'tgt',
                    TargetPortID: 'tgt:l',
                    Label: 'ChapterOrganizationID',
                    StartMarker: 'zero-or-many',
                    EndMarker: 'zero-or-one',
                    SourceCardinality: 'zero-or-many',
                    TargetCardinality: 'zero-or-one',
                },
            ],
        };
        const cachedRoute = ComputeDiagramRoutes(doc, {
            Cache: cache,
            EstimateLabelSize: () => ({ Width: 116, Height: 18 }),
        }).Get('e-stub')!;
        expect(cachedRoute.LabelOverlapsObstacle).toBe(true);
    });
});
