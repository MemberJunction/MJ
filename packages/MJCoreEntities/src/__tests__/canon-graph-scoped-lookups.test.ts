/**
 * Falsifiable unit tests for Slice 1.2: Graph-Scoped Concept Lookups By Name
 * (Zero Cross-Graph Default, No Draft Shadowing).
 *
 * Covers AC-1.2-1, AC-1.2-2, and AC-1.2-3 across:
 *   - ExplainConcept (options + positional backward compat, Draft/Proposed/RLS non-shadowing, AudienceReaders, owning graph)
 *   - CanonContext (explicit GraphName/GraphNames, fail-closed unknown/inactive, owning-graph seed grouping)
 *   - FindConcepts, ResolveConcepts, ResolveGraphEndpoint, ExplainEntity, RenderCanonDocument
 *   - CanonGraphExpansionService (ResolveSeeds owning-graph tagging, Expand per-graph seed filtering & fail-closed)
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
const restrictedReader = MakeUser('u-reader', ['Analyst']);
const provider = new FakeGraphProvider();

const GRAPH_FINANCE_ID = '11111111-1111-4111-8111-111111111201';
const GRAPH_SALES_ID = '11111111-1111-4111-8111-111111111202';
const GRAPH_INACTIVE_ID = '11111111-1111-4111-8111-111111111203';

const CONCEPT_FIN_SHARED_ID = '77777777-7777-4777-8777-777777771201';
const CONCEPT_SALES_SHARED_ID = '77777777-7777-4777-8777-777777771202';
const CONCEPT_FIN_DRAFT_ID = '77777777-7777-4777-8777-777777771203';
const CONCEPT_FIN_PROPOSED_ID = '77777777-7777-4777-8777-777777771204';
const CONCEPT_FIN_BUDGET_ID = '77777777-7777-4777-8777-777777771205';
const CONCEPT_SALES_PIPE_ID = '77777777-7777-4777-8777-777777771206';

const QUERY_FINANCE_ID = '66666666-6666-4666-8666-666666661201';
const QUERY_SALES_ID = '66666666-6666-4666-8666-666666661202';

function baseDualGraphRows(): Record<string, FakeRow[]> {
    const base = CanonMetadataRows();
    return {
        ...base,
        'MJ: Graphs': [
            { ID: IDS.GraphCanon, Name: 'MJ Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
            { ID: GRAPH_FINANCE_ID, Name: 'Finance', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
            { ID: GRAPH_SALES_ID, Name: 'Sales', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
            { ID: GRAPH_INACTIVE_ID, Name: 'Archived Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Disabled' },
        ],
        'MJ: Graph Concepts': [
            {
                ID: CONCEPT_FIN_SHARED_ID,
                GraphID: GRAPH_FINANCE_ID,
                Graph: 'Finance',
                Name: 'Active Customer',
                Synonyms: JSON.stringify(['Paying Account']),
                Description: 'Finance definition of Active Customer',
                Specification: 'Recognized invoice within 90 days',
                AuthorityTier: 'CFO Approved',
                ConceptType: 'Term',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_SALES_SHARED_ID,
                GraphID: GRAPH_SALES_ID,
                Graph: 'Sales',
                Name: 'Active Customer',
                Synonyms: JSON.stringify(['Open Opportunity Account']),
                Description: 'Sales definition of Active Customer',
                Specification: 'Account with open CRM pipeline stage',
                AuthorityTier: 'CRO Approved',
                ConceptType: 'Term',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_FIN_BUDGET_ID,
                GraphID: GRAPH_FINANCE_ID,
                Graph: 'Finance',
                Name: 'Budget Variance',
                Synonyms: null,
                Description: 'Actual minus planned spend',
                Specification: 'Actuals - Budget',
                AuthorityTier: 'CFO Approved',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
            {
                ID: CONCEPT_SALES_PIPE_ID,
                GraphID: GRAPH_SALES_ID,
                Graph: 'Sales',
                Name: 'Pipeline Velocity',
                Synonyms: null,
                Description: 'Qualified deal throughput',
                Specification: 'Weighted pipeline / cycle days',
                AuthorityTier: 'CRO Approved',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
        ],
        'MJ: Graph Edges': [
            StoredEdge(GRAPH_FINANCE_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_FINANCE_ID), NODE.Concept(CONCEPT_FIN_SHARED_ID), 0.95),
            StoredEdge(GRAPH_SALES_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_SALES_ID), NODE.Concept(CONCEPT_SALES_SHARED_ID), 0.95),
            StoredEdge(GRAPH_SALES_ID, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(CONCEPT_SALES_SHARED_ID), NODE.Account('sales-acct'), 0.85),
            StoredEdge(GRAPH_FINANCE_ID, IDS.EdgeTypeDescribes, 'Describes', NODE.Entity(IDS.Invoices), NODE.Concept(CONCEPT_FIN_SHARED_ID), 0.9),
            StoredEdge(GRAPH_SALES_ID, IDS.EdgeTypeDescribes, 'Describes', NODE.Entity(IDS.Invoices), NODE.Concept(CONCEPT_SALES_SHARED_ID), 0.9),
            StoredEdge(GRAPH_FINANCE_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_FINANCE_ID), NODE.Concept(CONCEPT_FIN_BUDGET_ID), 0.9),
            StoredEdge(GRAPH_SALES_ID, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(QUERY_SALES_ID), NODE.Concept(CONCEPT_SALES_PIPE_ID), 0.9),
        ],
        Accounts: [{ ID: 'sales-acct', Name: 'Sales Account' }],
    };
}

async function setupProvider(
    mutate?: (rows: Record<string, FakeRow[]>) => void,
    entityRules?: Parameters<typeof StandardEntitySpecs>[0],
    user: UserInfo = analyst,
): Promise<FakeGraphProvider> {
    const rows = baseDualGraphRows();
    if (mutate) {
        mutate(rows);
    }
    provider.Reset(rows, entityRules ? StandardEntitySpecs(entityRules) : StandardEntitySpecs());
    await GraphEngine.Instance.Config(true, user, provider);
    return provider;
}

describe('Slice 1.2: Graph-Scoped Concept Lookups By Name', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        const queries = await Promise.all([
            MakeFakeApprovedQuery({ ID: QUERY_FINANCE_ID, Name: 'Finance Customer Query' }),
            MakeFakeApprovedQuery({ ID: QUERY_SALES_ID, Name: 'Sales Customer Query' }),
        ]);
        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
        vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => queries.find((q) => q.ID === id));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('AC-1.2-1: Zero cross-graph bleed & fail-closed on unknown/inactive explicit graph names', () => {
        it('ExplainConcept resolves identically named concepts strictly to the requested graph and fails closed on unknown/inactive graphs', async () => {
            await setupProvider();

            const finance = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphName: 'Finance' });
            expect(finance.Status).toBe('Matched');
            expect(finance.Explanation).not.toBeNull();
            expect(finance.Explanation?.Concept.RecordID).toBe(CONCEPT_FIN_SHARED_ID);
            expect(finance.Explanation?.GraphName).toBe('Finance');
            expect(finance.Explanation?.GraphID).toBe(GRAPH_FINANCE_ID);
            expect(finance.Explanation?.Specification).toBe('Recognized invoice within 90 days');
            expect(finance.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(true);
            expect(finance.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(false);

            const sales = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphName: 'Sales' });
            expect(sales.Status).toBe('Matched');
            expect(sales.Explanation).not.toBeNull();
            expect(sales.Explanation?.Concept.RecordID).toBe(CONCEPT_SALES_SHARED_ID);
            expect(sales.Explanation?.GraphName).toBe('Sales');
            expect(sales.Explanation?.GraphID).toBe(GRAPH_SALES_ID);
            expect(sales.Explanation?.Specification).toBe('Account with open CRM pipeline stage');
            expect(sales.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(true);
            expect(sales.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(false);

            // Cross-graph ID lookup must fail closed when scoped to the other graph
            expect((await CanonGraphEngine.Instance.ExplainConcept(CONCEPT_SALES_SHARED_ID, analyst, { GraphName: 'Finance' })).Status).toBe('NoMatch');

            // Unknown, inactive, or blank explicit graphs fail closed
            expect((await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphName: 'NonExistentGraph' })).Status).toBe('NoMatch');
            expect((await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphName: 'Archived Canon' })).Status).toBe('NoMatch');
            expect((await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphName: '   ' })).Status).toBe('NoMatch');
            expect((await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphNames: [] })).Status).toBe('NoMatch');
        });

        it('D52: unscoped ExplainConcept with the same approved name in two graphs returns Ambiguous with every visible match and its graph, never silently picking one', async () => {
            await setupProvider();

            // Two graphs (Finance & Sales, neither MJ Canon), no graph given -> Ambiguous with BOTH
            const ambiguous = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst);
            expect(ambiguous.Status).toBe('Ambiguous');
            expect(ambiguous.Explanation).toBeNull();
            expect(ambiguous.Candidates).toHaveLength(2);
            expect(ambiguous.Candidates.map((c) => ({ id: c.Node.RecordID, graph: c.GraphName }))).toEqual([
                { id: CONCEPT_FIN_SHARED_ID, graph: 'Finance' },
                { id: CONCEPT_SALES_SHARED_ID, graph: 'Sales' },
            ]);

            // Even if one of the graphs IS 'MJ Canon', unscoped lookup must NOT prefer MJ Canon silently
            const canonConceptId = '77777777-7777-4777-8777-777777771299';
            await setupProvider((rows) => {
                rows['MJ: Graph Concepts'].push({
                    ID: canonConceptId,
                    GraphID: IDS.GraphCanon,
                    Graph: 'MJ Canon',
                    Name: 'Active Customer',
                    Synonyms: null,
                    Description: 'Primary Canon definition',
                    Specification: 'Primary spec',
                    AuthorityTier: 'BoardPolicy',
                    ConceptType: 'Term',
                    Status: 'Approved',
                });
            });
            const threeWay = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst);
            expect(threeWay.Status).toBe('Ambiguous');
            expect(threeWay.Explanation).toBeNull();
            expect(threeWay.Candidates).toHaveLength(3);
            expect(threeWay.Candidates.map((c) => c.GraphName).sort()).toEqual(['Finance', 'MJ Canon', 'Sales']);

            // D52 / D44: hiding Finance & MJ Canon from caller leaves 1 visible match -> Matched (NOT Ambiguous)
            provider.HiddenFor[analyst.ID] = [
                `MJ: Graph Concepts|${CONCEPT_FIN_SHARED_ID}`,
                `MJ: Graph Concepts|${canonConceptId}`,
            ];
            const singleVisible = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst);
            expect(singleVisible.Status).toBe('Matched');
            expect(singleVisible.Explanation?.Concept.RecordID).toBe(CONCEPT_SALES_SHARED_ID);
            expect(singleVisible.Explanation?.GraphName).toBe('Sales');
            expect(singleVisible.Candidates).toEqual([]);
        });

        it('FindConcepts, ResolveConcepts, and ResolveGraphEndpoint isolate Graph A vs Graph B and fail closed on unknown/inactive graphs', async () => {
            await setupProvider();

            const finFound = await CanonGraphEngine.Instance.FindConcepts('Active Customer', analyst, { GraphNames: ['Finance'] });
            expect(finFound.map((n) => n.RecordID)).toEqual([CONCEPT_FIN_SHARED_ID]);

            const salesFound = await CanonGraphEngine.Instance.FindConcepts('Active Customer', analyst, { GraphName: 'Sales' });
            expect(salesFound.map((n) => n.RecordID)).toEqual([CONCEPT_SALES_SHARED_ID]);

            expect(await CanonGraphEngine.Instance.FindConcepts('Active Customer', analyst, { GraphNames: ['NonExistentGraph'] })).toEqual([]);
            expect(await CanonGraphEngine.Instance.FindConcepts('Active Customer', analyst, { GraphNames: ['Archived Canon'] })).toEqual([]);

            const finRes = await CanonGraphEngine.Instance.ResolveConcepts('Active Customer', analyst, { GraphNames: ['Finance'] });
            expect(finRes.Status).toBe('Matched');
            expect(finRes.Matches.map((m) => m.Node.RecordID)).toEqual([CONCEPT_FIN_SHARED_ID]);

            // Unscoped across Finance + Sales sees both exact matches -> Ambiguous
            const bothRes = await CanonGraphEngine.Instance.ResolveConcepts('Active Customer', analyst);
            expect(bothRes.Status).toBe('Ambiguous');
            expect(bothRes.Candidates).toHaveLength(2);

            const epFin = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: 'Active Customer' }, 'Finance', analyst);
            expect(epFin).toEqual({
                Status: 'Resolved',
                Node: { EntityName: 'MJ: Graph Concepts', EntityID: IDS.ConceptMeta, RecordID: CONCEPT_FIN_SHARED_ID },
                Candidates: [],
                Match: expect.objectContaining({ GraphName: 'Finance', Status: 'Approved' }),
            });
            const epSales = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: 'Active Customer' }, 'Sales', analyst);
            expect(epSales.Node?.RecordID).toBe(CONCEPT_SALES_SHARED_ID);
            expect((await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: 'Active Customer' }, 'Archived Canon', analyst)).Status).toBe('NotFound');
            expect((await CanonGraphEngine.Instance.ResolveGraphEndpoint({ EntityName: 'Invoices', RecordID: 'inv-1' }, 'NonExistentGraph', analyst)).Status).toBe('NotFound');
        });

        it('ExplainEntity and RenderCanonDocument honor explicit graph scope and fail closed on unknown/inactive graphs', async () => {
            await setupProvider();

            const finEntity = await CanonGraphEngine.Instance.ExplainEntity('Invoices', analyst, { GraphName: 'Finance' });
            expect(finEntity.DescribedConcepts.map((c) => c.RecordID)).toEqual([CONCEPT_FIN_SHARED_ID]);
            expect(finEntity.MeasuringQueries.map((q) => q.RecordID)).toEqual([QUERY_FINANCE_ID]);

            const salesEntity = await CanonGraphEngine.Instance.ExplainEntity('Invoices', analyst, { GraphName: 'Sales' });
            expect(salesEntity.DescribedConcepts.map((c) => c.RecordID)).toEqual([CONCEPT_SALES_SHARED_ID]);
            expect(salesEntity.MeasuringQueries.map((q) => q.RecordID)).toEqual([QUERY_SALES_ID]);

            const unknownEntity = await CanonGraphEngine.Instance.ExplainEntity('Invoices', analyst, { GraphName: 'NonExistentGraph' });
            expect(unknownEntity.DescribedConcepts).toEqual([]);
            expect(unknownEntity.Edges).toEqual([]);

            const archivedEntity = await CanonGraphEngine.Instance.ExplainEntity('Invoices', analyst, { GraphName: 'Archived Canon' });
            expect(archivedEntity.DescribedConcepts).toEqual([]);

            const finDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { GraphName: 'Finance', Question: 'Active Customer' });
            expect(finDoc).toContain('Recognized invoice within 90 days');
            expect(finDoc).not.toContain('Account with open CRM pipeline stage');

            const salesDoc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { GraphName: 'Sales', Question: 'Active Customer' });
            expect(salesDoc).toContain('Account with open CRM pipeline stage');
            expect(salesDoc).not.toContain('Recognized invoice within 90 days');

            expect(await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { GraphName: 'NonExistentGraph' })).toBe('');
            expect(await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { GraphName: 'Archived Canon' })).toBe('');
            expect(await CanonGraphEngine.Instance.RenderCanonDocument(analyst, { GraphName: '   ' })).toBe('');
        });

        it('CanonGraphExpansionService tags seeds with owning graph and prevents cross-graph concept seed bleed on Expand', async () => {
            await setupProvider();
            const service = CanonGraphEngine.Instance.AsExpansionService();

            const multiSeeds = await service.ResolveSeeds('Active Customer', ['Finance', 'Sales'], analyst);
            expect(multiSeeds).toHaveLength(2);
            const finSeed = multiSeeds.find((s) => s.RecordID === CONCEPT_FIN_SHARED_ID);
            const salesSeed = multiSeeds.find((s) => s.RecordID === CONCEPT_SALES_SHARED_ID);
            expect(finSeed?.GraphName).toBe('Finance');
            expect(salesSeed?.GraphName).toBe('Sales');

            expect(await service.ResolveSeeds('Active Customer', ['NonExistentGraph'], analyst)).toEqual([]);
            expect(await service.ResolveSeeds('Active Customer', ['Archived Canon'], analyst)).toEqual([]);

            // Passing a Sales concept seed into an Expand call scoped strictly to Finance must NOT admit the Sales concept
            const crossBleed = await service.Expand(
                { Seeds: [{ EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_SALES_SHARED_ID }], GraphNames: ['Finance'], MaxDepth: 2 },
                analyst,
            );
            expect(crossBleed.Nodes).toEqual([]);
            expect(crossBleed.Seeds).toEqual([]);

            // Unscoped Expand uses each seed's owning graph rather than collapsing into primary 'MJ Canon'
            const expandedMulti = await service.Expand({ Seeds: multiSeeds, MaxDepth: 2 }, analyst);
            expect(expandedMulti.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID && n.GraphName === 'Finance')).toBe(true);
            expect(expandedMulti.Nodes.some((n) => n.RecordID === QUERY_SALES_ID && n.GraphName === 'Sales')).toBe(true);
        });
    });

    describe('AC-1.2-2: No Draft/Proposed/unreadable shadowing & ExplainConcept backward compatibility', () => {
        it('Draft and Proposed concepts in earlier graphs never shadow an Approved concept of the same name', async () => {
            const draftGraphId = '11111111-1111-4111-8111-111111111204';
            const proposedGraphId = '11111111-1111-4111-8111-111111111205';
            await setupProvider((rows) => {
                // Respect UQ_GraphConcept_GraphID_Name: Draft and Proposed live in distinct active graphs
                // placed BEFORE Finance in cached array order.
                rows['MJ: Graphs'] = [
                    { ID: draftGraphId, Name: 'Draft Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
                    { ID: proposedGraphId, Name: 'Proposed Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
                    ...rows['MJ: Graphs'],
                ];
                const approvedFinance = rows['MJ: Graph Concepts'].find((r) => r['ID'] === CONCEPT_FIN_SHARED_ID)!;
                const draftEarlier: FakeRow = {
                    ...approvedFinance,
                    ID: CONCEPT_FIN_DRAFT_ID,
                    GraphID: draftGraphId,
                    Graph: 'Draft Canon',
                    Specification: 'DRAFT MUST NOT SHADOW',
                    Status: 'Draft',
                };
                const proposedEarlier: FakeRow = {
                    ...approvedFinance,
                    ID: CONCEPT_FIN_PROPOSED_ID,
                    GraphID: proposedGraphId,
                    Graph: 'Proposed Canon',
                    Specification: 'PROPOSED MUST NOT SHADOW APPROVED',
                    Status: 'Proposed',
                };
                rows['MJ: Graph Concepts'] = [
                    draftEarlier,
                    proposedEarlier,
                    ...rows['MJ: Graph Concepts'],
                ];
            });

            const scope = ['Draft Canon', 'Proposed Canon', 'Finance'];
            // Default (includeProposed = false): skips Draft & Proposed, resolves Approved
            const explainedDefault = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, { GraphNames: scope });
            expect(explainedDefault.Status).toBe('Matched');
            expect(explainedDefault.Explanation?.Concept.RecordID).toBe(CONCEPT_FIN_SHARED_ID);
            expect(explainedDefault.Explanation?.Specification).toBe('Recognized invoice within 90 days');

            // With IncludeProposed = true: an Approved name in Finance and a Proposed one in Proposed Canon are in
            // different graphs, so BOTH come back flagged as ambiguous, each with its graph and status (D52 / Finding 56).
            // The Draft row is never visible, so it never appears.
            const explainedWithProposed = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, {
                GraphNames: scope,
                IncludeProposed: true,
            });
            expect(explainedWithProposed.Status).toBe('Ambiguous');
            expect(explainedWithProposed.Explanation).toBeNull();
            expect(explainedWithProposed.Matches.map((m) => m.Node.RecordID).sort()).toEqual([CONCEPT_FIN_SHARED_ID, CONCEPT_FIN_PROPOSED_ID].sort());
            expect(explainedWithProposed.Matches.find((m) => m.Node.RecordID === CONCEPT_FIN_PROPOSED_ID)?.Status).toBe('Proposed');
            expect(explainedWithProposed.Matches.find((m) => m.Node.RecordID === CONCEPT_FIN_SHARED_ID)?.Status).toBe('Approved');
            expect(explainedWithProposed.Matches.some((m) => m.Node.RecordID === CONCEPT_FIN_DRAFT_ID)).toBe(false);
        });

        it('an unreadable Approved concept appearing earlier in cache never shadows a readable Approved concept, and forwards AudienceReaders + owning graph', async () => {
            const provider = await setupProvider((rows) => {
                // Blank the view-joined Graph string to verify owning graph resolves from GraphID -> Graph.Name (not ResolvePrimaryCanonGraphName)
                rows['MJ: Graph Concepts'] = rows['MJ: Graph Concepts'].map((r) => ({ ...r, Graph: '' }));
            });

            // Hide Finance's Active Customer from analyst -> unscoped lookup skips Finance's row and resolves Sales's readable Approved row (not ambiguous)
            provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${CONCEPT_FIN_SHARED_ID}`];
            const explained = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst);
            expect(explained.Status).toBe('Matched');
            expect(explained.Explanation?.Concept.RecordID).toBe(CONCEPT_SALES_SHARED_ID);
            expect(explained.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(true);

            // Reset analyst visibility, hide Finance's Active Customer from restrictedReader -> AudienceReaders skips Finance and resolves Sales
            provider.HiddenFor[analyst.ID] = [];
            provider.HiddenFor[restrictedReader.ID] = [`MJ: Graph Concepts|${CONCEPT_FIN_SHARED_ID}`];
            const withAudience = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, {
                AudienceReaders: [restrictedReader],
            });
            expect(withAudience.Status).toBe('Matched');
            expect(withAudience.Explanation?.Concept.RecordID).toBe(CONCEPT_SALES_SHARED_ID);

            // AudienceReaders also propagates into Subgraph neighbor filtering
            provider.HiddenFor[restrictedReader.ID] = ['Accounts|sales-acct'];
            const neighborHiddenForReader = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, {
                GraphName: 'Sales',
                AudienceReaders: [restrictedReader],
            });
            expect(neighborHiddenForReader.Status).toBe('Matched');
            expect(neighborHiddenForReader.Explanation?.Concept.RecordID).toBe(CONCEPT_SALES_SHARED_ID);
            expect(neighborHiddenForReader.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === 'sales-acct')).toBe(false);
            const neighborVisibleAlone = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst, {
                GraphName: 'Sales',
            });
            expect(neighborVisibleAlone.Status).toBe('Matched');
            expect(neighborVisibleAlone.Explanation?.Subgraph.Nodes.some((n) => n.RecordID === 'sales-acct')).toBe(true);
        });

        it('preserves positional backward compatibility ExplainConcept(name, user, provider, includeProposed)', async () => {
            const provider = await setupProvider((rows) => {
                const approvedFinance = rows['MJ: Graph Concepts'].find((r) => r['ID'] === CONCEPT_FIN_SHARED_ID)!;
                rows['MJ: Graph Concepts'] = [
                    {
                        ...approvedFinance,
                        ID: CONCEPT_FIN_PROPOSED_ID,
                        Name: 'Proposed Only Metric',
                        Specification: 'Proposed formula',
                        Status: 'Proposed',
                    },
                ];
            });

            expect((await CanonGraphEngine.Instance.ExplainConcept('Proposed Only Metric', analyst, provider, false)).Status).toBe('NoMatch');
            const explained = await CanonGraphEngine.Instance.ExplainConcept('Proposed Only Metric', analyst, provider, true);
            expect(explained.Status).toBe('Matched');
            expect(explained.Explanation?.Concept.RecordID).toBe(CONCEPT_FIN_PROPOSED_ID);
            expect(explained.Explanation?.Specification).toBe('Proposed formula');
            // Expands in Finance (not primary MJ Canon)
            expect(explained.Explanation?.Concept.Label).toBe('Proposed Only Metric');
            expect(explained.Explanation?.GraphName).toBe('Finance');
        });
    });

    describe('AC-1.2-3: CanonContext groups seeds by owning graph instead of collapsing into primary canon', () => {
        it('expands matched seeds from Finance and Sales in their own owning graphs even when MJ Canon is primary', async () => {
            await setupProvider();

            // Question mentions concepts in Finance ('Budget Variance') and Sales ('Pipeline Velocity'), neither in 'MJ Canon'
            const ctx = await CanonGraphEngine.Instance.CanonContext('How do Budget Variance and Pipeline Velocity relate?', { Depth: 1 }, analyst);
            expect(ctx.Nodes.some((n) => n.RecordID === CONCEPT_FIN_BUDGET_ID)).toBe(true);
            expect(ctx.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(true);
            expect(ctx.Nodes.some((n) => n.RecordID === CONCEPT_SALES_PIPE_ID)).toBe(true);
            expect(ctx.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(true);
        });

        it('scopes CanonContext strictly to explicit GraphName / GraphNames and fails closed on unknown or inactive graphs', async () => {
            await setupProvider();

            const finOnly = await CanonGraphEngine.Instance.CanonContext('Active Customer', { GraphName: 'Finance', Depth: 1 }, analyst);
            expect(finOnly.Nodes.some((n) => n.RecordID === CONCEPT_FIN_SHARED_ID)).toBe(true);
            expect(finOnly.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(true);
            expect(finOnly.Nodes.some((n) => n.RecordID === CONCEPT_SALES_SHARED_ID)).toBe(false);
            expect(finOnly.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(false);

            const both = await CanonGraphEngine.Instance.CanonContext('Active Customer', { GraphNames: ['Finance', 'Sales'], Depth: 1 }, analyst);
            expect(both.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(true);
            expect(both.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(true);

            expect(await CanonGraphEngine.Instance.CanonContext('Active Customer', { GraphNames: ['NonExistentGraph'], Depth: 1 }, analyst)).toEqual({
                Nodes: [],
                Edges: [],
            });
            expect(await CanonGraphEngine.Instance.CanonContext('Active Customer', { GraphName: 'Archived Canon', Depth: 1 }, analyst)).toEqual({
                Nodes: [],
                Edges: [],
            });
            expect(await CanonGraphEngine.Instance.CanonContext('Active Customer', { GraphName: '', Depth: 1 }, analyst)).toEqual({
                Nodes: [],
                Edges: [],
            });
        });

        it('Finding 66: unscoped default scope only includes active Canon graphs the caller can read, and returns NoMatch with no names when none are readable', async () => {
            await setupProvider(undefined, { 'MJ: Graphs': { ReadRoles: 'all', RowFiltered: true } });
            // Hide Sales and MJ Canon graph rows from analyst so only Finance is readable
            provider.HiddenFor[analyst.ID] = [`MJ: Graphs|${GRAPH_SALES_ID}`, `MJ: Graphs|${IDS.GraphCanon}`];

            const readableGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(undefined, analyst);
            expect(readableGraphs.map((g) => g.Name)).toEqual(['Finance']);

            const resolved = await CanonGraphEngine.Instance.ResolveConcepts('Active Customer', analyst);
            expect(resolved.Status).toBe('Matched');
            expect(resolved.Matches).toHaveLength(1);
            expect(resolved.Matches[0].GraphName).toBe('Finance');

            const explained = await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst);
            expect(explained.Status).toBe('Matched');
            expect(explained.Explanation?.GraphName).toBe('Finance');
            expect(explained.Explanation?.Concept.RecordID).toBe(CONCEPT_FIN_SHARED_ID);

            const ctxOneReadable = await CanonGraphEngine.Instance.CanonContext('Active Customer', { Depth: 1 }, analyst);
            expect(ctxOneReadable.Nodes.some((n) => n.RecordID === QUERY_FINANCE_ID)).toBe(true);
            expect(ctxOneReadable.Nodes.some((n) => n.RecordID === QUERY_SALES_ID)).toBe(false);

            // Hide Finance too -> zero readable graphs -> NoMatch across every method without leaking names
            provider.HiddenFor[analyst.ID].push(`MJ: Graphs|${GRAPH_FINANCE_ID}`);
            expect(await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(undefined, analyst)).toEqual([]);
            expect((await CanonGraphEngine.Instance.ResolveConcepts('Active Customer', analyst)).Status).toBe('NoMatch');
            expect((await CanonGraphEngine.Instance.ExplainConcept('Active Customer', analyst)).Status).toBe('NoMatch');
            expect(await CanonGraphEngine.Instance.CanonContext('Active Customer', { Depth: 1 }, analyst)).toEqual({ Nodes: [], Edges: [] });
            const entityExplained = await CanonGraphEngine.Instance.ExplainEntity('Invoices', analyst);
            expect(entityExplained.DescribedConcepts).toEqual([]);
        });
    });
});
