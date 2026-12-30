import { describe, expect, it } from 'vitest';
import {
    BuildGroupHeaderObstacleRects,
    ComputeDiagramRoutes,
    DiagramObstacleSpatialIndex,
    DiagramRouteCache,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramNode,
    type DiagramObstacleRect,
} from '../index.js';

/**
 * PR2-S02 / §6.8 Density & Reliability Acceptance Benchmark:
 * 1,000 fictional ICF tables across 10 SQL schemas (100 tables/schema, 12 rows/table),
 * 1,500 FK links (1,200 local, 200 cross-schema, 50 parallel, 50 self-links),
 * tested in BOTH compact and expanded card states with ALL links routed (including offscreen).
 *
 * Asserts:
 *  - Degraded / total <= 2% (at most 30 degraded routes out of 1,500)
 *  - Zero non-endpoint card or SQL schema header intersections on every non-degraded route
 *  - Zero missing ports / unrouted edges
 *  - All 50 self-links form valid orthogonal loopbacks
 *  - Label overlap rate diagnosed separately from Degraded
 */

const SCHEMA_NAMES = [
    'icf_membership',
    'icf_competitions',
    'icf_standards',
    'icf_committees',
    'icf_awards',
    'icf_education',
    'icf_certification',
    'icf_finance',
    'icf_events',
    'icf_governance',
] as const;

const TABLES_PER_SCHEMA = 100;
const ROWS_PER_TABLE = 12;
const COLS_PER_SCHEMA = 8;
const CARD_WIDTH_PX = 220;
const HEADER_HEIGHT_PX = 36;
const FIELD_ROW_HEIGHT_PX = 22;
const COMPACT_VISIBLE_ROWS = 3;
const NODE_GAP_X_PX = 48;
const NODE_GAP_Y_PX = 32;
const BAND_PAD_X_PX = 28;
const BAND_HEADER_HEIGHT_PX = 48;
const BAND_PAD_BOTTOM_PX = 28;
const SCHEMA_GAP_X_PX = 84;
const CANVAS_PAD_PX = 40;
const MAX_DEGRADED_RATE = 0.02; // §6.8: Degraded / total <= 2% (at most 30 of 1,500)
const MAX_FALLBACK_RATE = 0.02; // Bounded fallback ceiling: at most 2% of 1,500 links may fall back to highway routing
const MAX_LABEL_OVERLAP_RATE = 0.25; // Tight real-obstacle + sibling label overlap ceiling on dense 48px-gutter 1,000-table grid
const MAX_COLD_ROUTE_MS = 4_000; // Cold 1,000-table / 1,500-link routing wall-clock budget (M4 Max measured ~270-360ms)
const MAX_INCREMENTAL_DRAG_MEDIAN_MS = process.env.CI ? 64 : 32; // §6.8: 32ms local frame budget (64ms headroom on shared CI runners)
const MIN_CACHE_RETENTION_RATIO = 0.9; // Expanding one table card must retain >90% of warm cached routes

interface ErdDensityFixture {
    Document: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting' | 'Groups'>;
    HeaderRects: DiagramObstacleRect[];
    SelfEdgeIds: string[];
    ParallelEdgeIds: string[];
}

function deterministicRand(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (1664525 * state + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

function buildThousandTableErdFixture(expanded: boolean): ErdDensityFixture {
    const rand = deterministicRand(20261229);
    const visibleRows = expanded ? ROWS_PER_TABLE : COMPACT_VISIBLE_ROWS;
    const cardHeight = HEADER_HEIGHT_PX + visibleRows * FIELD_ROW_HEIGHT_PX + 12;

    const nodes: DiagramNode[] = [];
    const groups: DiagramGroup[] = [];
    const tableIdsBySchema: string[][] = [];

    let curX = CANVAS_PAD_PX;
    let maxBandHeight = 0;

    for (let s = 0; s < SCHEMA_NAMES.length; s++) {
        const schema = SCHEMA_NAMES[s]!;
        const bandWidth = BAND_PAD_X_PX * 2 + COLS_PER_SCHEMA * CARD_WIDTH_PX + (COLS_PER_SCHEMA - 1) * NODE_GAP_X_PX;
        const rowsInCol = Math.ceil(TABLES_PER_SCHEMA / COLS_PER_SCHEMA);
        const bandHeight = BAND_HEADER_HEIGHT_PX + rowsInCol * cardHeight + (rowsInCol - 1) * NODE_GAP_Y_PX + BAND_PAD_BOTTOM_PX;
        maxBandHeight = Math.max(maxBandHeight, bandHeight);

        const groupId = `schema-${schema}`;
        groups.push({
            ID: groupId,
            Kind: 'group',
            Label: schema,
            Position: { X: curX, Y: CANVAS_PAD_PX },
            Size: { Width: bandWidth, Height: bandHeight },
            HeaderHeight: BAND_HEADER_HEIGHT_PX - 8,
        });

        const schemaIds: string[] = [];
        for (let t = 0; t < TABLES_PER_SCHEMA; t++) {
            const col = t % COLS_PER_SCHEMA;
            const row = Math.floor(t / COLS_PER_SCHEMA);
            const id = `${schema}-tbl-${String(t).padStart(3, '0')}`;
            schemaIds.push(id);
            const x = curX + BAND_PAD_X_PX + col * (CARD_WIDTH_PX + NODE_GAP_X_PX);
            const y = CANVAS_PAD_PX + BAND_HEADER_HEIGHT_PX + row * (cardHeight + NODE_GAP_Y_PX);

            const pkRatio = (HEADER_HEIGHT_PX + FIELD_ROW_HEIGHT_PX * 0.5) / cardHeight;
            const fk1Ratio = (HEADER_HEIGHT_PX + FIELD_ROW_HEIGHT_PX * 1.5) / cardHeight;
            const fk2Ratio = (HEADER_HEIGHT_PX + FIELD_ROW_HEIGHT_PX * 2.5) / cardHeight;

            nodes.push({
                ID: id,
                Kind: 'table',
                Label: `ICF_${schema}_${t}`,
                GroupID: groupId,
                Position: { X: x, Y: y },
                Size: { Width: CARD_WIDTH_PX, Height: cardHeight },
                Ports: [
                    { ID: `${id}:pk-l`, Direction: 'input', Side: 'left', OffsetRatio: pkRatio },
                    { ID: `${id}:pk-r`, Direction: 'input', Side: 'right', OffsetRatio: pkRatio },
                    { ID: `${id}:fk1-r`, Direction: 'output', Side: 'right', OffsetRatio: fk1Ratio },
                    { ID: `${id}:fk1-l`, Direction: 'output', Side: 'left', OffsetRatio: fk1Ratio },
                    { ID: `${id}:fk2-r`, Direction: 'output', Side: 'right', OffsetRatio: fk2Ratio },
                ],
            });
        }

        tableIdsBySchema.push(schemaIds);
        curX += bandWidth + SCHEMA_GAP_X_PX;
    }

    for (const g of groups) {
        g.Size.Height = maxBandHeight;
    }

    const nodeById = new Map<string, DiagramNode>();
    for (const n of nodes) nodeById.set(n.ID, n);

    const edges: DiagramEdge[] = [];
    const selfEdgeIds: string[] = [];
    const parallelEdgeIds: string[] = [];

    const makeEdge = (idx: number, srcId: string, tgtId: string, portSlot: 1 | 2, label: string): DiagramEdge => {
        const src = nodeById.get(srcId)!;
        const tgt = nodeById.get(tgtId)!;
        const isSelf = srcId === tgtId;
        const goingRight = isSelf ? true : tgt.Position.X >= src.Position.X;
        const srcPort = isSelf
            ? `${srcId}:fk1-r`
            : portSlot === 2
              ? `${srcId}:fk2-r`
              : goingRight
                ? `${srcId}:fk1-r`
                : `${srcId}:fk1-l`;
        const tgtPort = isSelf ? `${tgtId}:pk-r` : goingRight ? `${tgtId}:pk-l` : `${tgtId}:pk-r`;
        return {
            ID: `edge-${idx}`,
            SourceNodeID: srcId,
            SourcePortID: srcPort,
            TargetNodeID: tgtId,
            TargetPortID: tgtPort,
            Label: label,
            SourceCardinality: idx % 3 === 0 ? 'zero-or-many' : 'one-or-many',
            TargetCardinality: idx % 2 === 0 ? 'one' : 'zero-or-one',
        };
    };

    let edgeSeq = 0;

    // 1. 1,200 local intra-schema links (120 per schema)
    for (let s = 0; s < SCHEMA_NAMES.length; s++) {
        const ids = tableIdsBySchema[s]!;
        for (let i = 0; i < 120; i++) {
            const srcIdx = i % TABLES_PER_SCHEMA;
            const offset = 1 + Math.floor(rand() * 14);
            const tgtIdx = (srcIdx + offset) % TABLES_PER_SCHEMA;
            edges.push(makeEdge(edgeSeq++, ids[srcIdx]!, ids[tgtIdx]!, 1, `LocalFK_${i}`));
        }
    }

    // 2. 200 cross-schema links (20 per schema pair)
    for (let i = 0; i < 200; i++) {
        const sA = i % SCHEMA_NAMES.length;
        const sB = (sA + 1 + (i % (SCHEMA_NAMES.length - 1))) % SCHEMA_NAMES.length;
        const srcId = tableIdsBySchema[sA]![(i * 7) % TABLES_PER_SCHEMA]!;
        const tgtId = tableIdsBySchema[sB]![(i * 11) % TABLES_PER_SCHEMA]!;
        edges.push(makeEdge(edgeSeq++, srcId, tgtId, 1, `CrossFK_${i}`));
    }

    // 3. 50 parallel links (second FK between existing connected pairs)
    for (let i = 0; i < 50; i++) {
        const s = i % SCHEMA_NAMES.length;
        const ids = tableIdsBySchema[s]!;
        const srcIdx = (i * 3) % (TABLES_PER_SCHEMA - 1);
        const tgtIdx = srcIdx + 1;
        const edge = makeEdge(edgeSeq++, ids[srcIdx]!, ids[tgtIdx]!, 2, `ParallelFK_${i}`);
        edges.push(edge);
        parallelEdgeIds.push(edge.ID);
    }

    // 4. 50 self-links (5 per schema)
    for (let i = 0; i < 50; i++) {
        const s = i % SCHEMA_NAMES.length;
        const ids = tableIdsBySchema[s]!;
        const tblIdx = (i * 5) % TABLES_PER_SCHEMA;
        const edge = makeEdge(edgeSeq++, ids[tblIdx]!, ids[tblIdx]!, 1, `ParentRef_${i}`);
        edges.push(edge);
        selfEdgeIds.push(edge.ID);
    }

    return {
        Document: {
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Groups: groups,
            Nodes: nodes,
            Edges: edges,
        },
        HeaderRects: BuildGroupHeaderObstacleRects(groups),
        SelfEdgeIds: selfEdgeIds,
        ParallelEdgeIds: parallelEdgeIds,
    };
}

describe('ERD 1,000-Table Corridor Routing Density Benchmark (§6.8)', () => {
    for (const mode of ['compact', 'expanded'] as const) {
        it(`routes 1,000 tables / 10 schemas / 1,500 links in ${mode} state within <= 2% Degraded budget and zero unchecked crossings`, () => {
            const fixture = buildThousandTableErdFixture(mode === 'expanded');
            const { Document: doc, HeaderRects: headerRects, SelfEdgeIds: selfIds } = fixture;
            expect(doc.Nodes).toHaveLength(1000);
            expect(doc.Groups).toHaveLength(10);
            expect(doc.Edges).toHaveLength(1500);

            const cache = new DiagramRouteCache();
            const t0 = performance.now();
            const routes = ComputeDiagramRoutes(doc, {
                Cache: cache,
                IncludeGroupHeaderObstacles: true,
                EstimateLabelSize: (lbl) => ({ Width: (lbl?.length ?? 0) * 6.5 + 12, Height: 20 }),
            });
            const elapsedMs = performance.now() - t0;

            expect(routes.Size).toBe(1500);

            // Independent full obstacle spatial index containing ALL 1,000 cards + 10 schema headers
            const allObstacles: DiagramObstacleRect[] = [
                ...doc.Nodes.map((n) => ({
                    ID: n.ID,
                    Kind: 'card' as const,
                    X: n.Position.X,
                    Y: n.Position.Y,
                    Width: n.Size.Width,
                    Height: n.Size.Height,
                })),
                ...headerRects,
            ];
            const verifier = new DiagramObstacleSpatialIndex(allObstacles);

            let degradedCount = 0;
            let fallbackCount = 0;
            let labelOverlapCount = 0;
            let uncheckedCrossings = 0;

            for (const edge of doc.Edges) {
                const route = routes.Get(edge.ID);
                expect(route).toBeDefined();
                if (!route) continue;
                expect(route.Points.length).toBeGreaterThanOrEqual(2);
                expect(route.PathD.startsWith('M ')).toBe(true);
                expect(route.PathD.includes('NaN')).toBe(false);

                const realHits = verifier.CountRealCollisions(route.Points);
                if (route.Degraded) {
                    degradedCount++;
                } else if (realHits > 0) {
                    uncheckedCrossings++;
                }
                if (route.UsedFallback) fallbackCount++;
                if (route.LabelOverlapsObstacle) labelOverlapCount++;
            }

            // Every self-link forms an orthogonal loopback with zero obstacle crossings
            for (const selfId of selfIds) {
                const r = routes.Get(selfId)!;
                expect(r.Points.length).toBeGreaterThanOrEqual(4);
                expect(r.Degraded).toBe(false);
                expect(verifier.CountRealCollisions(r.Points)).toBe(0);
            }

            const degradedRate = degradedCount / doc.Edges.length;
            const fallbackRate = fallbackCount / doc.Edges.length;
            const labelOverlapRate = labelOverlapCount / doc.Edges.length;
            expect(uncheckedCrossings).toBe(0);
            expect(degradedCount).toBeLessThanOrEqual(30);
            expect(degradedRate).toBeLessThanOrEqual(MAX_DEGRADED_RATE);
            expect(fallbackRate).toBeLessThanOrEqual(MAX_FALLBACK_RATE);
            expect(labelOverlapRate).toBeLessThanOrEqual(MAX_LABEL_OVERLAP_RATE);
            expect(elapsedMs).toBeLessThan(MAX_COLD_ROUTE_MS);
        });
    }

    it('reroutes a single dragged table card on a 1,000-table / 1,500-link ERD within the 32ms incremental frame budget (§6.8, F-7)', () => {
        const fixture = buildThousandTableErdFixture(false);
        const doc = fixture.Document;
        const cache = new DiagramRouteCache();
        const estimateLabel = (lbl: string | undefined) => ({ Width: (lbl?.length ?? 0) * 6.5 + 12, Height: 20 });

        // Warm the route cache across all 1,500 edges
        ComputeDiagramRoutes(doc, { Cache: cache, IncludeGroupHeaderObstacles: true, EstimateLabelSize: estimateLabel });
        expect(cache.Size).toBe(1500);

        // Warmup step + 9 measured drag steps moving one interior table card
        let activeDoc = doc;
        const stepDurationsMs: number[] = [];
        for (let step = 0; step < 10; step++) {
            activeDoc = {
                ...activeDoc,
                Nodes: activeDoc.Nodes.map((n, idx) =>
                    idx === 42 ? { ...n, Position: { X: n.Position.X + 8, Y: n.Position.Y + 4 } } : n,
                ),
            };
            const t0 = performance.now();
            const updated = ComputeDiagramRoutes(activeDoc, {
                Cache: cache,
                IncludeGroupHeaderObstacles: true,
                EstimateLabelSize: estimateLabel,
            });
            const dt = performance.now() - t0;
            expect(updated.Size).toBe(1500);
            if (step >= 1) stepDurationsMs.push(dt);
        }

        const sorted = [...stepDurationsMs].sort((a, b) => a - b);
        const medianMs = sorted[Math.floor(sorted.length / 2)]!;
        expect(medianMs).toBeLessThanOrEqual(MAX_INCREMENTAL_DRAG_MEDIAN_MS);
    });

    it('keeps >90% of cached routes warm when expanding a single table on a dense schema grid', () => {
        const fixture = buildThousandTableErdFixture(false);
        const subsetNodes = fixture.Document.Nodes.slice(0, 100);
        const nodeIdSet = new Set(subsetNodes.map((n) => n.ID));
        const subsetEdges = fixture.Document.Edges.filter((e) => nodeIdSet.has(e.SourceNodeID) && nodeIdSet.has(e.TargetNodeID));
        const subsetGroups = fixture.Document.Groups.slice(0, 1);

        const cache = new DiagramRouteCache();
        ComputeDiagramRoutes(
            { Direction: 'horizontal', DefaultRouting: 'orthogonal', Nodes: subsetNodes, Edges: subsetEdges, Groups: subsetGroups },
            { Cache: cache, IncludeGroupHeaderObstacles: true },
        );
        const initialSize = cache.Size;
        expect(initialSize).toBe(subsetEdges.length);

        // Expand the last table card in the schema band
        const targetId = subsetNodes[99]!.ID;
        const updatedNodes = subsetNodes.map((n) =>
            n.ID === targetId ? { ...n, Size: { Width: n.Size.Width, Height: n.Size.Height + 180 } } : n,
        );
        const updatedObstacles: DiagramObstacleRect[] = [
            ...updatedNodes.map((n) => ({ ID: n.ID, Kind: 'card' as const, X: n.Position.X, Y: n.Position.Y, Width: n.Size.Width, Height: n.Size.Height })),
            ...BuildGroupHeaderObstacleRects(subsetGroups),
        ];
        cache.SetObstacles(updatedObstacles);
        expect(cache.Size).toBeGreaterThan(initialSize * MIN_CACHE_RETENTION_RATIO);
    });
});
