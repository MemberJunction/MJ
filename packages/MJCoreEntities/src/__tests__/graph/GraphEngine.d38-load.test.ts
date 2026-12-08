/**
 * @fileoverview Canon Wave 7 Slice 7.3 — D38 & D50 Scale and Lazy-Loading Benchmark Suite.
 *
 * Proves all D38 & D50 scale invariants at the full target scale (**250,000 concepts** and
 * **2,000,000 edges** in a single graph):
 * 1. **Lazy per-graph loading (D38):** `GraphEngine.Config()` loads ONLY small metadata tables;
 *    an unrequested graph (`UNREQUESTED_GRAPH_ID`) has 0 concepts and 0 edges held in memory
 *    (`IsGraphLoaded(UNREQUESTED_GRAPH_ID) === false`) even after the 250k/2M target graph is
 *    loaded and queried.
 * 2. **First load time < 30,000 ms (D50 gate):** Loading all 250,000 concepts + 2,000,000 edges
 *    on first request completes well within the 30s D50 budget.
 * 3. **Two-hop context request p95 < 1,000 ms (D50 gate):** 20 sampled `Expand` (depth=2)
 *    queries over the loaded 250k/2M graph finish with p95 < 1,000 ms.
 * 4. **Path search p95 < 1,000 ms (D50 gate):** 20 sampled `FindPath` queries over the loaded
 *    250k/2M graph finish with p95 < 1,000 ms.
 * 5. **Zero hardcoded size caps (D38):** A graph exceeding 250,000 concepts (250,005 concepts)
 *    loads completely with zero truncation or error.
 *
 * @module @memberjunction/core-entities
 */

import { describe, expect, it } from 'vitest';
import type { RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
    GRAPH_PRELOAD_CONCEPT_PAGE_SIZE,
    GRAPH_PRELOAD_EDGE_PAGE_SIZE,
    GraphEngine,
} from '../../graph/GraphEngine';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    StandardEntitySpecs,
    type FakeRow,
} from './graphTestFixtures';

const TARGET_CONCEPT_COUNT = 250_000;
const TARGET_EDGE_COUNT = 2_000_000;
const D50_FIRST_LOAD_TARGET_MS = 30_000;
const D50_QUERY_P95_TARGET_MS = 1_000;

const LARGE_GRAPH_ID = '20000000-0000-4000-8000-000000000001';
const UNREQUESTED_GRAPH_ID = '20000000-0000-4000-8000-000000000002';
const OVERSIZED_GRAPH_ID = '20000000-0000-4000-8000-000000000003';
const STALL_GRAPH_ID = '20000000-0000-4000-8000-000000000099';
const FANOUT_GRAPH_ID = '20000000-0000-4000-8000-000000000088';
const STALL_CONCEPT_ID = 'e0000000-0000-4000-8000-000000000001';
const STALL_NEIGHBOR_ID = 'e0000000-0000-4000-8000-000000000002';
const FANOUT_SEED_ID = 'a1000000-0000-4000-8000-000000000000';
const FANOUT_COUNT = 180; // > 64 (GRAPH_MIN_VISIBILITY_BATCH_SIZE) so multiple batches execute
const FANOUT_NEIGHBOR_IDS = Array.from({ length: FANOUT_COUNT }, (_, i) => makeUuid('a1000000-0000-4000-8000', i + 1));
const isFanoutVisible = (id: string): boolean => {
    if (id.toLowerCase() === FANOUT_SEED_ID.toLowerCase()) return true;
    const idx = Number.parseInt(id.slice(-12), 10);
    return idx % 3 !== 0;
};

function makeUuid(prefix: string, index: number): string {
    return `${prefix}-${String(index).padStart(12, '0')}`;
}

function p95(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return sorted[idx];
}

function makeRunViewResult<T>(rows: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: rows,
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
    } as RunViewResult<T>;
}

class D38ScaleFakeGraphProvider extends FakeGraphProvider {
    public UnrequestedConceptLoads = 0;
    public UnrequestedEdgeLoads = 0;
    public ConceptsLoadedForTarget = 0;
    public EdgesLoadedForTarget = 0;
    public ConceptKeysetPagesObserved = 0;
    public EdgeKeysetPagesObserved = 0;
    public ObservedEdgePreloadFields: string[] | undefined;
    public StallOnDemandEdgeReads = 0;
    public FanoutConceptLookupCount = 0;

    private readonly conceptCount: number;
    private readonly edgeCount: number;
    private cachedLargeConcepts: FakeRow[] | null = null;
    private cachedOversizedConcepts: FakeRow[] | null = null;
    private cachedLargeEdges: FakeRow[] | null = null;

    public constructor(conceptCount: number, edgeCount: number) {
        super(StandardEntitySpecs());
        this.conceptCount = conceptCount;
        this.edgeCount = edgeCount;
        const base = CanonMetadataRows();
        this.Reset(
            {
                ...base,
                'MJ: Graphs': [
                    { ID: LARGE_GRAPH_ID, Name: 'D38 Scale Graph', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    { ID: UNREQUESTED_GRAPH_ID, Name: 'D38 Unrequested Graph', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    { ID: OVERSIZED_GRAPH_ID, Name: 'D38 Oversized Graph', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    { ID: STALL_GRAPH_ID, Name: 'Stall Test Graph', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    { ID: FANOUT_GRAPH_ID, Name: 'High Fanout Graph', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'OnDemand', Status: 'Active', StaleMemberPolicy: 'Hide' },
                ],
                'MJ: Graph Edge Providers': [],
                'MJ: Graph Concepts': [],
                'MJ: Graph Edges': [],
            },
            StandardEntitySpecs(),
        );
    }

    private buildConceptBatch(graphId: string, prefix: string, count: number): FakeRow[] {
        const arr = new Array<FakeRow>(count);
        for (let i = 0; i < count; i++) {
            arr[i] = {
                ID: makeUuid(prefix, i),
                GraphID: graphId,
                Name: `Concept ${i}`,
                Status: 'Approved',
                Origin: 'Declared',
                Synonyms: null,
                Description: null,
                EffectiveFrom: null,
                EffectiveTo: null,
            };
        }
        return arr;
    }

    private buildEdgeBatch(graphId: string, conceptPrefix: string): FakeRow[] {
        // 8 edges per concept across 250k concepts = 2,000,000 edges forming a connected ring + skip chords
        const arr = new Array<FakeRow>(this.edgeCount);
        const offsets = [1, 2, 3, 7, 13, 31, 97, 251];
        for (let i = 0; i < this.edgeCount; i++) {
            const src = Math.floor(i / 8) % this.conceptCount;
            const hop = offsets[i % 8];
            const tgt = (src + hop) % this.conceptCount;
            arr[i] = {
                ID: makeUuid('e0000000-0000-4000-8000', i),
                GraphID: graphId,
                Graph: 'D38 Scale Graph',
                EdgeTypeID: IDS.EdgeTypeRelated,
                EdgeType: 'Related To',
                SourceEntityID: IDS.ConceptMeta,
                SourceEntity: 'MJ: Graph Concepts',
                SourceRecordID: makeUuid(conceptPrefix, src),
                TargetEntityID: IDS.ConceptMeta,
                TargetEntity: 'MJ: Graph Concepts',
                TargetRecordID: makeUuid(conceptPrefix, tgt),
                Weight: 1.0,
                Description: null,
                Attributes: null,
                Origin: 'Declared',
                Status: 'Approved',
                Confidence: 1.0,
                AuthorityTierID: null,
            };
        }
        return arr;
    }

    private sliceKeysetPage(allRows: readonly FakeRow[], params: RunViewParams): FakeRow[] {
        const afterId = params.AfterKey?.KeyValuePairs?.[0]?.Value;
        let startIdx = 0;
        if (typeof afterId === 'string' && afterId.length > 0) {
            const afterNorm = afterId.toLowerCase();
            // Rows are generated in strictly ascending ID order; binary-search the first row > afterId.
            let lo = 0;
            let hi = allRows.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (String(allRows[mid].ID).toLowerCase() <= afterNorm) {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            startIdx = lo;
        }
        const limit = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? params.MaxRows : allRows.length;
        return allRows.slice(startIdx, startIdx + limit);
    }

    public override async RunView<T = FakeRow>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> {
        const entityName = params.EntityName ?? '';
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        const lowerFilter = filter.toLowerCase();

        if (entityName === 'MJ: Graph Concepts') {
            if (lowerFilter.includes(STALL_GRAPH_ID.toLowerCase())) {
                const stalledPage = Array.from({ length: GRAPH_PRELOAD_CONCEPT_PAGE_SIZE }, () => ({
                    ID: STALL_CONCEPT_ID,
                    GraphID: STALL_GRAPH_ID,
                    Name: 'Stalled Concept',
                    Status: 'Approved',
                    Origin: 'Declared',
                }));
                return makeRunViewResult(stalledPage as T[]);
            }
            if (lowerFilter.includes(FANOUT_GRAPH_ID.toLowerCase())) {
                return makeRunViewResult([] as T[]);
            }
            if (lowerFilter.includes(UNREQUESTED_GRAPH_ID.toLowerCase())) {
                this.UnrequestedConceptLoads += 1;
                return makeRunViewResult(this.buildConceptBatch(UNREQUESTED_GRAPH_ID, 'b0000000-0000-4000-8000', 10) as T[]);
            }
            if (lowerFilter.includes(OVERSIZED_GRAPH_ID.toLowerCase())) {
                this.cachedOversizedConcepts ??= this.buildConceptBatch(OVERSIZED_GRAPH_ID, 'c0000000-0000-4000-8000', this.conceptCount + 5);
                return makeRunViewResult(this.sliceKeysetPage(this.cachedOversizedConcepts, params) as T[]);
            }
            if (lowerFilter.includes(LARGE_GRAPH_ID.toLowerCase())) {
                if (!params.AfterKey) {
                    this.ConceptsLoadedForTarget += 1;
                }
                this.ConceptKeysetPagesObserved += 1;
                this.cachedLargeConcepts ??= this.buildConceptBatch(LARGE_GRAPH_ID, 'a0000000-0000-4000-8000', this.conceptCount);
                return makeRunViewResult(this.sliceKeysetPage(this.cachedLargeConcepts, params) as T[]);
            }
            // Per-hop node visibility lookup `[ID] IN (...)` / `[ID] = '...'`
            const idMatches = [...filter.matchAll(/'([0-9a-f-]+)'/gi)].map((m) => m[1]);
            if (idMatches.length > 0) {
                const isFanoutLookup = idMatches.some((id) => id.toLowerCase().startsWith('a1000000-'));
                if (isFanoutLookup) {
                    this.FanoutConceptLookupCount += idMatches.length;
                    const visibleRows = idMatches
                        .filter((id) => isFanoutVisible(id))
                        .map((id) => ({
                            ID: id,
                            GraphID: FANOUT_GRAPH_ID,
                            Name: `Fanout ${id.slice(-4)}`,
                            Status: 'Approved',
                            Origin: 'Declared',
                        }));
                    return makeRunViewResult(visibleRows as T[]);
                }
                const isStallLookup = idMatches.some((id) => id.toLowerCase().startsWith('e0000000-'));
                const rows = idMatches.map((id) => ({
                    ID: id,
                    GraphID: isStallLookup ? STALL_GRAPH_ID : LARGE_GRAPH_ID,
                    Name: `Concept ${id.slice(-6)}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                }));
                return makeRunViewResult(rows as T[]);
            }
        }

        if (entityName === 'MJ: Graph Edges') {
            if (lowerFilter.includes(STALL_GRAPH_ID.toLowerCase())) {
                const isPreloadSweep = !lowerFilter.includes('sourcerecordid');
                if (isPreloadSweep) {
                    const stalledEdges = Array.from({ length: GRAPH_PRELOAD_EDGE_PAGE_SIZE }, () => ({
                        ID: 'f0000000-0000-4000-8000-000000000001',
                        GraphID: STALL_GRAPH_ID,
                        EdgeTypeID: IDS.EdgeTypeRelated,
                        SourceEntityID: IDS.ConceptMeta,
                        SourceRecordID: STALL_CONCEPT_ID,
                        TargetEntityID: IDS.ConceptMeta,
                        TargetRecordID: STALL_NEIGHBOR_ID,
                        Weight: 1.0,
                        Origin: 'Declared',
                        Status: 'Approved',
                    }));
                    return makeRunViewResult(stalledEdges as T[]);
                }
                this.StallOnDemandEdgeReads += 1;
                return makeRunViewResult([
                    {
                        ID: 'f0000000-0000-4000-8000-000000000002',
                        GraphID: STALL_GRAPH_ID,
                        EdgeTypeID: IDS.EdgeTypeRelated,
                        SourceEntityID: IDS.ConceptMeta,
                        SourceRecordID: STALL_CONCEPT_ID,
                        TargetEntityID: IDS.ConceptMeta,
                        TargetRecordID: STALL_NEIGHBOR_ID,
                        Weight: 1.0,
                        Origin: 'Declared',
                        Status: 'Approved',
                    },
                ] as T[]);
            }
            if (lowerFilter.includes(FANOUT_GRAPH_ID.toLowerCase())) {
                const edges = FANOUT_NEIGHBOR_IDS.map((nid, idx) => ({
                    ID: makeUuid('e1000000-0000-4000-8000', idx + 1),
                    GraphID: FANOUT_GRAPH_ID,
                    EdgeTypeID: IDS.EdgeTypeRelated,
                    SourceEntityID: IDS.ConceptMeta,
                    SourceRecordID: FANOUT_SEED_ID,
                    TargetEntityID: IDS.ConceptMeta,
                    TargetRecordID: nid,
                    Weight: Number((1 - idx * 0.001).toFixed(4)),
                    Origin: 'Declared',
                    Status: 'Approved',
                }));
                return makeRunViewResult(edges as T[]);
            }
            if (lowerFilter.includes(UNREQUESTED_GRAPH_ID.toLowerCase())) {
                this.UnrequestedEdgeLoads += 1;
                return makeRunViewResult([] as T[]);
            }
            if (lowerFilter.includes(LARGE_GRAPH_ID.toLowerCase())) {
                if (!params.AfterKey) {
                    this.EdgesLoadedForTarget += 1;
                    this.ObservedEdgePreloadFields = params.Fields ? [...params.Fields] : undefined;
                }
                this.EdgeKeysetPagesObserved += 1;
                this.cachedLargeEdges ??= this.buildEdgeBatch(LARGE_GRAPH_ID, 'a0000000-0000-4000-8000');
                return makeRunViewResult(this.sliceKeysetPage(this.cachedLargeEdges, params) as T[]);
            }
        }

        return super.RunView<T>(params, user);
    }
}

const sharedD38Provider = new D38ScaleFakeGraphProvider(TARGET_CONCEPT_COUNT, TARGET_EDGE_COUNT);

describe('Canon Wave 7 Slice 7.3 — D38 Scale (250,000 concepts / 2,000,000 edges) & Lazy Graph Loading', () => {
    it(
        'loads 250,000 concepts and 2,000,000 edges lazily under D50 targets (<30s first load, <1s p95 context & path) while never loading unrequested graphs or enforcing size caps',
        { timeout: 60_000 },
        async () => {
            const owner = MakeUser('u-d38-owner', ['Analyst'], 'Owner');
            const provider = sharedD38Provider;
            const engine = GraphEngine.Instance;

            // 1. Config() loads ONLY small lookup tables — ZERO graphs loaded into memory!
            await engine.Config(true, owner, provider);
            expect(engine.LoadedGraphIDs).toEqual([]);
            expect(engine.IsGraphLoaded(LARGE_GRAPH_ID)).toBe(false);
            expect(engine.IsGraphLoaded(UNREQUESTED_GRAPH_ID)).toBe(false);
            expect(provider.UnrequestedConceptLoads).toBe(0);
            expect(provider.UnrequestedEdgeLoads).toBe(0);

            // 2. First load of the 250k concepts / 2M edges graph (D50 gate: < 30,000 ms)
            const seed0 = { EntityName: 'MJ: Graph Concepts', RecordID: makeUuid('a0000000-0000-4000-8000', 0) };
            const firstLoadStart = performance.now();
            const firstSubgraph = await engine.Expand(
                'D38 Scale Graph',
                [seed0],
                { Depth: 2, MaxNodes: 50 },
                owner,
                provider,
            );
            const firstLoadMs = performance.now() - firstLoadStart;

            expect(firstSubgraph.Nodes.length).toBeGreaterThan(1);
            expect(firstSubgraph.Edges.length).toBeGreaterThan(0);
            expect(firstLoadMs).toBeLessThan(D50_FIRST_LOAD_TARGET_MS);
            expect(engine.IsGraphLoaded(LARGE_GRAPH_ID)).toBe(true);
            expect(engine.ConceptsForGraph(LARGE_GRAPH_ID)).toHaveLength(TARGET_CONCEPT_COUNT);

            // Unrequested graph MUST STILL be completely unloaded (D38)!
            expect(engine.IsGraphLoaded(UNREQUESTED_GRAPH_ID)).toBe(false);
            expect(engine.ConceptsForGraph(UNREQUESTED_GRAPH_ID)).toHaveLength(0);
            expect(provider.UnrequestedConceptLoads).toBe(0);
            expect(provider.UnrequestedEdgeLoads).toBe(0);
            expect(provider.ConceptsLoadedForTarget).toBe(1);
            expect(provider.EdgesLoadedForTarget).toBe(1);
            // Verify keyset (AfterKey) paging swept the full 250k concepts & 2M edges cleanly across pages
            // and omitted the 4 redundant joined view columns so DB planners drop vwGraphEdges LEFT JOINs.
            expect(provider.ConceptKeysetPagesObserved).toBe(Math.floor(TARGET_CONCEPT_COUNT / GRAPH_PRELOAD_CONCEPT_PAGE_SIZE) + 1);
            expect(provider.EdgeKeysetPagesObserved).toBe(Math.floor(TARGET_EDGE_COUNT / GRAPH_PRELOAD_EDGE_PAGE_SIZE) + 1);
            expect(provider.ObservedEdgePreloadFields).toBeDefined();
            expect(provider.ObservedEdgePreloadFields).not.toContain('Graph');
            expect(provider.ObservedEdgePreloadFields).not.toContain('EdgeType');
            expect(provider.ObservedEdgePreloadFields).not.toContain('SourceEntity');
            expect(provider.ObservedEdgePreloadFields).not.toContain('TargetEntity');

            // 3. 20 sampled two-hop context requests after load (D50 gate: p95 < 1,000 ms)
            const contextLatenciesMs: number[] = [];
            for (let i = 0; i < 20; i++) {
                const idx = (i * 12_347) % TARGET_CONCEPT_COUNT;
                const t0 = performance.now();
                const sub = await engine.Expand(
                    'D38 Scale Graph',
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: makeUuid('a0000000-0000-4000-8000', idx) }],
                    { Depth: 2, MaxNodes: 50 },
                    owner,
                    provider,
                );
                contextLatenciesMs.push(performance.now() - t0);
                expect(sub.Nodes.length).toBeGreaterThan(1);
            }
            const contextP95Ms = p95(contextLatenciesMs);
            expect(contextP95Ms).toBeLessThan(D50_QUERY_P95_TARGET_MS);

            // 4. 20 sampled path searches after load (D50 gate: p95 < 1,000 ms)
            const pathLatenciesMs: number[] = [];
            for (let i = 0; i < 20; i++) {
                const startIdx = (i * 9_973) % (TARGET_CONCEPT_COUNT - 500);
                // 2 hops away via offsets 97 + 251 = 348
                const targetIdx = (startIdx + 348) % TARGET_CONCEPT_COUNT;
                const t0 = performance.now();
                const path = await engine.FindPath(
                    'D38 Scale Graph',
                    { EntityName: 'MJ: Graph Concepts', RecordID: makeUuid('a0000000-0000-4000-8000', startIdx) },
                    { EntityName: 'MJ: Graph Concepts', RecordID: makeUuid('a0000000-0000-4000-8000', targetIdx) },
                    { Depth: 3, MaxNodes: 200 },
                    owner,
                    provider,
                );
                pathLatenciesMs.push(performance.now() - t0);
                expect(path.Found).toBe(true);
            }
            const pathP95Ms = p95(pathLatenciesMs);
            expect(pathP95Ms).toBeLessThan(D50_QUERY_P95_TARGET_MS);

            // Confirm cached graph was reused without reloading
            expect(provider.ConceptsLoadedForTarget).toBe(1);
            expect(provider.EdgesLoadedForTarget).toBe(1);
            // Verify keyset (AfterKey) paging swept the full 250k concepts & 2M edges cleanly across pages
            // and omitted the 4 redundant joined view columns so DB planners drop vwGraphEdges LEFT JOINs.
            expect(provider.ConceptKeysetPagesObserved).toBe(Math.floor(TARGET_CONCEPT_COUNT / GRAPH_PRELOAD_CONCEPT_PAGE_SIZE) + 1);
            expect(provider.EdgeKeysetPagesObserved).toBe(Math.floor(TARGET_EDGE_COUNT / GRAPH_PRELOAD_EDGE_PAGE_SIZE) + 1);
            expect(provider.ObservedEdgePreloadFields).toBeDefined();
            expect(provider.ObservedEdgePreloadFields).not.toContain('Graph');
            expect(provider.ObservedEdgePreloadFields).not.toContain('EdgeType');
            expect(provider.ObservedEdgePreloadFields).not.toContain('SourceEntity');
            expect(provider.ObservedEdgePreloadFields).not.toContain('TargetEntity');

            // 5. Evict large graph and prove > 250,000 concepts (250,005) loads with ZERO hardcoded cap (D38)
            engine.UnloadGraph(LARGE_GRAPH_ID);
            expect(engine.IsGraphLoaded(LARGE_GRAPH_ID)).toBe(false);

            const oversizedConcepts = await engine.EnsureGraphConceptsLoaded(OVERSIZED_GRAPH_ID, owner, provider);
            expect(oversizedConcepts).toHaveLength(TARGET_CONCEPT_COUNT + 5);
            expect(engine.IsGraphLoaded(UNREQUESTED_GRAPH_ID)).toBe(false);
            expect(provider.UnrequestedConceptLoads).toBe(0);

            // Clean up memory after benchmark
            engine.UnloadGraph(OVERSIZED_GRAPH_ID);
            expect(engine.LoadedGraphIDs).toEqual([]);
        },
    );

    it('returns null and falls back to on-demand reads when concept or edge keyset pagination stalls mid-preload (Finding 1403)', async () => {
        const owner = MakeUser('u-d38-stall', ['Analyst'], 'Owner');
        const provider = sharedD38Provider;
        provider.StallOnDemandEdgeReads = 0;
        const engine = GraphEngine.Instance;
        await engine.Config(true, owner, provider);
        engine.UnloadGraph(STALL_GRAPH_ID);

        // 1. Stalled concept pagination must return [] without caching a partial load.
        const concepts = await engine.EnsureGraphConceptsLoaded(STALL_GRAPH_ID, owner, provider);
        expect(concepts).toEqual([]);
        expect(engine.IsGraphLoaded(STALL_GRAPH_ID)).toBe(false);
        expect(engine.ConceptsForGraph(STALL_GRAPH_ID)).toEqual([]);

        // 2. Stalled preload edge pagination must return null without caching partial edges and fall back to on-demand reads.
        const expanded = await engine.Expand(
            'Stall Test Graph',
            [{ EntityName: 'MJ: Graph Concepts', RecordID: STALL_CONCEPT_ID }],
            { Depth: 1, MaxNodes: 10 },
            owner,
            provider,
        );
        expect(provider.StallOnDemandEdgeReads).toBeGreaterThan(0);
        expect(expanded.Nodes.some((n) => n.RecordID.toLowerCase() === STALL_NEIGHBOR_ID.toLowerCase())).toBe(true);
        expect(engine.IsGraphLoaded(STALL_GRAPH_ID)).toBe(false);
    });

    it('matches full-hop admission exactly at fan-out > 64 with mixed denials, and skips trailing batches on FindPath stopAtKey (Finding 1404)', async () => {
        const owner = MakeUser('u-d38-fanout', ['Analyst'], 'Owner');
        const provider = sharedD38Provider;
        const engine = GraphEngine.Instance;
        await engine.Config(true, owner, provider);

        // 1. Capped Expand (MaxNodes = 25, 1 seed + 24 visible neighbors from 180 candidates with mixed denials):
        //    must admit the EXACT top 24 visible neighbors in strict rank order and report the node cap in Message.
        const expectedVisibleInRankOrder = FANOUT_NEIGHBOR_IDS.filter((id) => isFanoutVisible(id));
        const cappedRes = await engine.Expand(
            'High Fanout Graph',
            [{ EntityName: 'MJ: Graph Concepts', RecordID: FANOUT_SEED_ID }],
            { Depth: 1, MaxNodes: 25, Direction: 'Out' },
            owner,
            provider,
        );
        expect(cappedRes.Message).toBeDefined();
        const admittedCappedIds = cappedRes.Nodes.filter((n) => n.RecordID.toLowerCase() !== FANOUT_SEED_ID.toLowerCase()).map((n) => n.RecordID.toLowerCase());
        expect(admittedCappedIds).toEqual(expectedVisibleInRankOrder.slice(0, 24).map((id) => id.toLowerCase()));

        // 2. Uncapped Expand (MaxNodes = 200): must admit ALL 120 visible neighbors in exact rank order with no cap Message.
        const uncappedRes = await engine.Expand(
            'High Fanout Graph',
            [{ EntityName: 'MJ: Graph Concepts', RecordID: FANOUT_SEED_ID }],
            { Depth: 1, MaxNodes: 200, Direction: 'Out' },
            owner,
            provider,
        );
        expect(uncappedRes.Message).toBeUndefined();
        const admittedUncappedIds = uncappedRes.Nodes.filter((n) => n.RecordID.toLowerCase() !== FANOUT_SEED_ID.toLowerCase()).map((n) => n.RecordID.toLowerCase());
        expect(admittedUncappedIds).toEqual(expectedVisibleInRankOrder.map((id) => id.toLowerCase()));

        // 3. FindPath stopping early at an early-ranked target (#2, visible): finds exact path and skips trailing batches (< 180 lookups).
        provider.FanoutConceptLookupCount = 0;
        const earlyTargetId = FANOUT_NEIGHBOR_IDS[1]; // index 2 (2 % 3 !== 0 -> visible, rank #2)
        const pathRes = await engine.FindPath(
            'High Fanout Graph',
            { EntityName: 'MJ: Graph Concepts', RecordID: FANOUT_SEED_ID },
            { EntityName: 'MJ: Graph Concepts', RecordID: earlyTargetId },
            { Depth: 1, MaxNodes: 10, Direction: 'Out' },
            owner,
            provider,
        );
        expect(pathRes.Found).toBe(true);
        expect(pathRes.Nodes.map((n) => n.RecordID.toLowerCase())).toEqual([FANOUT_SEED_ID.toLowerCase(), earlyTargetId.toLowerCase()]);
        expect(provider.FanoutConceptLookupCount).toBeLessThan(FANOUT_COUNT);
    });
});
