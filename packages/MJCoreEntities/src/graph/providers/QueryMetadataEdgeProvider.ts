import { BaseEntity, RunView, type IMetadataProvider, type QueryInfo, type UserInfo } from '@memberjunction/core';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { QueryEngine } from '../../engines/QueryEngine';
import { GraphEngine } from '../GraphEngine';
import type { MJQueryDependencyEntity, MJQueryEntityEntity } from '../../generated/entity_subclasses';
import {
    IsCanonStateAdmitted,
    ResolveStaleMemberPolicy,
    type BaseCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberRecord,
    type StaleMemberPolicy,
} from '../canon-members/BaseCanonMemberAdapter';
import { CanonFingerprintRecording } from '../canon-members/CanonFingerprintRecording';
import { CanonMemberAdapterRegistry } from '../canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../canon-members/CoreCanonMemberAdapters';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
    type GraphSnapshotRecord,
} from '../BaseGraphEdgeProvider';

/**
 * Configuration for {@link QueryMetadataEdgeProvider}.
 */
export interface QueryMetadataEdgeProviderConfig {
    Include?: Array<'Reads' | 'Composes'>;
}

interface QueryFrontierSets {
    QueryIds: UUIDSet;
    EntityIds: UUIDSet;
    AbvIds: UUIDSet;
    WantOut: boolean;
    WantIn: boolean;
    IncludeProposed: boolean;
    StalePolicy: StaleMemberPolicy;
    QueriesMetaEntityId: string | undefined;
    EntitiesMetaEntityId: string | undefined;
    AbvMetaEntityId: string | undefined;
}

interface QueryEdgeAdmission {
    Included: boolean;
    Status: 'Approved' | 'Proposed';
    IsStale: boolean;
    StaleWarning?: string;
}

/**
 * Metadata-scale derived edge provider that projects `Reads` (`MJ: Queries` -> `MJ: Entities` or
 * `MJ: Entity Alternate Base Views`) and `Composes` (`MJ: Queries` -> `MJ: Queries`) edges from
 * `QueryEngine.Instance` caches with zero additional queries.
 *
 * Enforces {@link QueryCanonMemberAdapter} `CanonState` and Decision D20 {@link StaleMemberPolicy}
 * so unapproved, rejected, expired, or stale queries never leak into Canon traversals.
 */
@RegisterClass(BaseGraphEdgeProvider, 'QueryMetadataEdgeProvider')
export class QueryMetadataEdgeProvider extends BaseGraphEdgeProvider<QueryMetadataEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0) {
            return [];
        }
        LoadCoreCanonMemberAdapters();
        const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: Queries');
        if (!adapter) {
            return [];
        }

        const frontier = this.buildFrontierSets(request, ctx);
        const includeSet = new Set(ctx.Config?.Include ?? ['Reads', 'Composes']);
        const evalCache = new UUIDMap<CanonMemberEvaluation | null>();
        const edges: GraphEdgeView[] = [];

        if (includeSet.has('Reads') && MatchesEdgeTypeFilter('Reads', request.EdgeTypes)) {
            await this.collectReadsEdges(frontier, ctx, adapter, evalCache, edges);
        }
        if (includeSet.has('Composes') && MatchesEdgeTypeFilter('Composes', request.EdgeTypes)) {
            await this.collectComposesEdges(frontier, ctx, adapter, evalCache, edges);
        }
        return edges;
    }

    private buildFrontierSets(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>,
    ): QueryFrontierSets {
        const queryIds = new UUIDSet();
        const entityIds = new UUIDSet();
        const abvIds = new UUIDSet();
        for (const n of request.Nodes) {
            const nameLower = n.EntityName.trim().toLowerCase();
            if (nameLower === 'mj: queries' || nameLower === 'queries') {
                queryIds.Add(n.RecordID);
            } else if (nameLower === 'mj: entities' || nameLower === 'entities') {
                entityIds.Add(n.RecordID);
            } else if (
                nameLower === 'mj: entity alternate base views' ||
                nameLower === 'entity alternate base views'
            ) {
                abvIds.Add(n.RecordID);
            }
        }
        return {
            QueryIds: queryIds,
            EntityIds: entityIds,
            AbvIds: abvIds,
            WantOut: request.Direction === 'Out' || request.Direction === 'Both',
            WantIn: request.Direction === 'In' || request.Direction === 'Both',
            IncludeProposed: request.IncludeProposed === true,
            StalePolicy: ResolveStaleMemberPolicy(
                ctx.Graph?.StaleMemberPolicy,
                request.StaleMemberPolicy ?? ctx.StaleMemberPolicy,
            ),
            QueriesMetaEntityId: ctx.Provider.EntityByName('MJ: Queries')?.ID,
            EntitiesMetaEntityId: ctx.Provider.EntityByName('MJ: Entities')?.ID,
            AbvMetaEntityId: ctx.Provider.EntityByName('MJ: Entity Alternate Base Views')?.ID,
        };
    }

    private async loadQueryEntitiesForContext(ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>): Promise<MJQueryEntityEntity[]> {
        if (!GraphEngine.Instance.IsSecondaryQueryProvider(ctx.Provider)) {
            return QueryEngine.Instance.QueryEntities ?? [];
        }
        if (!ctx.Provider.EntityByName?.('MJ: Query Entities')) {
            return [];
        }
        const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJQueryEntityEntity>(
            {
                EntityName: 'MJ: Query Entities',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            ctx.User,
        );
        return res.Success && Array.isArray(res.Results) ? res.Results : [];
    }

    private async loadQueryDependenciesForContext(ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>): Promise<MJQueryDependencyEntity[]> {
        if (!GraphEngine.Instance.IsSecondaryQueryProvider(ctx.Provider)) {
            return QueryEngine.Instance.QueryDependencies ?? [];
        }
        if (!ctx.Provider.EntityByName?.('MJ: Query Dependencies')) {
            return [];
        }
        const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJQueryDependencyEntity>(
            {
                EntityName: 'MJ: Query Dependencies',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            ctx.User,
        );
        return res.Success && Array.isArray(res.Results) ? res.Results : [];
    }

    private async collectReadsEdges(
        frontier: QueryFrontierSets,
        ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>,
        adapter: BaseCanonMemberAdapter,
        evalCache: UUIDMap<CanonMemberEvaluation | null>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const queryEntities: MJQueryEntityEntity[] = await this.loadQueryEntitiesForContext(ctx);
        for (const qe of queryEntities) {
            const matches = this.readsEdgeMatchesFrontier(qe, frontier);
            if (!matches) {
                continue;
            }
            const sourceEval = await this.evaluateQuery(qe.QueryID, adapter, evalCache, ctx);
            const admission = admitQueryEdgeEndpoints(sourceEval, null, frontier.IncludeProposed, frontier.StalePolicy);
            if (!admission.Included) {
                continue;
            }
            edges.push(this.buildReadsEdge(qe, frontier, ctx.Graph.Name, admission));
        }
    }

    private readsEdgeMatchesFrontier(qe: MJQueryEntityEntity, frontier: QueryFrontierSets): boolean {
        if (qe.AlternateBaseViewID) {
            return (
                (frontier.WantOut && frontier.QueryIds.Has(qe.QueryID)) ||
                (frontier.WantIn && frontier.AbvIds.Has(qe.AlternateBaseViewID))
            );
        }
        if (qe.EntityID) {
            return (
                (frontier.WantOut && frontier.QueryIds.Has(qe.QueryID)) ||
                (frontier.WantIn && frontier.EntityIds.Has(qe.EntityID))
            );
        }
        return false;
    }

    private buildReadsEdge(
        qe: MJQueryEntityEntity,
        frontier: QueryFrontierSets,
        graphName: string,
        admission: QueryEdgeAdmission,
    ): GraphEdgeView {
        const queryNode: GraphNodeRef = {
            EntityName: 'MJ: Queries',
            EntityID: frontier.QueriesMetaEntityId,
            RecordID: qe.QueryID,
        };
        const isAbv = Boolean(qe.AlternateBaseViewID);
        const targetNode: GraphNodeRef = isAbv
            ? {
                EntityName: 'MJ: Entity Alternate Base Views',
                EntityID: frontier.AbvMetaEntityId,
                RecordID: qe.AlternateBaseViewID!,
            }
            : {
                EntityName: 'MJ: Entities',
                EntityID: frontier.EntitiesMetaEntityId,
                RecordID: qe.EntityID,
            };
        const sKey = FormatGraphNodeKey(queryNode.EntityID ?? queryNode.EntityName, queryNode.RecordID);
        const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
        const baseAttributes: GraphSnapshotRecord = isAbv
            ? { EntityID: qe.EntityID, AlternateBaseViewID: qe.AlternateBaseViewID }
            : { EntityID: qe.EntityID };
        if (admission.IsStale) {
            baseAttributes['CanonState'] = 'Stale';
            if (admission.StaleWarning) {
                baseAttributes['StaleWarning'] = admission.StaleWarning;
            }
        }
        return {
            ID: `derived:QueryMetadataEdgeProvider:Reads:${sKey}:${tKey}`,
            GraphName: graphName,
            TypeName: 'Reads',
            InverseTypeName: 'Read By',
            Source: queryNode,
            Target: targetNode,
            IsDirected: true,
            Weight: 0.8,
            Description: isAbv ? 'Query reads alternate base view' : 'Query reads entity',
            Attributes: baseAttributes,
            Origin: 'Derived',
            Status: admission.Status,
            Confidence: null,
        };
    }

    private async collectComposesEdges(
        frontier: QueryFrontierSets,
        ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>,
        adapter: BaseCanonMemberAdapter,
        evalCache: UUIDMap<CanonMemberEvaluation | null>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const dependencies: MJQueryDependencyEntity[] = await this.loadQueryDependenciesForContext(ctx);
        for (const dep of dependencies) {
            if (!dep.QueryID || !dep.DependsOnQueryID) {
                continue;
            }
            const matchFrontier =
                (frontier.WantOut && frontier.QueryIds.Has(dep.QueryID)) ||
                (frontier.WantIn && frontier.QueryIds.Has(dep.DependsOnQueryID));
            if (!matchFrontier) {
                continue;
            }
            const [sourceEval, targetEval] = await Promise.all([
                this.evaluateQuery(dep.QueryID, adapter, evalCache, ctx),
                this.evaluateQuery(dep.DependsOnQueryID, adapter, evalCache, ctx),
            ]);
            const admission = admitQueryEdgeEndpoints(sourceEval, targetEval, frontier.IncludeProposed, frontier.StalePolicy);
            if (!admission.Included) {
                continue;
            }
            edges.push(this.buildComposesEdge(dep, frontier, ctx.Graph.Name, admission));
        }
    }

    private buildComposesEdge(
        dep: MJQueryDependencyEntity,
        frontier: QueryFrontierSets,
        graphName: string,
        admission: QueryEdgeAdmission,
    ): GraphEdgeView {
        const sourceNode: GraphNodeRef = {
            EntityName: 'MJ: Queries',
            EntityID: frontier.QueriesMetaEntityId,
            RecordID: dep.QueryID,
        };
        const targetNode: GraphNodeRef = {
            EntityName: 'MJ: Queries',
            EntityID: frontier.QueriesMetaEntityId,
            RecordID: dep.DependsOnQueryID,
        };
        const sKey = FormatGraphNodeKey(sourceNode.EntityID ?? sourceNode.EntityName, sourceNode.RecordID);
        const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
        const attributes: GraphSnapshotRecord = {};
        if (dep.Alias) {
            attributes['Alias'] = dep.Alias;
        }
        if (admission.IsStale) {
            attributes['CanonState'] = 'Stale';
            if (admission.StaleWarning) {
                attributes['StaleWarning'] = admission.StaleWarning;
            }
        }
        return {
            ID: `derived:QueryMetadataEdgeProvider:Composes:${sKey}:${tKey}`,
            GraphName: graphName,
            TypeName: 'Composes',
            InverseTypeName: 'Composed Into',
            Source: sourceNode,
            Target: targetNode,
            IsDirected: true,
            Weight: 0.9,
            Description: dep.ReferencePath ? `Composes ${dep.ReferencePath}` : 'Composes query',
            Attributes: Object.keys(attributes).length > 0 ? attributes : null,
            Origin: 'Derived',
            Status: admission.Status,
            Confidence: null,
        };
    }

    private async evaluateQuery(
        queryId: string,
        adapter: BaseCanonMemberAdapter,
        evalCache: UUIDMap<CanonMemberEvaluation | null>,
        ctx: GraphProviderContext<QueryMetadataEdgeProviderConfig>,
    ): Promise<CanonMemberEvaluation | null> {
        if (evalCache.Has(queryId)) {
            return evalCache.Get(queryId) ?? null;
        }
        // Opus R15-H7: On a secondary provider, resolve queries strictly from ctx.Provider.Queries
        // (never falling back to primary QueryEngine.Instance).
        const isSecondary = GraphEngine.Instance.IsSecondaryQueryProvider(ctx.Provider);
        const query = isSecondary
            ? (ctx.Provider.Queries ?? []).find((q) => UUIDsEqual(q.ID, queryId))
            : QueryEngine.Instance.FindQueryByID(queryId);
        if (!query) {
            evalCache.Set(queryId, null);
            return null;
        }
        let queryRecord: CanonMemberRecord;
        let secondaryQueryRows: Parameters<BaseCanonMemberAdapter['Evaluate']>[1] | undefined;
        if (isSecondary) {
            const secondaryInput = await GraphEngine.Instance.LoadSecondaryQueryEvaluationInput(
                query,
                ctx.Provider,
                ctx.User,
                adapter.RequiredFields,
            );
            queryRecord = secondaryInput.Record;
            secondaryQueryRows = { Provider: ctx.Provider, QueryRows: secondaryInput.QueryRows };
        } else {
            queryRecord = query as CanonMemberRecord;
            secondaryQueryRows = { Provider: ctx.Provider };
        }
        const evaluation = await adapter.Evaluate(queryRecord, secondaryQueryRows);
        CanonFingerprintRecording.Instance.RequestIfNeeded(evaluation, adapter.EntityName, query.ID, ctx.Provider);
        evalCache.Set(queryId, evaluation);
        return evaluation;
    }
}

function admitQueryEdgeEndpoints(
    sourceEval: CanonMemberEvaluation | null,
    targetEval: CanonMemberEvaluation | null,
    includeProposed: boolean,
    stalePolicy: StaleMemberPolicy,
): QueryEdgeAdmission {
    if (!sourceEval || !IsCanonStateAdmitted(sourceEval.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
        return { Included: false, Status: 'Approved', IsStale: false };
    }
    if (targetEval !== null && !IsCanonStateAdmitted(targetEval.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
        return { Included: false, Status: 'Approved', IsStale: false };
    }
    const isProposed = sourceEval.State === 'Proposed' || targetEval?.State === 'Proposed';
    const isStale = sourceEval.State === 'Stale' || targetEval?.State === 'Stale';
    return {
        Included: true,
        Status: isProposed ? 'Proposed' : 'Approved',
        IsStale: isStale,
        StaleWarning: sourceEval.StaleWarning ?? targetEval?.StaleWarning,
    };
}

/** Tree-shaking anchor for {@link QueryMetadataEdgeProvider}. */
export function LoadQueryMetadataEdgeProvider(): void {
    void QueryMetadataEdgeProvider;
}
