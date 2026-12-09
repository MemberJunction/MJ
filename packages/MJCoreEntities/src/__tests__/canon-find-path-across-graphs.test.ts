/**
 * Unmocked engine-level tests for `CanonGraphEngine.FindPathAcrossGraphs` (Findings 66 & 67):
 * - Resolves named endpoints ONCE across all readable graphs in scope and classifies ONCE,
 *   agreeing 100% with `ResolveConcepts`.
 * - Exact match in Graph A beats a lone partial match in Graph B (no false ambiguity).
 * - Ambiguous partial matches in Graph A are resolved when Graph B supplies a single exact match;
 *   if no graph resolves the ambiguity, candidates include owning `GraphName`, `GraphID`, and `Status`.
 * - A concept hidden in one graph is not a candidate; the exact match in another graph beats a
 *   visible partial in the first (fails on the old per-graph resolution).
 * - Endpoints in two different graphs yield `NoPath` without leaking unnamed graph names.
 * - Caller-readable default scope limits unscoped searches to graphs the caller can read, and
 *   returns `NoPath` with no graph names when the caller can read zero graphs.
 * - The readability gate fails closed (Finding 71): no `MJ: Graphs` metadata, or a provider that
 *   cannot run the row-level check, yields no graphs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { CanonGraphEngine } from '../engines/CanonGraphEngine';
import { QueryEngine } from '../engines/QueryEngine';
import { GraphEngine, LoadGraphEdgeProviders } from '../graph';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeFakeApprovedQuery,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeRow,
} from './graph/graphTestFixtures';

const analyst = MakeUser('u-analyst', ['Analyst']);
const restrictedUser = MakeUser('u-restricted', []);
const provider = new FakeGraphProvider();

const GRAPH_A_ID = '11111111-1111-4111-8111-111111112101';
const GRAPH_B_ID = '11111111-1111-4111-8111-111111112102';
const CONCEPT_A_REV_ID = '77777777-7777-4777-8777-777777772101';
const CONCEPT_B_REV_REC_ID = '77777777-7777-4777-8777-777777772102';
const CONCEPT_A_OPEN_AR_ID = '77777777-7777-4777-8777-777777772103';
const CONCEPT_A_OPEN_ORD_ID = '77777777-7777-4777-8777-777777772104';
const CONCEPT_B_OPEN_EXACT_ID = '77777777-7777-4777-8777-777777772105';
const CONCEPT_B_ONLY_ID = '77777777-7777-4777-8777-777777772106';
const QUERY_A_ID = '66666666-6666-4666-8666-666666662101';
const QUERY_B_ID = '66666666-6666-4666-8666-666666662102';

function buildMultiGraphRows(): Record<string, FakeRow[]> {
    const base = CanonMetadataRows();
    return {
        ...base,
        'MJ: Graphs': [
            { ID: GRAPH_A_ID, Name: 'Finance Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
            { ID: GRAPH_B_ID, Name: 'Sales Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
        ],
        'MJ: Graph Concepts': [
            {
                ID: CONCEPT_A_REV_ID,
                GraphID: GRAPH_A_ID,
                Graph: 'Finance Canon',
                Name: 'Revenue',
                Synonyms: null,
                Description: 'Recognized GAAP revenue',
                Specification: 'Recognized revenue',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_B_REV_REC_ID,
                GraphID: GRAPH_B_ID,
                Graph: 'Sales Canon',
                Name: 'Revenue Recognition',
                Synonyms: null,
                Description: 'Sales contract recognition rule',
                Specification: 'Contract recognition',
                ConceptType: 'Term',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_A_OPEN_AR_ID,
                GraphID: GRAPH_A_ID,
                Graph: 'Finance Canon',
                Name: 'Open AR',
                Synonyms: null,
                Description: 'Unpaid invoices',
                Specification: 'Open receivables',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_A_OPEN_ORD_ID,
                GraphID: GRAPH_A_ID,
                Graph: 'Finance Canon',
                Name: 'Open Orders',
                Synonyms: null,
                Description: 'Unfulfilled sales orders',
                Specification: 'Open orders',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_B_OPEN_EXACT_ID,
                GraphID: GRAPH_B_ID,
                Graph: 'Sales Canon',
                Name: 'Open',
                Synonyms: null,
                Description: 'Open pipeline status',
                Specification: 'Open stage',
                ConceptType: 'Term',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_B_ONLY_ID,
                GraphID: GRAPH_B_ID,
                Graph: 'Sales Canon',
                Name: 'Pipeline Quota',
                Synonyms: null,
                Description: 'Quarterly sales quota',
                Specification: 'Quota target',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
        ],
        'MJ: Graph Edges': [
            StoredEdge(GRAPH_A_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_A_ID), NODE.Concept(CONCEPT_A_REV_ID), 0.95),
            StoredEdge(GRAPH_B_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_B_ID), NODE.Concept(CONCEPT_B_REV_REC_ID), 0.95),
            StoredEdge(GRAPH_B_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_B_ID), NODE.Concept(CONCEPT_B_OPEN_EXACT_ID), 0.9),
            StoredEdge(GRAPH_B_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_B_ID), NODE.Concept(CONCEPT_B_ONLY_ID), 0.9),
        ],
    };
}

async function setup(
    mutate?: (rows: Record<string, FakeRow[]>) => void,
    specs?: Parameters<typeof StandardEntitySpecs>[0],
    user: UserInfo = analyst,
): Promise<void> {
    const rows = buildMultiGraphRows();
    if (mutate) {
        mutate(rows);
    }
    provider.Reset(rows, specs ? StandardEntitySpecs(specs) : StandardEntitySpecs());
    await GraphEngine.Instance.Config(true, user, provider);
}

describe('CanonGraphEngine.FindPathAcrossGraphs (Findings 66 & 67)', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        const queries = await Promise.all([
            MakeFakeApprovedQuery({ ID: QUERY_A_ID, Name: 'Finance Revenue Query' }),
            MakeFakeApprovedQuery({ ID: QUERY_B_ID, Name: 'Sales Pipeline Query' }),
        ]);
        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
        vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => queries.find((q) => q.ID === id));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('exact match in Graph A beats a lone partial match in Graph B consistently with ResolveConcepts', async () => {
        await setup();
        const resolveSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConcepts');

        // ResolveConcepts across both graphs resolves "Revenue" cleanly to Finance Canon's exact match.
        const conceptRes = await CanonGraphEngine.Instance.ResolveConcepts('Revenue', analyst);
        expect(conceptRes.Status).toBe('Matched');
        expect(conceptRes.Matches[0].Node.RecordID).toBe(CONCEPT_A_REV_ID);

        // FindPathAcrossGraphs must classify once across both graphs and find the path in Finance Canon (NOT AmbiguousEndpoint).
        resolveSpy.mockClear();
        const pathRes = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(pathRes.Status).toBe('Found');
        expect(pathRes.GraphName).toBe('Finance Canon');
        expect(pathRes.Path.Found).toBe(true);
        // Single resolution pass across all graphs for the named endpoint (not once per graph).
        expect(resolveSpy).toHaveBeenCalledTimes(1);
    });

    it('ambiguous in Graph A resolves when Graph B has a single exact match, and reports AmbiguousEndpoint with graph metadata when no exact match breaks the tie', async () => {
        await setup();

        // Graph A has two partials ('Open AR', 'Open Orders') for 'open', while Graph B has an exact match 'Open'.
        const resolvedByExact = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'open' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_B_ID },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(resolvedByExact.Status).toBe('Found');
        expect(resolvedByExact.GraphName).toBe('Sales Canon');

        // When scoped strictly to Finance Canon (or when Graph B has no exact match), both partials tie -> AmbiguousEndpoint with graph metadata.
        const ambigInA = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            ['Finance Canon'],
            { Concept: 'open' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(ambigInA.Status).toBe('AmbiguousEndpoint');
        expect(ambigInA.Endpoint).toBe('From');
        expect(ambigInA.Candidates).toHaveLength(2);
        expect(ambigInA.Candidates.every((c) => c.GraphName === 'Finance Canon' && c.GraphID === GRAPH_A_ID && c.Status === 'Approved')).toBe(true);
    });

    it('a concept hidden in Graph A is not a candidate, and one classification across graphs lets the exact match in Graph B beat a partial in Graph A (Finding 67)', async () => {
        // Graph A (Finance): exact 'Revenue' (hidden from the caller) + a visible partial 'Revenue Forecast'.
        // Graph B (Sales): an exact 'Revenue' (plus the partial 'Revenue Recognition').
        // - The old per-graph code resolved Graph A to its lone visible partial and Graph B to its exact
        //   match, saw two different nodes, and answered AmbiguousEndpoint.
        // - If the hidden concept leaked into matching, two exact matches would also be ambiguous.
        // Only one classification over the caller-visible concepts of every graph answers Found in Sales.
        const salesRevenueId = '77777777-7777-4777-8777-777777772199';
        await setup((rows) => {
            rows['MJ: Graph Concepts'].push(
                {
                    ID: salesRevenueId,
                    GraphID: GRAPH_B_ID,
                    Graph: 'Sales Canon',
                    Name: 'Revenue',
                    Synonyms: null,
                    Description: 'Sales revenue definition',
                    Specification: 'Bookings recognized',
                    ConceptType: 'Metric',
                    Status: 'Approved',
                },
                {
                    ID: '77777777-7777-4777-8777-777777772198',
                    GraphID: GRAPH_A_ID,
                    Graph: 'Finance Canon',
                    Name: 'Revenue Forecast',
                    Synonyms: null,
                    Description: 'Projected revenue',
                    Specification: 'Forecast',
                    ConceptType: 'Metric',
                    Status: 'Approved',
                },
            );
            rows['MJ: Graph Edges'].push(StoredEdge(GRAPH_B_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_B_ID), NODE.Concept(salesRevenueId), 0.9));
        });
        provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${CONCEPT_A_REV_ID}`];

        const pathRes = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_B_ID },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(pathRes.Status).toBe('Found');
        expect(pathRes.GraphName).toBe('Sales Canon');
        expect(pathRes.Path.Found).toBe(true);
        expect(pathRes.Candidates.some((c) => c.Node.RecordID === CONCEPT_A_REV_ID)).toBe(false);
    });

    it('returns NoPath when the two endpoints reside in different graphs', async () => {
        await setup();
        const pathRes = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'Revenue' },
            { Concept: 'Pipeline Quota' },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(pathRes.Status).toBe('NoPath');
        expect(pathRes.Path.Found).toBe(false);
        expect(pathRes.Path.Message).toBe('The two endpoints are not in a common graph.');
    });

    it('limits unscoped search to graphs the caller can read and returns NoPath with no graph names when zero graphs are readable (Finding 66)', async () => {
        await setup((rows) => {
            rows['MJ: Graph Concepts'].push({
                ID: '77777777-7777-4777-8777-777777772188',
                GraphID: GRAPH_B_ID,
                Graph: 'Sales Canon',
                Name: 'Revenue',
                Synonyms: null,
                Description: 'Sales revenue',
                Specification: 'Sales rev',
                ConceptType: 'Metric',
                Status: 'Approved',
            });
            rows['MJ: Graph Edges'].push(
                StoredEdge(GRAPH_B_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_B_ID), NODE.Concept('77777777-7777-4777-8777-777777772188'), 0.9),
            );
        }, { 'MJ: Graphs': { ReadRoles: 'all', RowFiltered: true } });
        // Caller can read Finance Canon but NOT Sales Canon (graph row hidden by RLS)
        provider.HiddenFor[analyst.ID] = [`MJ: Graphs|${GRAPH_B_ID}`];

        const readableOne = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Depth: 2, Direction: 'Both' },
            analyst,
        );
        expect(readableOne.Status).toBe('Found');
        expect(readableOne.GraphName).toBe('Finance Canon');

        // Caller who can read ZERO graphs (no role access on MJ: Graphs) -> NoPath with no graph names leaked
        await setup(undefined, { 'MJ: Graphs': { ReadRoles: ['Analyst'] } }, analyst);
        const readableZero = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Depth: 2, Direction: 'Both' },
            restrictedUser,
        );
        expect(readableZero.Status).toBe('NoPath');
        expect(readableZero.GraphName).toBeUndefined();
        expect(readableZero.Path.Message ?? '').not.toContain('Finance Canon');
        expect(readableZero.Path.Message ?? '').not.toContain('Sales Canon');
    });
});

describe('CanonGraphEngine graph readability gate fails closed (Finding 71)', () => {
    beforeEach(() => {
        LoadGraphEdgeProviders();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns both graphs through a provider that can run the check (positive control)', async () => {
        await setup();
        const readable = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(['Finance Canon', 'Sales Canon'], analyst, { Provider: provider });
        expect(readable.map((g) => g.Name)).toEqual(['Finance Canon', 'Sales Canon']);
    });

    it('returns no graph when the provider metadata has no MJ: Graphs entity', async () => {
        await setup();
        const withoutGraphsEntity = new Proxy(provider, {
            get(target, key, receiver) {
                if (key === 'EntityByName') {
                    return (name: string) => (name === 'MJ: Graphs' ? undefined : target.EntityByName(name));
                }
                return Reflect.get(target, key, receiver);
            },
        });
        const readable = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(['Finance Canon', 'Sales Canon'], analyst, {
            Provider: withoutGraphsEntity,
        });
        expect(readable).toEqual([]);
        const unscoped = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(undefined, analyst, { Provider: withoutGraphsEntity });
        expect(unscoped).toEqual([]);
    });

    it('returns no graph when the provider cannot run the row-level check (not a graph data provider)', async () => {
        await setup();
        const withoutRunViews = new Proxy(provider, {
            has(target, key) {
                return key === 'RunViews' ? false : Reflect.has(target, key);
            },
        });
        const readable = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(['Finance Canon', 'Sales Canon'], analyst, { Provider: withoutRunViews });
        expect(readable).toEqual([]);
    });

    it('rejects HopFirst combined with MaxPaths > 1 at GraphEngine and CanonGraphEngine with explicit error results (Finding 318)', async () => {
        await setup();
        const detailed = await GraphEngine.Instance.FindPathsDetailed(
            'Finance Canon',
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_A_REV_ID },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Strategy: 'HopFirst', MaxPaths: 3 },
            analyst,
            provider,
        );
        expect(detailed.Paths).toEqual([]);
        expect(detailed.InvalidParameterMessage).toContain('HopFirst');

        const detailedSpy = vi.spyOn(GraphEngine.Instance, 'FindPathsDetailed');
        const betweenRes = await CanonGraphEngine.Instance.FindPathBetween(
            'Finance Canon',
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { Strategy: 'HopFirst', MaxPaths: 3 },
            analyst,
            provider,
        );
        expect(betweenRes.Status).toBe('InvalidParameter');
        expect(betweenRes.Path.Message).toContain('HopFirst');

        const acrossRes = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            ['Finance Canon'],
            { Concept: 'Revenue' },
            { EntityName: 'MJ: Queries', RecordID: QUERY_A_ID },
            { MaxPaths: 2 },
            analyst,
            provider,
        );
        expect(acrossRes.Status).toBe('InvalidParameter');
        expect(acrossRes.Path.Message).toContain('HopFirst');
        expect(detailedSpy).not.toHaveBeenCalled();
    });
});
