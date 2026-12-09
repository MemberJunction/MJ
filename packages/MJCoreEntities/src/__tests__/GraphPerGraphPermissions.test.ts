/**
 * Wave 3 Slice 3.2 unit tests:
 * Per-graph Read / Use / Approve enforcement in `GraphEngine` and `CanonGraphEngine` (D3 / 5b / Frozen Test #5).
 * Verifies that a user without `Read` on a graph cannot resolve it by name, traverse it, or distinguish
 * it from a nonexistent graph.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { GraphEngine, CanonGraphEngine } from '../index';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    StandardEntitySpecs,
} from './graph/graphTestFixtures';

const ENT_GRAPH_PERMISSIONS_ID = '22222222-2222-4222-8222-222222222299';
const CONCEPT_B1_ID = '77777777-7777-4777-8777-777777777791';
const CONCEPT_B2_ID = '77777777-7777-4777-8777-777777777792';

describe('Per-graph Read / Use / Approve enforcement in GraphEngine & CanonGraphEngine (Frozen Test #5)', () => {
    const alice = MakeUser('88888888-8888-4000-8000-000000000001', ['UI']);
    const owner = MakeUser('88888888-8888-4000-8000-000000000002', ['UI'], 'Owner');
    let provider: FakeGraphProvider;

    beforeEach(async () => {
        const specs = [
            ...StandardEntitySpecs(),
            {
                ID: ENT_GRAPH_PERMISSIONS_ID,
                Name: 'MJ: Graph Permissions',
                Fields: [
                    { ID: 'gp-f1', Name: 'GraphID' },
                    { ID: 'gp-f2', Name: 'UserID' },
                    { ID: 'gp-f3', Name: 'RoleID' },
                    { ID: 'gp-f4', Name: 'PermissionLevel' },
                ],
                Rule: { ReadRoles: 'all' as const },
            },
        ];
        provider = new FakeGraphProvider(specs);
        const base = CanonMetadataRows();
        provider.Reset({
            ...base,
            'MJ: Graph Concepts': [
                ...base['MJ: Graph Concepts'],
                {
                    ID: CONCEPT_B1_ID,
                    GraphID: IDS.GraphNetwork,
                    Name: 'Secret Margin',
                    Status: 'Approved',
                    Description: 'Private to Member Network',
                },
                {
                    ID: CONCEPT_B2_ID,
                    GraphID: IDS.GraphNetwork,
                    Name: 'Secret Forecast',
                    Status: 'Approved',
                    Description: 'Private to Member Network',
                },
            ],
            'MJ: Graph Edges': [
                {
                    ID: '99999999-9999-4000-8000-000000000001',
                    GraphID: IDS.GraphNetwork,
                    Graph: 'Member Network',
                    EdgeTypeID: IDS.EdgeTypeRelated,
                    EdgeType: 'RelatedTo',
                    SourceEntityID: IDS.ConceptMeta,
                    SourceEntity: 'MJ: Graph Concepts',
                    SourceRecordID: CONCEPT_B1_ID,
                    TargetEntityID: IDS.ConceptMeta,
                    TargetEntity: 'MJ: Graph Concepts',
                    TargetRecordID: CONCEPT_B2_ID,
                    Weight: 1,
                    Status: 'Approved',
                    Origin: 'Declared',
                },
            ],
            'MJ: Graph Permissions': [
                {
                    ID: 'gp-alice-canon',
                    GraphID: IDS.GraphCanon,
                    UserID: alice.ID,
                    RoleID: null,
                    PermissionLevel: 'Read',
                },
                // Alice has NO grant on IDS.GraphNetwork ("Member Network")
            ],
        }, specs);
        await GraphEngine.Instance.Config(true, owner, provider);
    });

    it('hides unauthorized Member Network identically to a nonexistent graph across GetGraphForUser, Subgraph, GetEdges, FindPath, and CanonGraphEngine', async () => {
        expect((await GraphEngine.Instance.GetGraphForUser('MJ Canon', alice, undefined, provider))?.ID).toBe(IDS.GraphCanon);
        expect(await GraphEngine.Instance.GetGraphForUser('Member Network', alice, undefined, provider)).toBeUndefined();
        expect(await GraphEngine.Instance.GetGraphForUser('Does Not Exist', alice, undefined, provider)).toBeUndefined();

        // Owner sees Member Network
        expect((await GraphEngine.Instance.GetGraphForUser('Member Network', owner, undefined, provider))?.ID).toBe(IDS.GraphNetwork);

        // Subgraph on unauthorized graph returns exact same shape/message as nonexistent graph
        const subUnauthorized = await GraphEngine.Instance.Subgraph(
            'Member Network',
            [{ EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_B1_ID }],
            {},
            alice,
            provider,
        );
        expect(subUnauthorized.Nodes).toEqual([]);
        expect(subUnauthorized.Edges).toEqual([]);
        expect(subUnauthorized.Message).toContain('was not found or is not active');

        // GetEdges on unauthorized graph returns empty
        const edgesUnauthorized = await GraphEngine.Instance.GetEdges(
            'Member Network',
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_B1_ID },
            {},
            alice,
            provider,
        );
        expect(edgesUnauthorized).toEqual([]);

        // FindPath on unauthorized graph returns graph-not-found message
        const pathUnauthorized = await GraphEngine.Instance.FindPath(
            'Member Network',
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_B1_ID },
            { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_B2_ID },
            {},
            alice,
            provider,
        );
        expect(pathUnauthorized.Found).toBe(false);
        expect(pathUnauthorized.Message).toContain('was not found or is not active');

        // CanonGraphEngine.FindPathBetween & FindPathAcrossGraphs return GraphNotFound (no EndpointNotFound/NoPath existence oracle)
        const betweenUnauthorized = await CanonGraphEngine.Instance.FindPathBetween(
            'Member Network',
            { Concept: 'Secret Margin' },
            { Concept: 'Secret Forecast' },
            {},
            alice,
            provider,
        );
        expect(betweenUnauthorized.Status).toBe('GraphNotFound');

        const acrossUnauthorized = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            ['Member Network'],
            { Concept: 'Secret Margin' },
            { Concept: 'Secret Forecast' },
            {},
            alice,
            provider,
        );
        expect(acrossUnauthorized.Status).toBe('GraphNotFound');

        // CanonGraphEngine.FindConcepts hides concepts from unauthorized Member Network while returning MJ Canon concepts
        const foundSecret = await CanonGraphEngine.Instance.FindConcepts('Secret Margin', alice, { Provider: provider });
        expect(foundSecret).toEqual([]);
        const foundPublic = await CanonGraphEngine.Instance.FindConcepts('Open AR', alice, { Provider: provider });
        expect(foundPublic.length).toBeGreaterThan(0);
    });
});
