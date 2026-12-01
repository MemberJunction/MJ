/**
 * @fileoverview Canon Wave 2 Slice 2.4 integration checks (MJ #6932 + MJ #6956 + D45).
 *
 * Bundle: `'canon-wave2-path-ranking'` (`IT209`), deterministic, SQL Server & PostgreSQL:
 * - W2P1: `EntityIndex` + `EntityIndexField` tables are populated and hydrate `EntityInfo.ActiveIndexes`
 *   on live metadata.
 * - W2P2: Non-Canon `"MJ Schema"` graph (`IsCanon = false`) emits enriched `References` edges with
 *   real directional index & cardinality attributes (`ForwardAccess`, `ReverseAccess`, `EstimatedCardinality`)
 *   and zero new edge types.
 * - W2P3: `Find Graph Path` (`Strategy: 'Weighted'`, `MaxPaths: 3`) over `"MJ Schema"` ranks a
 *   Canon-endorsed meaning path (`SemanticTier = 0`) ahead of a faster raw FK shortcut (`SemanticTier = 1`),
 *   emits top-k paths with physical access annotations in `PromptText`, and rejects invalid `Strategy`.
 * - W2P4 (D45): Path search over `"MJ Schema"` NEVER crosses a `Deprecated` or `Disabled` entity in
 *   either `HopFirst` or `Weighted` mode.
 */
import { ActionEngineServer } from '@memberjunction/actions';
import { EntityIndexInfo, EntityInfo, RunView } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    IsCanonGraph,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
    type EntityReferenceEdgeAttributes,
    type GraphDataProvider,
    type GraphNodeRef,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDSet } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry, type IntegrationCheckContext, type NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave2-path-ranking';

interface IdRow {
    ID: string;
}

function pathContainsRecord(nodes: readonly { RecordID: string }[], targetId: string): boolean {
    return new UUIDSet(nodes.map((n) => n.RecordID)).Has(targetId);
}

function suffix(): string {
    return `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function requireDefined<T>(value: T | null | undefined, message: string): T {
    Assert(value != null, message);
    if (value == null) {
        throw new Error(message);
    }
    return value;
}

async function ensureSchemaGraphLoaded(ctx: IntegrationCheckContext): Promise<{ GraphID: string; GraphName: string }> {
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    await CanonGraphEngine.Instance.EnsureConfigured(ctx.User, ctx.Provider);
    const graph = requireDefined(
        GraphEngine.Instance.GetGraph('MJ Schema'),
        'Active graph "MJ Schema" was not found — sync metadata/graphs/.graphs.json first.',
    );
    const canonTypeIds = new UUIDSet(GraphEngine.Instance.GraphTypes.filter((t) => t.IsCanon).map((t) => t.ID));
    Assert(!IsCanonGraph(graph, canonTypeIds), '"MJ Schema" must be a non-Canon graph (IsCanon = false), not a Canon graph.');
    return { GraphID: graph.ID, GraphName: graph.Name };
}

function wrapProviderWithEntityStatusOverride(
    base: GraphDataProvider,
    overriddenEntityId: string,
    overrideStatus: 'Deprecated' | 'Disabled',
): GraphDataProvider {
    const targetNorm = NormalizeUUID(overriddenEntityId);
    const cloneEntity = (e: EntityInfo): EntityInfo => {
        if (NormalizeUUID(e.ID) !== targetNorm) {
            return e;
        }
        return Object.assign(Object.create(Object.getPrototypeOf(e)), e, { Status: overrideStatus }) as EntityInfo;
    };
    const wrappedEntities = base.Entities.map(cloneEntity);
    const byId = new Map<string, EntityInfo>(wrappedEntities.map((e) => [NormalizeUUID(e.ID), e]));
    const byName = new Map<string, EntityInfo>(wrappedEntities.map((e) => [e.Name.trim().toLowerCase(), e]));
    return new Proxy(base, {
        get(target, prop, receiver) {
            if (prop === 'Entities') {
                return wrappedEntities;
            }
            if (prop === 'EntityByID') {
                return (id: string) => byId.get(NormalizeUUID(id));
            }
            if (prop === 'EntityByName') {
                return (name: string) => byName.get(name.trim().toLowerCase());
            }
            const val = Reflect.get(target, prop, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
        },
    });
}

export const CanonWave2PathRankingChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W2P1`,
        Name: 'EntityIndex and EntityIndexField hydrate into EntityInfo.ActiveIndexes on live DB',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const [idxRes, fldRes] = await Promise.all([
                rv.RunView<IdRow>(
                    { EntityName: 'MJ: Entity Indices', ExtraFilter: `Status='Active'`, Fields: ['ID'], MaxRows: 5, ResultType: 'simple' },
                    ctx.User,
                ),
                rv.RunView<IdRow>(
                    { EntityName: 'MJ: Entity Index Fields', Fields: ['ID'], MaxRows: 5, ResultType: 'simple' },
                    ctx.User,
                ),
            ]);
            Assert(idxRes.Success && idxRes.Results.length > 0, `Expected Active MJ: Entity Indices rows in live DB (err=${idxRes.ErrorMessage})`);
            Assert(fldRes.Success && fldRes.Results.length > 0, `Expected MJ: Entity Index Fields rows in live DB (err=${fldRes.ErrorMessage})`);

            const graphEdgesEntity = requireDefined(
                ctx.Provider.EntityByName('MJ: Graph Edges'),
                'MJ: Graph Edges entity metadata not found',
            );
            const activeIndexes: readonly EntityIndexInfo[] = graphEdgesEntity.ActiveIndexes ?? [];
            Assert(activeIndexes.length > 0, 'EntityInfo.ActiveIndexes did not hydrate on MJ: Graph Edges');
            Assert(
                activeIndexes.some((ix: EntityIndexInfo) => ix.IsPrimaryKey),
                'Expected hydrated primary key index on MJ: Graph Edges',
            );
        },
    },
    {
        Id: `${BUNDLE}.W2P2`,
        Name: 'Non-Canon MJ Schema graph emits enriched References edges with real index facts and no new edge types',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const { GraphName } = await ensureSchemaGraphLoaded(ctx);
            const graphEdgesEntity = requireDefined(
                ctx.Provider.EntityByName('MJ: Graph Edges'),
                'MJ: Graph Edges entity not found',
            );

            const edges = await GraphEngine.Instance.GetEdges(
                GraphName,
                { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID },
                { Direction: 'Out' },
                ctx.User,
                ctx.Provider,
            );
            const refEdges = edges.filter((e) => e.TypeName === 'References');
            Assert(refEdges.length > 0, `Expected References edges from MJ: Graph Edges in "${GraphName}", got 0`);

            const unexpectedTypes = edges.filter((e) => e.TypeName !== 'References' && e.TypeName !== 'Is A' && e.TypeName !== 'Subsets');
            Assert(
                unexpectedTypes.length === 0,
                `Unexpected edge type(s) on "${GraphName}": ${unexpectedTypes.map((e) => e.TypeName).join(', ')}`,
            );

            const graphIdEdge = requireDefined(
                refEdges.find((e) => e.Attributes?.['FieldName'] === 'GraphID'),
                'Missing References edge for MJ: Graph Edges.GraphID',
            );
            const attrs = requireDefined(
                graphIdEdge.Attributes as EntityReferenceEdgeAttributes | null,
                'References edge missing Attributes',
            );
            Assert(attrs.ForwardAccess != null && attrs.ReverseAccess != null, 'References edge missing ForwardAccess/ReverseAccess');
            Assert(
                attrs.ForwardAccess.AccessPath === 'PrimaryKey',
                `Expected ForwardAccess.AccessPath='PrimaryKey' for GraphID -> Graph.ID, got '${attrs.ForwardAccess.AccessPath}'`,
            );
            Assert(
                attrs.EstimatedCardinality === 'ManyToOne',
                `Expected EstimatedCardinality='ManyToOne' for GraphEdges.GraphID, got '${attrs.EstimatedCardinality}'`,
            );
        },
    },
    {
        Id: `${BUNDLE}.W2P3`,
        Name: 'Weighted Find Graph Path over MJ Schema ranks Canon meaning above raw FK shortcut and returns top-k annotated paths',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const { GraphID, GraphName } = await ensureSchemaGraphLoaded(ctx);
            const entitiesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Entities'), 'MJ: Entities not found');
            const conceptsMeta = requireDefined(ctx.Provider.EntityByName('MJ: Graph Concepts'), 'MJ: Graph Concepts not found');
            const graphEdgesEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Edges'), 'MJ: Graph Edges not found');
            const graphsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graphs'), 'MJ: Graphs not found');

            const describesType = requireDefined(
                GraphEngine.Instance.EdgeTypes.find((t) => t.Name === 'Describes'),
                'Describes edge type not found',
            );
            const conceptType = requireDefined(
                GraphEngine.Instance.ConceptTypes.find((t) => t.Name === 'Business Term') ?? GraphEngine.Instance.ConceptTypes[0],
                'ConceptType not found',
            );

            const tag = suffix();
            let tempConcept: MJGraphConceptEntity | null = null;
            const tempEdges: MJGraphEdgeEntity[] = [];

            try {
                const conceptObj = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                conceptObj.GraphID = GraphID;
                conceptObj.ConceptTypeID = conceptType.ID;
                conceptObj.Name = `W2P3_CanonBridge_${tag}`;
                conceptObj.Description = 'Temporary Slice 2.4 Canon meaning bridge';
                conceptObj.Status = 'Approved';
                const conceptSaved = await conceptObj.Save();
                Assert(conceptSaved, `Failed to save temp concept: ${conceptObj.LatestResult?.CompleteMessage}`);
                tempConcept = conceptObj;

                const makeApprovedDescribes = async (entityId: string): Promise<MJGraphEdgeEntity> => {
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.GraphID = GraphID;
                    e.EdgeTypeID = describesType.ID;
                    e.SourceEntityID = entitiesMeta.ID;
                    e.SourceRecordID = entityId;
                    e.TargetEntityID = conceptsMeta.ID;
                    e.TargetRecordID = conceptObj.ID;
                    e.Weight = 0.95;
                    e.Origin = 'Declared';
                    e.Status = 'Approved';
                    e.Description = `Canon bridge ${tag}`;
                    const edgeSaved = await e.Save();
                    Assert(edgeSaved, `Failed to save temp Describes edge: ${e.LatestResult?.CompleteMessage}`);
                    tempEdges.push(e);
                    return e;
                };

                await makeApprovedDescribes(graphEdgesEntity.ID);
                await makeApprovedDescribes(graphsEntity.ID);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                const action = requireDefined(
                    ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Find Graph Path'),
                    'Action "Find Graph Path" not found',
                );

                const res = await ActionEngineServer.Instance.RunAction({
                    Action: action,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Value: GraphName, Type: 'Input' },
                        { Name: 'From', Value: { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID }, Type: 'Input' },
                        { Name: 'To', Value: { EntityName: 'MJ: Entities', RecordID: graphsEntity.ID }, Type: 'Input' },
                        { Name: 'Strategy', Value: 'Weighted', Type: 'Input' },
                        { Name: 'MaxPaths', Value: 3, Type: 'Input' },
                        { Name: 'Path', Value: null, Type: 'Output' },
                        { Name: 'Paths', Value: null, Type: 'Output' },
                        { Name: 'PromptText', Value: null, Type: 'Output' },
                        { Name: 'HopCount', Value: null, Type: 'Output' },
                    ],
                });
                Assert(res.Success && res.Result?.ResultCode === 'SUCCESS', `Weighted Find Graph Path failed: ${res.Result?.ResultCode} ${res.Message}`);
                const outParams = res.Params ?? [];
                const pathsParam = requireDefined(
                    outParams.find((p) => p.Name === 'Paths')?.Value as Array<{ SemanticTier?: number; Edges: Array<{ TypeName: string }> }> | undefined,
                    'Expected Paths output parameter',
                );
                const promptText = String(outParams.find((p) => p.Name === 'PromptText')?.Value ?? '');
                Assert(Array.isArray(pathsParam) && pathsParam.length >= 2, `Expected >=2 ranked paths (endorsed + raw FK), got ${pathsParam.length}`);
                Assert(
                    pathsParam[0].SemanticTier === SEMANTIC_TIER_ENDORSED,
                    `Expected #1 path to be Canon-endorsed (SemanticTier=${SEMANTIC_TIER_ENDORSED}), got ${pathsParam[0].SemanticTier}`,
                );
                Assert(
                    pathsParam.slice(1).some((p) => p.SemanticTier === SEMANTIC_TIER_SCHEMA),
                    'Expected raw FK schema shortcut to rank behind the Canon-endorsed path',
                );
                Assert(
                    promptText.includes('Canon-Endorsed') && promptText.includes('PK Seek'),
                    `Expected PromptText to include semantic badge and PK Seek annotation; got:\n${promptText}`,
                );

                // Invalid Strategy fails closed with INVALID_PARAMETER
                const badRes = await ActionEngineServer.Instance.RunAction({
                    Action: action,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Value: GraphName, Type: 'Input' },
                        { Name: 'From', Value: { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID }, Type: 'Input' },
                        { Name: 'To', Value: { EntityName: 'MJ: Entities', RecordID: graphsEntity.ID }, Type: 'Input' },
                        { Name: 'Strategy', Value: 'BogusStrategy', Type: 'Input' },
                    ],
                });
                Assert(!badRes.Success && badRes.Result?.ResultCode === 'INVALID_PARAMETER', `Expected INVALID_PARAMETER for invalid Strategy, got ${badRes.Result?.ResultCode}`);
            } finally {
                for (const edge of tempEdges) {
                    await edge.Delete();
                }
                if (tempConcept && tempConcept.IsSaved) {
                    await tempConcept.Delete();
                }
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
    {
        Id: `${BUNDLE}.W2P4`,
        Name: 'D45 active-only entity guard prevents HopFirst and Weighted path search from crossing Deprecated or Disabled entities',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const { GraphName } = await ensureSchemaGraphLoaded(ctx);
            const conceptsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Concepts'), 'MJ: Graph Concepts not found');
            const graphsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graphs'), 'MJ: Graphs not found');
            const graphTypesEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Types'), 'MJ: Graph Types not found');

            const fromRef: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: conceptsEntity.ID };
            const toRef: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: graphTypesEntity.ID };

            const activePath = await GraphEngine.Instance.FindPath(
                GraphName,
                fromRef,
                toRef,
                { Depth: 2, EdgeTypes: ['References'], Strategy: 'Weighted' },
                ctx.User,
                ctx.Provider,
            );
            Assert(
                activePath.Found && pathContainsRecord(activePath.Nodes, graphsEntity.ID),
                'Baseline 2-hop References path MJ: Graph Concepts -> MJ: Graphs -> MJ: Graph Types was not found when MJ: Graphs is Active',
            );

            for (const nonActiveStatus of ['Deprecated', 'Disabled'] as const) {
                const wrappedProvider = wrapProviderWithEntityStatusOverride(
                    ctx.Provider as GraphDataProvider,
                    graphsEntity.ID,
                    nonActiveStatus,
                );
                for (const strategy of ['HopFirst', 'Weighted'] as const) {
                    const path = await GraphEngine.Instance.FindPath(
                        GraphName,
                        fromRef,
                        toRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy },
                        ctx.User,
                        wrappedProvider,
                    );
                    Assert(
                        !(path.Found && pathContainsRecord(path.Nodes, graphsEntity.ID)),
                        `D45 violation: ${strategy} path search crossed ${nonActiveStatus} entity "MJ: Graphs"`,
                    );
                    const paths = await GraphEngine.Instance.FindPaths(
                        GraphName,
                        fromRef,
                        toRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy, MaxPaths: 3 },
                        ctx.User,
                        wrappedProvider,
                    );
                    Assert(
                        !paths.some((p) => pathContainsRecord(p.Nodes, graphsEntity.ID)),
                        `D45 violation: ${strategy} FindPaths crossed ${nonActiveStatus} entity "MJ: Graphs"`,
                    );
                }
            }
        },
    },
];

for (const check of CanonWave2PathRankingChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
