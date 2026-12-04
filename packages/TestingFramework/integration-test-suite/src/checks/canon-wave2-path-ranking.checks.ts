/**
 * @fileoverview Canon Wave 2 Slice 2.4 integration checks (MJ #6932 + MJ #6956 + D45).
 *
 * Bundle: `'canon-wave2-path-ranking'` (`IT209`), deterministic, SQL Server & PostgreSQL:
 * - W2P1: `EntityIndex` + `EntityIndexField` tables are populated and hydrate `EntityInfo.ActiveIndexes`
 *   on live metadata.
 * - W2P2: Non-Canon `"MJ Schema"` graph (`IsCanon = false`) emits enriched `References` edges with
 *   real directional index & cardinality attributes (`ForwardAccess`, `ReverseAccess`, `EstimatedCardinality`)
 *   and zero new edge types.
 * - W2P3: `Find Graph Path` (`Strategy: 'Weighted'`, `MaxPaths: 3`) over `"MJ Canon"` ranks a
 *   more-expensive, deeper Canon-endorsed meaning path (`SemanticTier = 0`) ahead of a cheaper 1-hop
 *   raw FK shortcut (`SemanticTier = 1`), verifies physical cost breaks a true meaning tie in
 *   `"MJ Schema"`, reports `MaxPathsUsed`, and rejects invalid `Strategy` / `HopFirst` + `MaxPaths > 1`.
 * - W2P4 (D45): Using a real `Deprecated` `MJ: Entities` database row (no Proxy override), path search
 *   over `"MJ Schema"` NEVER crosses or starts/ends on a `Deprecated` entity in either `HopFirst` or
 *   `Weighted` mode, while flipping that same entity to `Active` permits traversal.
 * - W2P5: Dropping an indexed column and running `spDeleteUnneededEntityFields` cascades
 *   `EntityIndexField` cleanly (Finding 260).
 */
import { randomUUID } from 'node:crypto';
import { ActionEngineServer } from '@memberjunction/actions';
import { EntityIndexInfo, MarkInternalRLSSessionStampSkip, RunView, type ExecuteSQLOptions, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    IsCanonGraph,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
    type EntityReferenceEdgeAttributes,
    type GraphNodeRef,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry, type IntegrationCheckContext, type NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave2-path-ranking';

interface IdRow {
    ID: string;
}

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string, params?: unknown[], options?: ExecuteSQLOptions, contextUser?: UserInfo): Promise<T[]>;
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

async function ensureCanonGraphLoaded(ctx: IntegrationCheckContext): Promise<{ GraphID: string; GraphName: string }> {
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    await CanonGraphEngine.Instance.EnsureConfigured(ctx.User, ctx.Provider);
    const graph = requireDefined(
        GraphEngine.Instance.GetGraph('MJ Canon'),
        'Active Canon graph "MJ Canon" was not found — sync metadata/graphs/.graphs.json first.',
    );
    const canonTypeIds = new UUIDSet(GraphEngine.Instance.GraphTypes.filter((t) => t.IsCanon).map((t) => t.ID));
    Assert(IsCanonGraph(graph, canonTypeIds), '"MJ Canon" must be a Canon graph (IsCanon = true).');
    return { GraphID: graph.ID, GraphName: graph.Name };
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
            if (typeof ctx.Provider.EnsureEntityIndexesLoaded === 'function') {
                await ctx.Provider.EnsureEntityIndexesLoaded(ctx.User);
            }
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
        Name: 'Weighted Find Graph Path ranks a costlier Canon-endorsed path above a cheaper raw FK shortcut and breaks true meaning ties by physical cost',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const { GraphName: schemaGraphName } = await ensureSchemaGraphLoaded(ctx);
            const { GraphID: canonGraphId, GraphName: canonGraphName } = await ensureCanonGraphLoaded(ctx);
            const entitiesMeta = requireDefined(ctx.Provider.EntityByName('MJ: Entities'), 'MJ: Entities not found');
            const conceptsMeta = requireDefined(ctx.Provider.EntityByName('MJ: Graph Concepts'), 'MJ: Graph Concepts not found');
            const graphEdgesEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Edges'), 'MJ: Graph Edges not found');
            const graphsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graphs'), 'MJ: Graphs not found');
            const usersEntity = requireDefined(ctx.Provider.EntityByName('MJ: Users'), 'MJ: Users not found');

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
            let mainError: unknown = null;

            try {
                const conceptObj = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                conceptObj.GraphID = canonGraphId;
                conceptObj.ConceptTypeID = conceptType.ID;
                conceptObj.Name = `W2P3_CanonBridge_${tag}`;
                conceptObj.Description = 'Temporary Slice 2.4 Canon meaning bridge';
                conceptObj.Status = 'Approved';
                const conceptSaved = await conceptObj.Save();
                Assert(conceptSaved, `Failed to save temp concept: ${conceptObj.LatestResult?.CompleteMessage}`);
                tempConcept = conceptObj;

                // Deliberately assign low Weight (0.25) on both hops so the 2-hop Canon-endorsed path
                // has strictly MORE hops (2 vs 1) AND strictly HIGHER meaning cost (~3.27 vs ~0.76)
                // than the direct 1-hop raw FK References(0.6) shortcut (Finding 274).
                const makeApprovedDescribes = async (entityId: string): Promise<MJGraphEdgeEntity> => {
                    const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    e.GraphID = canonGraphId;
                    e.EdgeTypeID = describesType.ID;
                    e.SourceEntityID = entitiesMeta.ID;
                    e.SourceRecordID = entityId;
                    e.TargetEntityID = conceptsMeta.ID;
                    e.TargetRecordID = conceptObj.ID;
                    e.Weight = 0.25;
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
                        { Name: 'GraphName', Value: canonGraphName, Type: 'Input' },
                        { Name: 'From', Value: { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID }, Type: 'Input' },
                        { Name: 'To', Value: { EntityName: 'MJ: Entities', RecordID: graphsEntity.ID }, Type: 'Input' },
                        { Name: 'Depth', Value: 2, Type: 'Input' },
                        { Name: 'EdgeTypes', Value: ['Describes', 'References'], Type: 'Input' },
                        { Name: 'Strategy', Value: 'Weighted', Type: 'Input' },
                        { Name: 'MaxPaths', Value: 3, Type: 'Input' },
                        { Name: 'Path', Value: null, Type: 'Output' },
                        { Name: 'Paths', Value: null, Type: 'Output' },
                        { Name: 'PromptText', Value: null, Type: 'Output' },
                        { Name: 'HopCount', Value: null, Type: 'Output' },
                        { Name: 'MaxPathsUsed', Value: null, Type: 'Output' },
                    ],
                });
                Assert(res.Success && res.Result?.ResultCode === 'SUCCESS', `Weighted Find Graph Path failed: ${res.Result?.ResultCode} ${res.Message}`);
                const outParams = res.Params ?? [];
                const pathsParam = requireDefined(
                    outParams.find((p) => p.Name === 'Paths')?.Value as
                        | Array<{ SemanticTier?: number; TotalCost?: number; PhysicalCost?: number; Edges: Array<{ TypeName: string }> }>
                        | undefined,
                    'Expected Paths output parameter',
                );
                const promptText = String(outParams.find((p) => p.Name === 'PromptText')?.Value ?? '');
                const maxPathsUsed = outParams.find((p) => p.Name === 'MaxPathsUsed')?.Value;
                Assert(maxPathsUsed === 3, `Expected MaxPathsUsed=3, got ${String(maxPathsUsed)}`);
                Assert(Array.isArray(pathsParam) && pathsParam.length >= 2, `Expected >=2 ranked paths (endorsed + raw FK), got ${pathsParam.length}`);
                Assert(
                    pathsParam[0].SemanticTier === SEMANTIC_TIER_ENDORSED,
                    `Expected #1 path to be Canon-endorsed (SemanticTier=${SEMANTIC_TIER_ENDORSED}), got ${pathsParam[0].SemanticTier}`,
                );
                const rawFkPath = requireDefined(
                    pathsParam.slice(1).find((p) => p.SemanticTier === SEMANTIC_TIER_SCHEMA),
                    'Expected raw FK schema shortcut to rank behind the Canon-endorsed path',
                );
                Assert(
                    pathsParam[0].Edges.length > rawFkPath.Edges.length &&
                        (pathsParam[0].TotalCost ?? 0) > (rawFkPath.TotalCost ?? 0),
                    `Expected costlier/deeper Canon-endorsed path (hops=${pathsParam[0].Edges.length}, cost=${pathsParam[0].TotalCost}) to beat cheaper shorter raw FK shortcut (hops=${rawFkPath.Edges.length}, cost=${rawFkPath.TotalCost})`,
                );
                Assert(
                    promptText.includes('Canon-Endorsed') && promptText.includes('PK Seek'),
                    `Expected PromptText to include semantic badge and PK Seek annotation; got:\n${promptText}`,
                );

                // True meaning-tie physical-cost tiebreak in non-Canon "MJ Schema":
                // MJ: Conversations -> MJ: Agent Channels has multiple parallel 1-hop References edges
                // with identical SemanticTier (1) and identical MeaningCost (-ln(0.6) + 0.25), where the
                // reverse join on AgentChannel.ID uses PK_AgentChannel (PrimaryKey, ~0.05) while
                // LastConversationID / ParentID fall back to TableScan (~1.0), so PhysicalCost strictly
                // differs and must rank the indexed PK path ahead of the table-scan paths (Finding 322).
                const conversationsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Conversations'), 'MJ: Conversations not found');
                const agentChannelsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Agent Channels'), 'MJ: Agent Channels not found');
                const tiedPaths = await GraphEngine.Instance.FindPaths(
                    schemaGraphName,
                    { EntityName: 'MJ: Entities', RecordID: conversationsEntity.ID },
                    { EntityName: 'MJ: Entities', RecordID: agentChannelsEntity.ID },
                    { Depth: 1, EdgeTypes: ['References'], Strategy: 'Weighted', MaxPaths: 5 },
                    ctx.User,
                    ctx.Provider,
                );
                const oneHopTied = tiedPaths.filter(
                    (p) => p.Found && p.Edges.length === 1 && p.SemanticTier === SEMANTIC_TIER_SCHEMA,
                );
                Assert(
                    oneHopTied.length >= 2,
                    `Expected >=2 meaning-tied 1-hop References paths from MJ: Conversations to MJ: Agent Channels in "${schemaGraphName}", got ${oneHopTied.length}`,
                );
                const physicalCosts = oneHopTied.map((p) => p.PhysicalCost ?? 0);
                Assert(
                    Math.max(...physicalCosts) - Math.min(...physicalCosts) > 1e-6,
                    `Expected >=2 meaning-tied 1-hop paths with strictly different PhysicalCost so tiebreak is exercised; got ${JSON.stringify(physicalCosts)}`,
                );
                for (let i = 1; i < oneHopTied.length; i++) {
                    const prev = oneHopTied[i - 1];
                    const cur = oneHopTied[i];
                    Assert(
                        Math.abs((prev.TotalCost ?? 0) - (cur.TotalCost ?? 0)) <= 1e-6,
                        `Expected equal MeaningCost on 1-hop References paths (${prev.TotalCost} vs ${cur.TotalCost})`,
                    );
                    Assert(
                        (prev.PhysicalCost ?? 0) <= (cur.PhysicalCost ?? 0) + 1e-9,
                        `PhysicalCost tiebreak violated on meaning-tied paths: ${prev.PhysicalCost} ranked ahead of ${cur.PhysicalCost}`,
                    );
                }

                // Invalid Strategy fails closed with INVALID_PARAMETER
                const badRes = await ActionEngineServer.Instance.RunAction({
                    Action: action,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Value: canonGraphName, Type: 'Input' },
                        { Name: 'From', Value: { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID }, Type: 'Input' },
                        { Name: 'To', Value: { EntityName: 'MJ: Entities', RecordID: graphsEntity.ID }, Type: 'Input' },
                        { Name: 'Strategy', Value: 'BogusStrategy', Type: 'Input' },
                    ],
                });
                Assert(!badRes.Success && badRes.Result?.ResultCode === 'INVALID_PARAMETER', `Expected INVALID_PARAMETER for invalid Strategy, got ${badRes.Result?.ResultCode}`);

                // HopFirst + MaxPaths > 1 fails closed with INVALID_PARAMETER (Finding 280)
                const badCombo = await ActionEngineServer.Instance.RunAction({
                    Action: action,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Value: canonGraphName, Type: 'Input' },
                        { Name: 'From', Value: { EntityName: 'MJ: Entities', RecordID: graphEdgesEntity.ID }, Type: 'Input' },
                        { Name: 'To', Value: { EntityName: 'MJ: Entities', RecordID: graphsEntity.ID }, Type: 'Input' },
                        { Name: 'Strategy', Value: 'HopFirst', Type: 'Input' },
                        { Name: 'MaxPaths', Value: 3, Type: 'Input' },
                    ],
                });
                Assert(
                    !badCombo.Success && badCombo.Result?.ResultCode === 'INVALID_PARAMETER',
                    `Expected INVALID_PARAMETER for Strategy=HopFirst with MaxPaths=3, got ${badCombo.Result?.ResultCode}`,
                );
            } catch (err: unknown) {
                mainError = err;
                throw err;
            } finally {
                const cleanupErrors: string[] = [];
                for (const edge of tempEdges) {
                    const deleted = await edge.Delete();
                    if (!deleted) {
                        cleanupErrors.push(`Failed to delete temp GraphEdge ${edge.ID}: ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }
                if (tempConcept && tempConcept.IsSaved) {
                    const deleted = await tempConcept.Delete();
                    if (!deleted) {
                        cleanupErrors.push(`Failed to delete temp GraphConcept ${tempConcept.ID}: ${tempConcept.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                if (cleanupErrors.length > 0) {
                    const cleanupMsg = `W2P3 cleanup failed:\n${cleanupErrors.join('\n')}`;
                    if (mainError) {
                        const mainMsg = mainError instanceof Error ? mainError.message : String(mainError);
                        throw new Error(`${mainMsg}\n\nAdditionally, ${cleanupMsg}`);
                    }
                    throw new Error(cleanupMsg);
                }
            }
        },
    },
    {
        Id: `${BUNDLE}.W2P4`,
        Name: 'D45 active-only entity guard blocks real Deprecated MJ: Entities row as intermediate, start, and end in HopFirst and Weighted modes',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
            Assert(typeof p.ExecuteSQL === 'function', 'W2P4 requires a SQL-capable server provider');
            if (typeof p.ExecuteSQL !== 'function') {
                return;
            }
            const { GraphName } = await ensureSchemaGraphLoaded(ctx);
            const conceptsEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Concepts'), 'MJ: Graph Concepts not found');
            const graphTypesEntity = requireDefined(ctx.Provider.EntityByName('MJ: Graph Types'), 'MJ: Graph Types not found');

            const isPg = p.PlatformKey === 'postgresql';
            const schema = ctx.Schema || '__mj';
            const tag = suffix().replace(/[^a-zA-Z0-9]/g, '');
            const deprecatedEntityId = randomUUID();
            const pkFieldId = randomUUID();
            const fkConceptFieldId = randomUUID();
            const fkTypeFieldId = randomUUID();
            const permId = randomUUID();
            const callerRoleId = requireDefined(
                ctx.User.UserRoles?.[0]?.RoleID,
                'Expected ctx.User to hold at least one role for W2P4 EntityPermission fixture',
            );
            const entityName = `W2P4 Deprecated Bridge ${tag}`;
            const tableName = `W2P4DepBridge_${tag}`;
            const q = (ident: string): string => (isPg ? `"${ident}"` : `[${ident}]`);
            const qObj = (name: string): string => `${q(schema)}.${q(name)}`;
            let mainError: unknown = null;

            try {
                if (isPg) {
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('Entity')} ("ID", "Name", "SchemaName", "BaseTable", "BaseView", "VirtualEntity", "IncludeInAPI", "Status") ` +
                        `VALUES ('${deprecatedEntityId}', '${entityName}', '${schema}', '${tableName}', 'vw${tableName}', true, false, 'Deprecated')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityField')} ("ID", "EntityID", "Sequence", "Name", "Type", "Length", "AllowsNull", "IsPrimaryKey", "IsVirtual", "AutoIncrement", "AllowUpdateAPI", "IsComputed", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsUnique", "RelatedEntityID", "RelatedEntityFieldName") VALUES ` +
                        `('${pkFieldId}', '${deprecatedEntityId}', 1, 'ID', 'uniqueidentifier', 16, false, true, false, false, false, false, false, false, false, false, true, NULL, NULL), ` +
                        `('${fkConceptFieldId}', '${deprecatedEntityId}', 2, 'ConceptID', 'uniqueidentifier', 16, true, false, false, false, true, false, false, false, false, true, false, '${conceptsEntity.ID}', 'ID'), ` +
                        `('${fkTypeFieldId}', '${deprecatedEntityId}', 3, 'GraphTypeID', 'uniqueidentifier', 16, true, false, false, false, true, false, false, false, false, true, false, '${graphTypesEntity.ID}', 'ID')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityPermission')} ("ID", "EntityID", "RoleID", "CanRead", "CanCreate", "CanUpdate", "CanDelete") ` +
                        `VALUES ('${permId}', '${deprecatedEntityId}', '${callerRoleId}', true, false, false, false)`,
                    );
                } else {
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('Entity')} ([ID], [Name], [SchemaName], [BaseTable], [BaseView], [VirtualEntity], [IncludeInAPI], [Status]) ` +
                        `VALUES ('${deprecatedEntityId}', N'${entityName}', N'${schema}', N'${tableName}', N'vw${tableName}', 1, 0, N'Deprecated')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityField')} ([ID], [EntityID], [Sequence], [Name], [Type], [Length], [AllowsNull], [IsPrimaryKey], [IsVirtual], [AutoIncrement], [AllowUpdateAPI], [IsComputed], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsUnique], [RelatedEntityID], [RelatedEntityFieldName]) VALUES ` +
                        `('${pkFieldId}', '${deprecatedEntityId}', 1, N'ID', N'uniqueidentifier', 16, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, NULL, NULL), ` +
                        `('${fkConceptFieldId}', '${deprecatedEntityId}', 2, N'ConceptID', N'uniqueidentifier', 16, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, '${conceptsEntity.ID}', N'ID'), ` +
                        `('${fkTypeFieldId}', '${deprecatedEntityId}', 3, N'GraphTypeID', N'uniqueidentifier', 16, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, '${graphTypesEntity.ID}', N'ID')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityPermission')} ([ID], [EntityID], [RoleID], [CanRead], [CanCreate], [CanUpdate], [CanDelete]) ` +
                        `VALUES ('${permId}', '${deprecatedEntityId}', '${callerRoleId}', 1, 0, 0, 0)`,
                    );
                }

                await ctx.Provider.Refresh();
                const liveDeprecated = requireDefined(
                    ctx.Provider.EntityByID(deprecatedEntityId),
                    'Temporary Deprecated MJ: Entities fixture row did not hydrate after Refresh()',
                );
                Assert(
                    liveDeprecated.Status === 'Deprecated',
                    `Expected real DB entity Status='Deprecated', got '${liveDeprecated.Status}'`,
                );

                const conceptsRef: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: conceptsEntity.ID };
                const typesRef: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: graphTypesEntity.ID };
                const deprecatedRef: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: deprecatedEntityId };

                // 1. Intermediate crossing: neither HopFirst nor Weighted may cross the Deprecated entity
                for (const strategy of ['HopFirst', 'Weighted'] as const) {
                    const path = await GraphEngine.Instance.FindPath(
                        GraphName,
                        conceptsRef,
                        typesRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy },
                        ctx.User,
                        ctx.Provider,
                    );
                    Assert(
                        !(path.Found && pathContainsRecord(path.Nodes, deprecatedEntityId)),
                        `D45 violation: ${strategy} FindPath crossed real Deprecated entity "${entityName}"`,
                    );
                    const paths = await GraphEngine.Instance.FindPaths(
                        GraphName,
                        conceptsRef,
                        typesRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy, MaxPaths: strategy === 'Weighted' ? 5 : 1 },
                        ctx.User,
                        ctx.Provider,
                    );
                    Assert(
                        !paths.some((gp) => pathContainsRecord(gp.Nodes, deprecatedEntityId)),
                        `D45 violation: ${strategy} FindPaths crossed real Deprecated entity "${entityName}"`,
                    );
                }

                // 2. Inactive start AND inactive end must both fail closed with EndpointUnavailable (Finding 322)
                for (const strategy of ['HopFirst', 'Weighted'] as const) {
                    const fromDeprecated = await GraphEngine.Instance.FindPath(
                        GraphName,
                        deprecatedRef,
                        conceptsRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy },
                        ctx.User,
                        ctx.Provider,
                    );
                    Assert(
                        !fromDeprecated.Found && fromDeprecated.EndpointUnavailable === true,
                        `D45 violation: ${strategy} FindPath did not return EndpointUnavailable for Deprecated start entity "${entityName}"`,
                    );
                    const toDeprecated = await GraphEngine.Instance.FindPath(
                        GraphName,
                        conceptsRef,
                        deprecatedRef,
                        { Depth: 2, EdgeTypes: ['References'], Strategy: strategy },
                        ctx.User,
                        ctx.Provider,
                    );
                    Assert(
                        !toDeprecated.Found && toDeprecated.EndpointUnavailable === true,
                        `D45 violation: ${strategy} FindPath did not return EndpointUnavailable for Deprecated end entity "${entityName}"`,
                    );
                }
                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                const findPathAction = requireDefined(
                    ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Find Graph Path'),
                    'Action "Find Graph Path" not found',
                );
                const actionDepRes = await ActionEngineServer.Instance.RunAction({
                    Action: findPathAction,
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Value: GraphName, Type: 'Input' },
                        { Name: 'From', Value: deprecatedRef, Type: 'Input' },
                        { Name: 'To', Value: conceptsRef, Type: 'Input' },
                        { Name: 'Depth', Value: 2, Type: 'Input' },
                        { Name: 'EdgeTypes', Value: ['References'], Type: 'Input' },
                    ],
                });
                Assert(
                    !actionDepRes.Success && actionDepRes.Result?.ResultCode === 'ENDPOINT_UNAVAILABLE',
                    `Expected ENDPOINT_UNAVAILABLE from Find Graph Path action for Deprecated endpoint, got ${actionDepRes.Result?.ResultCode}`,
                );

                // 3. Control: flipping the SAME real DB row to Status='Active' enables BOTH the 1-hop path
                // AND the 2-hop bridge MJ: Graph Concepts -> fixture entity -> MJ: Graph Types (Finding 322)
                await p.ExecuteSQL(
                    `UPDATE ${qObj('Entity')} SET ${q('Status')} = 'Active' WHERE ${q('ID')} = '${deprecatedEntityId}'`,
                );
                await ctx.Provider.Refresh();
                const activeControl = await GraphEngine.Instance.FindPath(
                    GraphName,
                    deprecatedRef,
                    conceptsRef,
                    { Depth: 1, EdgeTypes: ['References'], Strategy: 'Weighted' },
                    ctx.User,
                    ctx.Provider,
                );
                Assert(
                    activeControl.Found && pathContainsRecord(activeControl.Nodes, deprecatedEntityId),
                    'Expected control path from fixture entity to succeed once its real DB Status was set to Active',
                );
                const activeBridgePaths = await GraphEngine.Instance.FindPaths(
                    GraphName,
                    conceptsRef,
                    typesRef,
                    { Depth: 2, EdgeTypes: ['References'], Strategy: 'Weighted', MaxPaths: 5 },
                    ctx.User,
                    ctx.Provider,
                );
                Assert(
                    activeBridgePaths.some((gp) => gp.Found && pathContainsRecord(gp.Nodes, deprecatedEntityId)),
                    `Expected Active control 2-hop bridge through "${entityName}" between MJ: Graph Concepts and MJ: Graph Types`,
                );
            } catch (err: unknown) {
                mainError = err;
                throw err;
            } finally {
                const cleanupErrors: string[] = [];
                try {
                    await p.ExecuteSQL(`DELETE FROM ${qObj('EntityPermission')} WHERE ${q('ID')} = '${permId}'`);
                    await p.ExecuteSQL(`DELETE FROM ${qObj('EntityField')} WHERE ${q('EntityID')} = '${deprecatedEntityId}'`);
                    await p.ExecuteSQL(`DELETE FROM ${qObj('Entity')} WHERE ${q('ID')} = '${deprecatedEntityId}'`);
                    const leftoverFields = await p.ExecuteSQL<IdRow>(
                        `SELECT ${q('ID')} FROM ${qObj('EntityField')} WHERE ${q('EntityID')} = '${deprecatedEntityId}'`,
                    );
                    const leftoverEntity = await p.ExecuteSQL<IdRow>(
                        `SELECT ${q('ID')} FROM ${qObj('Entity')} WHERE ${q('ID')} = '${deprecatedEntityId}'`,
                    );
                    if (leftoverFields.length > 0 || leftoverEntity.length > 0) {
                        cleanupErrors.push(
                            `Leftover rows after DELETE: Entity=${leftoverEntity.length}, EntityField=${leftoverFields.length}`,
                        );
                    }
                } catch (err: unknown) {
                    cleanupErrors.push(err instanceof Error ? err.message : String(err));
                }
                await ctx.Provider.Refresh();
                if (cleanupErrors.length > 0) {
                    const cleanupMsg = `W2P4 cleanup failed:\n${cleanupErrors.join('\n')}`;
                    if (mainError) {
                        const mainMsg = mainError instanceof Error ? mainError.message : String(mainError);
                        throw new Error(`${mainMsg}\n\nAdditionally, ${cleanupMsg}`);
                    }
                    throw new Error(cleanupMsg);
                }
            }
        },
    },
    {
        Id: `${BUNDLE}.W2P5`,
        Name: 'Dropping an indexed column and running spDeleteUnneededEntityFields cascades EntityIndexField cleanly (Finding 260)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const p = ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
            Assert(typeof p.ExecuteSQL === 'function', 'W2P5 requires a SQL-capable server provider');
            if (typeof p.ExecuteSQL !== 'function') {
                return;
            }
            const isPg = p.PlatformKey === 'postgresql';
            const schema = ctx.Schema || '__mj';
            const tag = suffix().replace(/[^a-zA-Z0-9]/g, '');
            const tableName = `W2P5DropCol_${tag}`;
            const viewName = `vw${tableName}`;
            const indexName = `IX_${tableName}_DropMe`;
            const entityId = randomUUID();
            const idFieldId = randomUUID();
            const dropFieldId = randomUUID();
            const entityIndexId = randomUUID();
            const entityIndexFieldId = randomUUID();
            const q = (ident: string): string => (isPg ? `"${ident}"` : `[${ident}]`);
            const qObj = (name: string): string => `${q(schema)}.${q(name)}`;
            let mainError: unknown = null;

            try {
                if (isPg) {
                    await p.ExecuteSQL(
                        `CREATE TABLE ${qObj(tableName)} ("ID" UUID NOT NULL, "DropMe" VARCHAR(100) NULL, CONSTRAINT "PK_${tableName}" PRIMARY KEY ("ID"))`,
                    );
                    await p.ExecuteSQL(`CREATE INDEX "${indexName}" ON ${qObj(tableName)} ("DropMe")`);
                    await p.ExecuteSQL(`CREATE VIEW ${qObj(viewName)} AS SELECT "ID", "DropMe" FROM ${qObj(tableName)}`);
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('Entity')} ("ID", "Name", "SchemaName", "BaseTable", "BaseView", "VirtualEntity", "IncludeInAPI") VALUES ('${entityId}', 'W2P5 Temp ${tag}', '${schema}', '${tableName}', '${viewName}', false, false)`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityField')} ("ID", "EntityID", "Sequence", "Name", "Type", "Length", "AllowsNull", "IsPrimaryKey", "IsVirtual", "AutoIncrement", "AllowUpdateAPI", "IsComputed", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsUnique") VALUES ` +
                        `('${idFieldId}', '${entityId}', 1, 'ID', 'uniqueidentifier', 16, false, true, false, false, false, false, false, false, false, false, true), ` +
                        `('${dropFieldId}', '${entityId}', 2, 'DropMe', 'nvarchar', 200, true, false, false, false, true, false, false, false, false, true, false)`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityIndex')} ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "HasExpressions", "Source", "Status") VALUES ('${entityIndexId}', '${entityId}', '${indexName}', 'BTree', 'btree', false, false, false, false, 'Database', 'Active')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityIndexField')} ("ID", "EntityIndexID", "EntityFieldID", "Sequence", "Role", "SortDirection") VALUES ('${entityIndexFieldId}', '${entityIndexId}', '${dropFieldId}', 1, 'Key', 'ASC')`,
                    );
                    await p.ExecuteSQL(`DROP VIEW ${qObj(viewName)}`);
                    await p.ExecuteSQL(`DROP INDEX ${qObj(indexName)}`);
                    await p.ExecuteSQL(`ALTER TABLE ${qObj(tableName)} DROP COLUMN "DropMe"`);
                    await p.ExecuteSQL(`CREATE VIEW ${qObj(viewName)} AS SELECT "ID" FROM ${qObj(tableName)}`);
                    await p.ExecuteSQL(`SELECT * FROM ${qObj('spDeleteUnneededEntityFields')}('', '${entityId}')`);
                } else {
                    await p.ExecuteSQL(
                        `CREATE TABLE ${qObj(tableName)} ([ID] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_${tableName}] PRIMARY KEY ([ID]), [DropMe] NVARCHAR(100) NULL)`,
                    );
                    await p.ExecuteSQL(`CREATE INDEX [${indexName}] ON ${qObj(tableName)} ([DropMe])`);
                    await p.ExecuteSQL(
                        `CREATE VIEW ${qObj(viewName)} AS SELECT [ID], [DropMe] FROM ${qObj(tableName)}`,
                        undefined,
                        MarkInternalRLSSessionStampSkip({ description: 'W2P5 create temp view' }, 'ddl-or-non-tx'),
                        ctx.User,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('Entity')} ([ID], [Name], [SchemaName], [BaseTable], [BaseView], [VirtualEntity], [IncludeInAPI]) VALUES ('${entityId}', N'W2P5 Temp ${tag}', N'${schema}', N'${tableName}', N'${viewName}', 0, 0)`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityField')} ([ID], [EntityID], [Sequence], [Name], [Type], [Length], [AllowsNull], [IsPrimaryKey], [IsVirtual], [AutoIncrement], [AllowUpdateAPI], [IsComputed], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsUnique]) VALUES ` +
                        `('${idFieldId}', '${entityId}', 1, N'ID', N'uniqueidentifier', 16, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1), ` +
                        `('${dropFieldId}', '${entityId}', 2, N'DropMe', N'nvarchar', 200, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0)`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityIndex')} ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [HasExpressions], [Source], [Status]) VALUES ('${entityIndexId}', '${entityId}', N'${indexName}', N'BTree', N'NONCLUSTERED', 0, 0, 0, 0, N'Database', N'Active')`,
                    );
                    await p.ExecuteSQL(
                        `INSERT INTO ${qObj('EntityIndexField')} ([ID], [EntityIndexID], [EntityFieldID], [Sequence], [Role], [SortDirection]) VALUES ('${entityIndexFieldId}', '${entityIndexId}', '${dropFieldId}', 1, N'Key', N'ASC')`,
                    );
                    await p.ExecuteSQL(`DROP VIEW ${qObj(viewName)}`);
                    await p.ExecuteSQL(`DROP INDEX [${indexName}] ON ${qObj(tableName)}`);
                    await p.ExecuteSQL(`ALTER TABLE ${qObj(tableName)} DROP COLUMN [DropMe]`);
                    await p.ExecuteSQL(
                        `CREATE VIEW ${qObj(viewName)} AS SELECT [ID] FROM ${qObj(tableName)}`,
                        undefined,
                        MarkInternalRLSSessionStampSkip({ description: 'W2P5 recreate temp view' }, 'ddl-or-non-tx'),
                        ctx.User,
                    );
                    await p.ExecuteSQL(
                        `EXEC ${qObj('spDeleteUnneededEntityFields')} @ExcludedSchemaNames = N'', @EntityIDs = N'${entityId}'`,
                    );
                }

                const remainingField = await p.ExecuteSQL<IdRow>(
                    `SELECT ${q('ID')} FROM ${qObj('EntityField')} WHERE ${q('ID')} = '${dropFieldId}'`,
                );
                const remainingIdxField = await p.ExecuteSQL<IdRow>(
                    `SELECT ${q('ID')} FROM ${qObj('EntityIndexField')} WHERE ${q('ID')} = '${entityIndexFieldId}'`,
                );
                const survivingIdField = await p.ExecuteSQL<IdRow>(
                    `SELECT ${q('ID')} FROM ${qObj('EntityField')} WHERE ${q('ID')} = '${idFieldId}'`,
                );
                Assert(remainingField.length === 0, 'Expected spDeleteUnneededEntityFields to delete dropped indexed EntityField');
                Assert(
                    remainingIdxField.length === 0,
                    'Expected FK_EntityIndexField_EntityField ON DELETE CASCADE to delete EntityIndexField referencing dropped column',
                );
                Assert(survivingIdField.length === 1, 'Expected non-dropped ID EntityField to remain untouched');
            } catch (err: unknown) {
                mainError = err;
                throw err;
            } finally {
                const cleanupErrors: string[] = [];
                const execCleanup = async (sql: string): Promise<void> => {
                    try {
                        await p.ExecuteSQL?.(sql);
                    } catch (err: unknown) {
                        cleanupErrors.push(`${sql}: ${err instanceof Error ? err.message : String(err)}`);
                    }
                };
                await execCleanup(`DELETE FROM ${qObj('EntityIndexField')} WHERE ${q('EntityIndexID')} = '${entityIndexId}'`);
                await execCleanup(`DELETE FROM ${qObj('EntityIndex')} WHERE ${q('ID')} = '${entityIndexId}'`);
                await execCleanup(`DELETE FROM ${qObj('EntityField')} WHERE ${q('EntityID')} = '${entityId}'`);
                await execCleanup(`DELETE FROM ${qObj('Entity')} WHERE ${q('ID')} = '${entityId}'`);
                await execCleanup(`DROP VIEW IF EXISTS ${qObj(viewName)}`);
                await execCleanup(`DROP TABLE IF EXISTS ${qObj(tableName)}`);
                const leftover = await p.ExecuteSQL<IdRow>(
                    `SELECT ${q('ID')} FROM ${qObj('Entity')} WHERE ${q('ID')} = '${entityId}'`,
                );
                if (leftover.length > 0) {
                    cleanupErrors.push(`Leftover Entity row ${entityId} after W2P5 cleanup`);
                }
                if (cleanupErrors.length > 0) {
                    const cleanupMsg = `W2P5 cleanup failed:\n${cleanupErrors.join('\n')}`;
                    if (mainError) {
                        const mainMsg = mainError instanceof Error ? mainError.message : String(mainError);
                        throw new Error(`${mainMsg}\n\nAdditionally, ${cleanupMsg}`);
                    }
                    throw new Error(cleanupMsg);
                }
            }
        },
    },
];

for (const check of CanonWave2PathRankingChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
