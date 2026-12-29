import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { GraphEngine } from '../../graph/GraphEngine';
import type { MJGraphEntity } from '../../generated/entity_subclasses';
import { CanonMetadataRows, FakeGraphProvider, IDS, MakeUser, StandardEntitySpecs, type FakeRow } from './graphTestFixtures';

const TEST_GRAPH_ID = '50000000-0000-4000-8000-000000000001';
const TEST_CONCEPT_ID = '50000000-0000-4000-8000-000000000010';
const TEST_EDGE_ID = '50000000-0000-4000-8000-000000000020';

class TransientThrowGraphProvider extends FakeGraphProvider {
    public ThrowNextConceptRead = false;
    public ThrowNextEdgeRead = false;
    public ConceptReadAttempts = 0;
    public EdgeReadAttempts = 0;

    public constructor() {
        super(StandardEntitySpecs());
        const base = CanonMetadataRows();
        this.Reset(
            {
                ...base,
                'MJ: Graphs': [
                    {
                        ID: TEST_GRAPH_ID,
                        Name: 'Recovery Test Graph',
                        GraphTypeID: IDS.GraphTypeCanon,
                        LoadMode: 'Preload',
                        Status: 'Active',
                        StaleMemberPolicy: 'Hide',
                    },
                ],
                'MJ: Graph Edge Providers': [],
                'MJ: Graph Concepts': [
                    {
                        ID: TEST_CONCEPT_ID,
                        GraphID: TEST_GRAPH_ID,
                        Name: 'Recovered Concept',
                        Status: 'Approved',
                        Origin: 'Declared',
                    },
                ],
                'MJ: Graph Edges': [
                    {
                        ID: TEST_EDGE_ID,
                        GraphID: TEST_GRAPH_ID,
                        EdgeTypeID: IDS.EdgeTypeRelated,
                        SourceEntityID: IDS.ConceptMeta,
                        SourceRecordID: TEST_CONCEPT_ID,
                        TargetEntityID: IDS.ConceptMeta,
                        TargetRecordID: TEST_CONCEPT_ID,
                        Weight: 1.0,
                        Origin: 'Declared',
                        Status: 'Approved',
                        Confidence: 1.0,
                        AuthorityTierID: null,
                    },
                ],
            },
            StandardEntitySpecs(),
        );
    }

    public ResetCounters(): void {
        this.ThrowNextConceptRead = false;
        this.ThrowNextEdgeRead = false;
        this.ConceptReadAttempts = 0;
        this.EdgeReadAttempts = 0;
    }

    public override async RunView<T = FakeRow>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> {
        if (params.EntityName === 'MJ: Graph Concepts') {
            this.ConceptReadAttempts++;
            if (this.ThrowNextConceptRead) {
                this.ThrowNextConceptRead = false;
                throw new Error('transient concept query error');
            }
        }
        if (params.EntityName === 'MJ: Graph Edges') {
            this.EdgeReadAttempts++;
            if (this.ThrowNextEdgeRead) {
                this.ThrowNextEdgeRead = false;
                throw new Error('transient edge query error');
            }
        }
        return super.RunView<T>(params, user);
    }
}

const sharedProvider = new TransientThrowGraphProvider();

describe('GraphEngine in-flight read cleanup on transient RunView errors', () => {
    afterEach(() => {
        sharedProvider.ResetCounters();
        GraphEngine.Instance.UnloadGraph(TEST_GRAPH_ID);
        vi.restoreAllMocks();
    });

    it('clears conceptLoadReads and retries EnsureGraphConceptsLoaded after a RunView throw', async () => {
        const user = MakeUser('user-a', ['Analyst']);
        const mp = sharedProvider as unknown as IMetadataProvider;

        await GraphEngine.Instance.Config(true, user, mp);
        GraphEngine.Instance.UnloadGraph(TEST_GRAPH_ID);
        sharedProvider.ResetCounters();

        sharedProvider.ThrowNextConceptRead = true;
        const firstResult = await GraphEngine.Instance.EnsureGraphConceptsLoaded(TEST_GRAPH_ID, user, mp);
        expect(firstResult).toEqual([]);
        expect(sharedProvider.ConceptReadAttempts).toBe(1);

        // Next call must retry instead of returning a stuck rejected Promise.
        const secondResult = await GraphEngine.Instance.EnsureGraphConceptsLoaded(TEST_GRAPH_ID, user, mp);
        expect(sharedProvider.ConceptReadAttempts).toBe(2);
        expect(secondResult).toHaveLength(1);
        expect(secondResult[0].ID).toBe(TEST_CONCEPT_ID);
    });

    it('clears preloadReads and retries preloadedEdgesOf after a RunView throw', async () => {
        const user = MakeUser('user-a', ['Analyst']);
        const mp = sharedProvider as unknown as IMetadataProvider;

        await GraphEngine.Instance.Config(true, user, mp);
        GraphEngine.Instance.UnloadGraph(TEST_GRAPH_ID);
        sharedProvider.ResetCounters();

        const graph = GraphEngine.Instance.Graphs.find((g) => g.ID === TEST_GRAPH_ID) as MJGraphEntity;
        expect(graph).toBeDefined();

        sharedProvider.ThrowNextEdgeRead = true;
        const firstLoaded = await GraphEngine.Instance['preloadedEdgesOf'](graph);
        expect(firstLoaded).toBeNull();
        expect(sharedProvider.EdgeReadAttempts).toBe(1);

        // Next call must retry instead of returning a stuck rejected Promise.
        const secondLoaded = await GraphEngine.Instance['preloadedEdgesOf'](graph);
        expect(sharedProvider.EdgeReadAttempts).toBe(2);
        expect(secondLoaded).not.toBeNull();
        expect(secondLoaded?.EdgeIds.Has(TEST_EDGE_ID)).toBe(true);
    });

    it('clears in-flight maps in finally even if internal readers reject directly', async () => {
        const user = MakeUser('user-a', ['Analyst']);
        const mp = sharedProvider as unknown as IMetadataProvider;

        await GraphEngine.Instance.Config(true, user, mp);
        GraphEngine.Instance.UnloadGraph(TEST_GRAPH_ID);
        sharedProvider.ResetCounters();

        const graph = GraphEngine.Instance.Graphs.find((g) => g.ID === TEST_GRAPH_ID) as MJGraphEntity;

        const conceptSpy = vi.spyOn(GraphEngine.Instance as unknown as { readGraphConcepts: () => Promise<unknown> }, 'readGraphConcepts')
            .mockRejectedValueOnce(new Error('unexpected concept reader error'));
        await expect(GraphEngine.Instance.EnsureGraphConceptsLoaded(TEST_GRAPH_ID, user, mp)).rejects.toThrow('unexpected concept reader error');
        conceptSpy.mockRestore();

        const conceptsAfter = await GraphEngine.Instance.EnsureGraphConceptsLoaded(TEST_GRAPH_ID, user, mp);
        expect(conceptsAfter).toHaveLength(1);

        const edgeSpy = vi.spyOn(GraphEngine.Instance as unknown as { readPreloadedEdges: () => Promise<unknown> }, 'readPreloadedEdges')
            .mockRejectedValueOnce(new Error('unexpected edge reader error'));
        await expect(GraphEngine.Instance['preloadedEdgesOf'](graph)).rejects.toThrow('unexpected edge reader error');
        edgeSpy.mockRestore();

        const edgesAfter = await GraphEngine.Instance['preloadedEdgesOf'](graph);
        expect(edgesAfter?.EdgeIds.Has(TEST_EDGE_ID)).toBe(true);
    });
});
