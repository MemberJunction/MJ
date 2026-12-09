import { LogError, RunView } from '@memberjunction/core';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJEntityActionEntityType } from '../../generated/entities/__mj';
import type { BaseCanonMemberAdapter } from '../canon-members/BaseCanonMemberAdapter';
import { CanonMemberAdapterRegistry } from '../canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../canon-members/CoreCanonMemberAdapters';
import {
    BaseGraphEdgeProvider,
    BuildSqlInClause,
    CORE_ACTION_PROVIDER_FIELDS,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type ActionProviderRow,
    type AdmittedActionRow,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

/** Configuration for {@link ActionMetadataEdgeProvider}. */
export interface ActionMetadataEdgeProviderConfig {
    Include?: Array<'EntityActions' | 'ActionLinks'>;
    MaxRowsPerStep?: number;
}

const PROVIDER_NAME = 'ActionMetadataEdgeProvider';
const ACTIONS_ENTITY = 'MJ: Actions';
const ENTITY_ACTIONS_ENTITY = 'MJ: Entity Actions';
const ENTITIES_ENTITY = 'MJ: Entities';
const ACTION_EDGE_WEIGHT = 0.85; // Approved executable action relationship weight

type ActionLinkExtraField = 'ParentID' | 'CompensationActionID';
const ACTION_LINK_EXTRA_FIELDS: readonly ActionLinkExtraField[] = ['ParentID', 'CompensationActionID'];
type ActionRow = ActionProviderRow<ActionLinkExtraField>;
type AdmittedAction = AdmittedActionRow<ActionLinkExtraField>;
type EntityActionRow = Pick<MJEntityActionEntityType, 'ID' | 'EntityID' | 'ActionID' | 'Status' | 'Sequence'>;

/**
 * Derived edge provider for approved `MJ: Actions` (Canon U2 / Slice 2.1, Decision D53).
 *
 * Projects `DependsOn` edges from approved actions to `MJ: Entities` (via active `MJ: Entity Actions`)
 * and to parent/compensation actions (`ParentID`, `CompensationActionID`). Enforces
 * {@link ActionCanonMemberAdapter} fail-closed: generated, code-bearing, or runtime actions MUST have
 * `Status === 'Active'` AND `CodeApprovalStatus === 'Approved'` regardless of `Type`.
 */
@RegisterClass(BaseGraphEdgeProvider, PROVIDER_NAME)
export class ActionMetadataEdgeProvider extends BaseGraphEdgeProvider<ActionMetadataEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<ActionMetadataEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0 || !MatchesEdgeTypeFilter('DependsOn', request.EdgeTypes)) {
            return [];
        }
        LoadCoreCanonMemberAdapters();
        const actionAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(ACTIONS_ENTITY);
        if (!actionAdapter) {
            return [];
        }

        const includeSet = new Set(ctx.Config?.Include ?? ['EntityActions', 'ActionLinks']);
        const actionIds = new UUIDSet();
        const entityIds = new UUIDSet();
        for (const n of request.Nodes) {
            const lower = n.EntityName.trim().toLowerCase();
            if (lower === 'mj: actions' || lower === 'actions') {
                actionIds.Add(n.RecordID);
            } else if (lower === 'mj: entities' || lower === 'entities') {
                entityIds.Add(n.RecordID);
            }
        }
        if (actionIds.Size === 0 && entityIds.Size === 0) {
            return [];
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const includeProposed = request.IncludeProposed === true;
        const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);
        const actionsMetaId = ctx.Provider.EntityByName(ACTIONS_ENTITY)?.ID;
        const entitiesMetaId = ctx.Provider.EntityByName(ENTITIES_ENTITY)?.ID;

        const actionCache = new UUIDMap<AdmittedAction | null>();
        const edges: GraphEdgeView[] = [];

        if (includeSet.has('EntityActions')) {
            await this.collectEntityActionEdges(
                actionIds,
                entityIds,
                wantOut,
                wantIn,
                includeProposed,
                maxRows,
                actionsMetaId,
                entitiesMetaId,
                actionAdapter,
                actionCache,
                ctx,
                edges,
            );
        }

        if (includeSet.has('ActionLinks') && actionIds.Size > 0) {
            await this.collectActionLinkEdges(
                actionIds,
                wantOut,
                wantIn,
                includeProposed,
                maxRows,
                actionsMetaId,
                actionAdapter,
                actionCache,
                ctx,
                edges,
            );
        }

        return edges;
    }

    private async collectEntityActionEdges(
        actionIds: UUIDSet,
        entityIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        actionsMetaId: string | undefined,
        entitiesMetaId: string | undefined,
        adapter: BaseCanonMemberAdapter,
        cache: UUIDMap<AdmittedAction | null>,
        ctx: GraphProviderContext<ActionMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const dirClauses: string[] = [];
        if (wantOut && actionIds.Size > 0) {
            dirClauses.push(BuildSqlInClause('ActionID', actionIds));
        }
        if (wantIn && entityIds.Size > 0) {
            dirClauses.push(BuildSqlInClause('EntityID', entityIds));
        }
        if (dirClauses.length === 0) {
            return;
        }

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const eaRes = await rv.RunView<EntityActionRow>(
            {
                EntityName: ENTITY_ACTIONS_ENTITY,
                ExtraFilter: `[Status] = 'Active' AND (${dirClauses.join(' OR ')})`,
                Fields: ['ID', 'EntityID', 'ActionID', 'Status', 'Sequence'],
                OrderBy: '[Sequence], [ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!eaRes.Success) {
            LogError(`${PROVIDER_NAME}: failed loading ${ENTITY_ACTIONS_ENTITY} in graph "${ctx.Graph.Name}": ${eaRes.ErrorMessage}`);
            return;
        }
        if (!Array.isArray(eaRes.Results) || eaRes.Results.length === 0) {
            return;
        }
        if (eaRes.Results.length >= maxRows) {
            this.LogTruncation(PROVIDER_NAME, ENTITY_ACTIONS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const neededIds = new UUIDSet();
        for (const row of eaRes.Results) {
            if (row.ActionID && !cache.Has(row.ActionID)) {
                neededIds.Add(row.ActionID);
            }
        }
        if (neededIds.Size > 0) {
            await this.LoadAndAdmitActions(
                neededIds,
                adapter,
                includeProposed,
                maxRows,
                cache,
                ctx,
                PROVIDER_NAME,
                ACTION_LINK_EXTRA_FIELDS,
            );
        }

        for (const ea of eaRes.Results) {
            if (!ea.ActionID || !ea.EntityID) {
                continue;
            }
            const admitted = cache.Get(ea.ActionID);
            if (!admitted) {
                continue;
            }
            const targetEntity = ctx.Provider.EntityByID(ea.EntityID);
            const actionNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: admitted.Row.ID };
            const entityNode: GraphNodeRef = { EntityName: ENTITIES_ENTITY, EntityID: entitiesMetaId, RecordID: ea.EntityID };
            const sKey = FormatGraphNodeKey(actionNode.EntityID ?? actionNode.EntityName, actionNode.RecordID);
            const tKey = FormatGraphNodeKey(entityNode.EntityID ?? entityNode.EntityName, entityNode.RecordID);
            edges.push({
                ID: `derived:${PROVIDER_NAME}:DependsOn:${sKey}:${tKey}:${ea.ID}`,
                GraphName: ctx.Graph.Name,
                TypeName: 'DependsOn',
                InverseTypeName: 'RequiredBy',
                Source: actionNode,
                Target: entityNode,
                IsDirected: true,
                Weight: ACTION_EDGE_WEIGHT,
                Description: `Action ${admitted.Row.Name} operates on entity ${targetEntity?.Name ?? ea.EntityID}`,
                Attributes: { EntityActionID: ea.ID, Sequence: ea.Sequence },
                Origin: 'Derived',
                Status: admitted.Status,
                Confidence: null,
            });
        }
    }

    private async collectActionLinkEdges(
        actionIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        actionsMetaId: string | undefined,
        adapter: BaseCanonMemberAdapter,
        cache: UUIDMap<AdmittedAction | null>,
        ctx: GraphProviderContext<ActionMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const idList = this.FormatIdList(actionIds);
        const clauses: string[] = [];
        if (wantOut) {
            clauses.push(`([ID] IN (${idList}) AND ([ParentID] IS NOT NULL OR [CompensationActionID] IS NOT NULL))`);
        }
        if (wantIn) {
            clauses.push(`[ParentID] IN (${idList})`, `[CompensationActionID] IN (${idList})`);
        }
        if (clauses.length === 0) {
            return;
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<ActionRow>(
            {
                EntityName: ACTIONS_ENTITY,
                ExtraFilter: clauses.join(' OR '),
                Fields: [...CORE_ACTION_PROVIDER_FIELDS, ...ACTION_LINK_EXTRA_FIELDS],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success) {
            LogError(`${PROVIDER_NAME}: failed loading ${ACTIONS_ENTITY} links in graph "${ctx.Graph.Name}": ${res.ErrorMessage}`);
            return;
        }
        if (!Array.isArray(res.Results) || res.Results.length === 0) {
            return;
        }
        if (res.Results.length >= maxRows) {
            this.LogTruncation(PROVIDER_NAME, ACTIONS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const missingTargets = new UUIDSet();
        for (const row of res.Results) {
            await this.AdmitActionRow(row, adapter, includeProposed, cache);
            if (row.ParentID && !cache.Has(row.ParentID)) missingTargets.Add(row.ParentID);
            if (row.CompensationActionID && !cache.Has(row.CompensationActionID)) missingTargets.Add(row.CompensationActionID);
        }
        if (missingTargets.Size > 0) {
            await this.LoadAndAdmitActions(
                missingTargets,
                adapter,
                includeProposed,
                maxRows,
                cache,
                ctx,
                PROVIDER_NAME,
                ACTION_LINK_EXTRA_FIELDS,
            );
        }

        const emitted = new Set<string>();
        for (const row of res.Results) {
            const source = cache.Get(row.ID);
            if (!source) continue;
            const links: Array<{ TargetId: string | null; Role: string }> = [
                { TargetId: row.ParentID, Role: 'ParentAction' },
                { TargetId: row.CompensationActionID, Role: 'CompensationAction' },
            ];
            for (const link of links) {
                if (!link.TargetId || UUIDsEqual(row.ID, link.TargetId)) continue;
                const matchFrontier =
                    (wantOut && actionIds.Has(row.ID)) || (wantIn && actionIds.Has(link.TargetId));
                if (!matchFrontier) continue;
                const target = cache.Get(link.TargetId);
                if (!target) continue;
                const sourceNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: source.Row.ID };
                const targetNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: target.Row.ID };
                const sKey = FormatGraphNodeKey(sourceNode.EntityID ?? sourceNode.EntityName, sourceNode.RecordID);
                const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
                const edgeId = `derived:${PROVIDER_NAME}:DependsOn:${sKey}:${tKey}:${link.Role}`;
                if (emitted.has(edgeId)) continue;
                emitted.add(edgeId);
                edges.push({
                    ID: edgeId,
                    GraphName: ctx.Graph.Name,
                    TypeName: 'DependsOn',
                    InverseTypeName: 'RequiredBy',
                    Source: sourceNode,
                    Target: targetNode,
                    IsDirected: true,
                    Weight: ACTION_EDGE_WEIGHT,
                    Description: `Action ${source.Row.Name} references ${link.Role} ${target.Row.Name}`,
                    Attributes: { Role: link.Role },
                    Origin: 'Derived',
                    Status: source.Status === 'Proposed' || target.Status === 'Proposed' ? 'Proposed' : 'Approved',
                    Confidence: null,
                });
            }
        }
    }
}

/** Tree-shaking anchor for {@link ActionMetadataEdgeProvider}. */
export function LoadActionMetadataEdgeProvider(): void {
    void ActionMetadataEdgeProvider;
}
