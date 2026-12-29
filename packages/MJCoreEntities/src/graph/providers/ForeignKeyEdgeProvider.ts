import { EntityInfo, RunView } from '@memberjunction/core';
import { RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BaseGraphEdgeProvider,
    BuildSqlInClause,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphDataProvider,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

/**
 * Parent-entity scope predicate applied by {@link ForeignKeyEdgeProvider} to restrict projected
 * edges to source rows whose parent record satisfies `[Field] IN (Value)`.
 *
 * Evaluated via a batched `RunView` on the parent entity under `ctx.User`, so it works identically
 * on SQL Server and PostgreSQL and enforces caller permissions and row-level security on both
 * entities without cross-table SQL joins.
 */
export interface ForeignKeyScopeFilter {
    /** FK column on the source entity pointing to the scoping parent entity (e.g. `'ContentItemID'`). */
    ForeignKeyField: string;
    /** Optional parent entity name (inferred from `ForeignKeyField`'s `RelatedEntity` when omitted). */
    EntityName?: string;
    /** Column on the parent entity to match (e.g. `'ContentSourceID'`). */
    Field: string;
    /** Scalar value or array of allowed values required on the parent entity column. */
    Value: string | readonly string[];
}

/**
 * Configuration for {@link ForeignKeyEdgeProvider}.
 */
export interface ForeignKeyEdgeProviderConfig {
    EntityName?: string;
    SourceEntity?: string;
    ForeignKeyField: string;
    TargetEntity?: string;
    EdgeType?: string;
    EdgeTypeName?: string;
    Weight?: number;
    Reverse?: boolean;
    MaxRowsPerStep?: number;
    /**
     * A SQL predicate ANDed onto every read, in the source entity's columns — e.g.
     * `[DeleteStatus] IS NULL` to leave out soft-deleted rows, or `[ParentChunkID] IS NULL` to
     * project only top-level rows. Written by whoever configures the graph (an administrator, in
     * metadata), never from request input; it is still read as the caller, so row-level security applies.
     */
    ExtraFilter?: string;
    /**
     * Optional parent-entity scope filter restricting derived edges to source rows whose parent
     * record matches `Field = Value` (or `IN Value`). Fails closed if the scope entity, field, or
     * values are missing or unreadable to `ctx.User`.
     */
    ScopeFilter?: ForeignKeyScopeFilter;
}

interface ResolvedScopeFilter {
    ScopeFkFieldName: string;
    ScopeEntityName: string;
    ScopePkFieldName: string;
    ScopeMatchFieldName: string;
    AllowedValues: readonly string[];
    MatchesEdgeFk: boolean;
}

interface PartitionedFrontier {
    SourceNodeIds: string[];
    TargetNodeIds: string[];
}

const DEFAULT_FOREIGN_KEY_EDGE_WEIGHT = 0.6; // Default weight when config.Weight is unset (matches References edge type)

/**
 * Projects derived edges from a foreign-key column on a business or metadata entity
 * (e.g., `Invoices.MemberID` $\to$ `Members`). Batches one `RunView` per expansion step under `ctx.User`.
 */
@RegisterClass(BaseGraphEdgeProvider, 'ForeignKeyEdgeProvider')
export class ForeignKeyEdgeProvider extends BaseGraphEdgeProvider<ForeignKeyEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<ForeignKeyEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        const config = ctx.Config;
        const sourceEntityName = config?.EntityName ?? config?.SourceEntity;
        if (!sourceEntityName || !config?.ForeignKeyField || !request.Nodes?.length) {
            return [];
        }
        const edgeType = config.EdgeType?.trim() || config.EdgeTypeName?.trim() || 'References';
        if (!MatchesEdgeTypeFilter(edgeType, request.EdgeTypes)) {
            return [];
        }

        const sourceEntityInfo = ctx.Provider.EntityByName(sourceEntityName);
        if (!sourceEntityInfo) {
            return [];
        }
        const fkField = sourceEntityInfo.Fields.find(
            (f) => f.Name.trim().toLowerCase() === config.ForeignKeyField.trim().toLowerCase(),
        );
        const relatedEntityName = config.TargetEntity ?? fkField?.RelatedEntity;
        const targetEntityInfo = fkField && relatedEntityName ? ctx.Provider.EntityByName(relatedEntityName) : undefined;
        if (!fkField || !targetEntityInfo) {
            return [];
        }

        const resolvedScope = config.ScopeFilter
            ? this.resolveScopeFilter(config.ScopeFilter, sourceEntityInfo, fkField.Name, ctx.Provider)
            : undefined;
        if (config.ScopeFilter && !resolvedScope) {
            return [];
        }

        const pkFieldName = sourceEntityInfo.FirstPrimaryKey.Name; // first-pk-ok: Graph node keys address single-PK or URL-segment records via FirstPrimaryKey
        const frontier = this.partitionFrontier(request.Nodes, sourceEntityInfo, targetEntityInfo);
        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const checkSourceIds = config.Reverse ? wantIn : wantOut;
        const checkTargetIds = config.Reverse ? wantOut : wantIn;

        let effectiveTargetIds = frontier.TargetNodeIds;
        let preFilteredAllRows = false;
        if (resolvedScope?.MatchesEdgeFk && checkTargetIds && effectiveTargetIds.length > 0) {
            const allowedTargets = await this.queryAllowedParentIds(effectiveTargetIds, resolvedScope, ctx);
            effectiveTargetIds = effectiveTargetIds.filter((id) => allowedTargets.Has(id));
            preFilteredAllRows = !(checkSourceIds && frontier.SourceNodeIds.length > 0);
        }

        const predicates = this.buildFrontierPredicates(
            pkFieldName,
            fkField.Name,
            checkSourceIds ? frontier.SourceNodeIds : [],
            checkTargetIds ? effectiveTargetIds : [],
        );
        if (predicates.length === 0) {
            return [];
        }

        const rows = await this.fetchSourceRows(
            sourceEntityInfo.Name,
            pkFieldName,
            fkField.Name,
            resolvedScope && !preFilteredAllRows ? resolvedScope.ScopeFkFieldName : undefined,
            predicates,
            ctx,
        );
        if (rows.length === 0) {
            return [];
        }

        const scopedRows =
            resolvedScope && !preFilteredAllRows
                ? await this.filterRowsByScope(rows, resolvedScope, ctx)
                : rows;

        return this.buildEdges(scopedRows, pkFieldName, fkField.Name, sourceEntityInfo, targetEntityInfo, edgeType, ctx);
    }

    private resolveScopeFilter(
        scopeFilter: ForeignKeyScopeFilter,
        sourceEntityInfo: EntityInfo,
        edgeFkFieldName: string,
        provider: GraphDataProvider,
    ): ResolvedScopeFilter | null {
        const rawValues = typeof scopeFilter.Value === 'string' ? [scopeFilter.Value] : Array.isArray(scopeFilter.Value) ? scopeFilter.Value : [];
        const allowedValues = Array.from(new Set(rawValues.map((v) => v.trim()).filter((v) => v.length > 0)));
        if (allowedValues.length === 0 || !scopeFilter.ForeignKeyField?.trim() || !scopeFilter.Field?.trim()) {
            return null;
        }

        const scopeFkField = sourceEntityInfo.Fields.find(
            (f) => f.Name.trim().toLowerCase() === scopeFilter.ForeignKeyField.trim().toLowerCase(),
        );
        if (!scopeFkField) {
            return null;
        }

        const scopeEntityName = scopeFilter.EntityName?.trim() || scopeFkField.RelatedEntity?.trim();
        const scopeEntityInfo = scopeEntityName ? provider.EntityByName(scopeEntityName) : undefined;
        if (!scopeEntityInfo) {
            return null;
        }

        const scopeMatchField = scopeEntityInfo.Fields.find(
            (f) => f.Name.trim().toLowerCase() === scopeFilter.Field.trim().toLowerCase(),
        );
        if (!scopeMatchField) {
            return null;
        }

        const scopePkFieldName = scopeEntityInfo.FirstPrimaryKey.Name; // first-pk-ok: Graph node keys address single-PK records via FirstPrimaryKey
        return {
            ScopeFkFieldName: scopeFkField.Name,
            ScopeEntityName: scopeEntityInfo.Name,
            ScopePkFieldName: scopePkFieldName,
            ScopeMatchFieldName: scopeMatchField.Name,
            AllowedValues: allowedValues,
            MatchesEdgeFk: scopeFkField.Name.toLowerCase() === edgeFkFieldName.toLowerCase(),
        };
    }

    private partitionFrontier(
        nodes: readonly GraphNodeRef[],
        sourceEntityInfo: EntityInfo,
        targetEntityInfo: EntityInfo,
    ): PartitionedFrontier {
        const sourceNodeIds: string[] = [];
        const targetNodeIds: string[] = [];
        const sourceNameLower = sourceEntityInfo.Name.trim().toLowerCase();
        const targetNameLower = targetEntityInfo.Name.trim().toLowerCase();

        for (const node of nodes) {
            const nodeNameLower = node.EntityName.trim().toLowerCase();
            if (nodeNameLower === sourceNameLower || (node.EntityID != null && UUIDsEqual(node.EntityID, sourceEntityInfo.ID))) {
                sourceNodeIds.push(node.RecordID);
            }
            if (nodeNameLower === targetNameLower || (node.EntityID != null && UUIDsEqual(node.EntityID, targetEntityInfo.ID))) {
                targetNodeIds.push(node.RecordID);
            }
        }
        return { SourceNodeIds: sourceNodeIds, TargetNodeIds: targetNodeIds };
    }

    private buildFrontierPredicates(
        pkFieldName: string,
        fkFieldName: string,
        sourceNodeIds: readonly string[],
        targetNodeIds: readonly string[],
    ): string[] {
        const predicates: string[] = [];
        if (sourceNodeIds.length > 0) {
            predicates.push(BuildSqlInClause(pkFieldName, sourceNodeIds));
        }
        if (targetNodeIds.length > 0) {
            predicates.push(BuildSqlInClause(fkFieldName, targetNodeIds));
        }
        return predicates;
    }

    private async fetchSourceRows(
        sourceEntityName: string,
        pkFieldName: string,
        fkFieldName: string,
        scopeFkFieldName: string | undefined,
        predicates: readonly string[],
        ctx: GraphProviderContext<ForeignKeyEdgeProviderConfig>,
    ): Promise<Record<string, unknown>[]> {
        const extra = ctx.Config.ExtraFilter?.trim();
        const filter = `([${fkFieldName}] IS NOT NULL) AND (${predicates.join(' OR ')})${extra ? ` AND (${extra})` : ''}`;
        const maxRows = ResolveMaxRowsPerStep(ctx.Config.MaxRowsPerStep);
        const fields = [pkFieldName, fkFieldName];
        if (scopeFkFieldName && !fields.some((f) => f.toLowerCase() === scopeFkFieldName.toLowerCase())) {
            fields.push(scopeFkFieldName);
        }

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const runResult = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: sourceEntityName,
                ExtraFilter: filter,
                Fields: fields,
                OrderBy: `[${fkFieldName}], [${pkFieldName}]`,
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!runResult.Success || !Array.isArray(runResult.Results)) {
            return [];
        }
        if (runResult.Results.length >= maxRows) {
            this.LogTruncation('ForeignKeyEdgeProvider', sourceEntityName, maxRows, ctx.Graph.Name);
        }
        return runResult.Results;
    }

    private async filterRowsByScope(
        rows: readonly Record<string, unknown>[],
        scope: ResolvedScopeFilter,
        ctx: GraphProviderContext<ForeignKeyEdgeProviderConfig>,
    ): Promise<Record<string, unknown>[]> {
        const parentIds: string[] = [];
        for (const row of rows) {
            const rawParentId = row[scope.ScopeFkFieldName];
            if (rawParentId != null) {
                parentIds.push(String(rawParentId));
            }
        }
        if (parentIds.length === 0) {
            return [];
        }
        const allowedParents = await this.queryAllowedParentIds(parentIds, scope, ctx);
        return rows.filter((row) => {
            const rawParentId = row[scope.ScopeFkFieldName];
            return rawParentId != null && allowedParents.Has(String(rawParentId));
        });
    }

    private async queryAllowedParentIds(
        candidateIds: readonly string[],
        scope: ResolvedScopeFilter,
        ctx: GraphProviderContext<ForeignKeyEdgeProviderConfig>,
    ): Promise<UUIDSet> {
        const uniqueIds = Array.from(new Set(candidateIds.map((id) => id.trim()).filter((id) => id.length > 0)));
        if (uniqueIds.length === 0) {
            return new UUIDSet();
        }
        const filter = `(${BuildSqlInClause(scope.ScopePkFieldName, uniqueIds)}) AND (${BuildSqlInClause(scope.ScopeMatchFieldName, scope.AllowedValues)})`;
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: scope.ScopeEntityName,
                ExtraFilter: filter,
                Fields: [scope.ScopePkFieldName],
                OrderBy: `[${scope.ScopePkFieldName}]`,
                ResultType: 'simple',
                MaxRows: uniqueIds.length,
            },
            ctx.User,
        );
        const allowed = new UUIDSet();
        if (!res.Success || !Array.isArray(res.Results)) {
            return allowed;
        }
        for (const row of res.Results) {
            const pk = row[scope.ScopePkFieldName];
            if (pk != null) {
                allowed.Add(String(pk));
            }
        }
        return allowed;
    }

    private buildEdges(
        rows: readonly Record<string, unknown>[],
        pkFieldName: string,
        fkFieldName: string,
        sourceEntityInfo: EntityInfo,
        targetEntityInfo: EntityInfo,
        edgeType: string,
        ctx: GraphProviderContext<ForeignKeyEdgeProviderConfig>,
    ): GraphEdgeView[] {
        const weight = typeof ctx.Config.Weight === 'number' ? ctx.Config.Weight : DEFAULT_FOREIGN_KEY_EDGE_WEIGHT;
        const edges: GraphEdgeView[] = [];

        for (const row of rows) {
            const rawPk = row[pkFieldName];
            const rawFk = row[fkFieldName];
            if (rawPk == null || rawFk == null) {
                continue;
            }
            const fromNode: GraphNodeRef = ctx.Config.Reverse
                ? { EntityName: targetEntityInfo.Name, EntityID: targetEntityInfo.ID, RecordID: String(rawFk) }
                : { EntityName: sourceEntityInfo.Name, EntityID: sourceEntityInfo.ID, RecordID: String(rawPk) };
            const toNode: GraphNodeRef = ctx.Config.Reverse
                ? { EntityName: sourceEntityInfo.Name, EntityID: sourceEntityInfo.ID, RecordID: String(rawPk) }
                : { EntityName: targetEntityInfo.Name, EntityID: targetEntityInfo.ID, RecordID: String(rawFk) };

            const sourceKey = FormatGraphNodeKey(fromNode.EntityID ?? fromNode.EntityName, fromNode.RecordID);
            const targetKey = FormatGraphNodeKey(toNode.EntityID ?? toNode.EntityName, toNode.RecordID);

            edges.push({
                ID: `derived:ForeignKeyEdgeProvider:${edgeType}:${sourceKey}:${targetKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: edgeType,
                Source: fromNode,
                Target: toNode,
                IsDirected: true,
                Weight: weight,
                Description: `${sourceEntityInfo.Name}.${fkFieldName} -> ${targetEntityInfo.Name}`,
                Attributes: { ForeignKeyField: fkFieldName },
                Origin: 'Derived',
                Status: 'Approved',
                Confidence: null,
            });
        }
        return edges;
    }
}

/** Tree-shaking anchor for {@link ForeignKeyEdgeProvider}. */
export function LoadForeignKeyEdgeProvider(): void {
    void ForeignKeyEdgeProvider;
}
