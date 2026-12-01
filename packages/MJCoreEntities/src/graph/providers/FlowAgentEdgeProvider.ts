import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJActionEntityType,
    MJAIAgentActionEntityType,
    MJAIAgentEntityType,
    MJAIAgentStepEntityType,
    MJAIAgentTypeEntityType,
} from '../../generated/entities/__mj';
import {
    IsCanonStateAdmitted,
    type BaseCanonMemberAdapter,
    type CanonMemberFieldBag,
} from '../canon-members/BaseCanonMemberAdapter';
import { CanonMemberAdapterRegistry } from '../canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../canon-members/CoreCanonMemberAdapters';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

/** Configuration for {@link FlowAgentEdgeProvider}. */
export interface FlowAgentEdgeProviderConfig {
    Include?: Array<'Steps' | 'Actions'>;
    MaxRowsPerStep?: number;
}

const AGENTS_ENTITY = 'MJ: AI Agents';
const AGENT_TYPES_ENTITY = 'MJ: AI Agent Types';
const AGENT_STEPS_ENTITY = 'MJ: AI Agent Steps';
const AGENT_ACTIONS_ENTITY = 'MJ: AI Agent Actions';
const ACTIONS_ENTITY = 'MJ: Actions';
const FLOW_COMPOSE_WEIGHT = 0.9; // Deterministic flow-agent composition weight

type AgentTypeRow = Pick<MJAIAgentTypeEntityType, 'ID' | 'Name' | 'DriverClass'>;
type AgentRow = Pick<MJAIAgentEntityType, 'ID' | 'Name' | 'TypeID' | 'Status'>;
type AgentStepRow = Pick<MJAIAgentStepEntityType, 'ID' | 'AgentID' | 'Name' | 'StepType' | 'ActionID' | 'SubAgentID' | 'Status'>;
type AgentActionRow = Pick<MJAIAgentActionEntityType, 'ID' | 'AgentID' | 'ActionID' | 'Status'>;
type ActionRow = Pick<
    MJActionEntityType,
    'ID' | 'Name' | 'Status' | 'Type' | 'Code' | 'RuntimeActionConfiguration' | 'CodeApprovalStatus' | 'CodeApprovedAt' | 'CodeApprovedByUserID'
>;

interface AdmittedFlowAgent {
    readonly Row: AgentRow;
    readonly Status: 'Approved' | 'Proposed';
}

interface AdmittedAction {
    readonly Row: ActionRow;
    readonly Status: 'Approved' | 'Proposed';
}

/**
 * Derived edge provider for saved Flow AI Agents (Canon U2 / Slice 2.1).
 *
 * Identifies saved flow agents via `MJ: AI Agent Types` (`DriverClass = 'FlowAgentType'` or `Name = 'Flow'`)
 * and projects `Composes` edges from active flow agents to their approved step/bound actions (`MJ: Actions`,
 * gated by {@link ActionCanonMemberAdapter} per D53) and active sub-agents (`MJ: AI Agents`).
 * Non-flow agents (e.g. `Loop`) and `Disabled` agents are excluded.
 */
@RegisterClass(BaseGraphEdgeProvider, 'FlowAgentEdgeProvider')
export class FlowAgentEdgeProvider extends BaseGraphEdgeProvider<FlowAgentEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0 || !MatchesEdgeTypeFilter('Composes', request.EdgeTypes)) {
            return [];
        }
        LoadCoreCanonMemberAdapters();
        const actionAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(ACTIONS_ENTITY);
        if (!actionAdapter) {
            return [];
        }

        const includeSet = new Set(ctx.Config?.Include ?? ['Steps', 'Actions']);
        const agentIds = new UUIDSet();
        const actionIds = new UUIDSet();
        for (const n of request.Nodes) {
            const lower = n.EntityName.trim().toLowerCase();
            if (lower === 'mj: ai agents' || lower === 'ai agents') {
                agentIds.Add(n.RecordID);
            } else if (lower === 'mj: actions' || lower === 'actions') {
                actionIds.Add(n.RecordID);
            }
        }
        if (agentIds.Size === 0 && actionIds.Size === 0) {
            return [];
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const includeProposed = request.IncludeProposed === true;
        const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);

        const flowTypeIds = await this.resolveFlowAgentTypeIds(ctx);
        if (flowTypeIds.Size === 0) {
            return [];
        }

        const agentsMetaId = ctx.Provider.EntityByName(AGENTS_ENTITY)?.ID;
        const actionsMetaId = ctx.Provider.EntityByName(ACTIONS_ENTITY)?.ID;
        const flowAgentCache = new UUIDMap<AdmittedFlowAgent | null>();
        const anyAgentCache = new UUIDMap<AdmittedFlowAgent | null>();
        const actionCache = new UUIDMap<AdmittedAction | null>();
        const emittedIds = new Set<string>();
        const edges: GraphEdgeView[] = [];

        if (includeSet.has('Steps')) {
            await this.collectStepEdges(
                agentIds, actionIds, wantOut, wantIn, includeProposed, maxRows,
                flowTypeIds, agentsMetaId, actionsMetaId, actionAdapter,
                flowAgentCache, anyAgentCache, actionCache, emittedIds, ctx, edges,
            );
        }

        if (includeSet.has('Actions') && ((wantOut && agentIds.Size > 0) || (wantIn && actionIds.Size > 0))) {
            await this.collectAgentActionEdges(
                agentIds, actionIds, wantOut, wantIn, includeProposed, maxRows,
                flowTypeIds, agentsMetaId, actionsMetaId, actionAdapter,
                flowAgentCache, actionCache, emittedIds, ctx, edges,
            );
        }

        return edges;
    }

    private async resolveFlowAgentTypeIds(ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>): Promise<UUIDSet> {
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentTypeRow>(
            {
                EntityName: AGENT_TYPES_ENTITY,
                ExtraFilter: `[DriverClass] = 'FlowAgentType' OR [Name] = 'Flow'`,
                Fields: ['ID', 'Name', 'DriverClass'],
                ResultType: 'simple',
            },
            ctx.User,
        );
        const ids = new UUIDSet();
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.ID) ids.Add(row.ID);
            }
        }
        return ids;
    }

    private async collectStepEdges(
        agentIds: UUIDSet,
        actionIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        flowTypeIds: UUIDSet,
        agentsMetaId: string | undefined,
        actionsMetaId: string | undefined,
        actionAdapter: BaseCanonMemberAdapter,
        flowAgentCache: UUIDMap<AdmittedFlowAgent | null>,
        anyAgentCache: UUIDMap<AdmittedFlowAgent | null>,
        actionCache: UUIDMap<AdmittedAction | null>,
        emittedIds: Set<string>,
        ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const clauses: string[] = [];
        if (wantOut && agentIds.Size > 0) {
            clauses.push(`[AgentID] IN (${Array.from(agentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && actionIds.Size > 0) {
            clauses.push(`[ActionID] IN (${Array.from(actionIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && agentIds.Size > 0) {
            clauses.push(`[SubAgentID] IN (${Array.from(agentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (clauses.length === 0) return;

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentStepRow>(
            {
                EntityName: AGENT_STEPS_ENTITY,
                ExtraFilter: `[Status] = 'Active' AND ([ActionID] IS NOT NULL OR [SubAgentID] IS NOT NULL) AND (${clauses.join(' OR ')})`,
                Fields: ['ID', 'AgentID', 'Name', 'StepType', 'ActionID', 'SubAgentID', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        if (res.Results.length >= maxRows) {
            this.LogTruncation('FlowAgentEdgeProvider', AGENT_STEPS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const needFlowAgents = new UUIDSet();
        const needSubAgents = new UUIDSet();
        const needActions = new UUIDSet();
        for (const step of res.Results) {
            if (step.AgentID && !flowAgentCache.Has(step.AgentID)) needFlowAgents.Add(step.AgentID);
            if (step.SubAgentID && !anyAgentCache.Has(step.SubAgentID)) needSubAgents.Add(step.SubAgentID);
            if (step.ActionID && !actionCache.Has(step.ActionID)) needActions.Add(step.ActionID);
        }
        await Promise.all([
            needFlowAgents.Size > 0
                ? this.loadAgents(needFlowAgents, flowTypeIds, includeProposed, maxRows, flowAgentCache, ctx)
                : Promise.resolve(),
            needSubAgents.Size > 0
                ? this.loadAgents(needSubAgents, null, includeProposed, maxRows, anyAgentCache, ctx)
                : Promise.resolve(),
            needActions.Size > 0
                ? this.loadActions(needActions, actionAdapter, includeProposed, maxRows, actionCache, ctx)
                : Promise.resolve(),
        ]);

        for (const step of res.Results) {
            const flowAgent = step.AgentID ? flowAgentCache.Get(step.AgentID) : null;
            if (!flowAgent) continue;

            if (step.ActionID) {
                const matchFrontier =
                    (wantOut && agentIds.Has(flowAgent.Row.ID)) || (wantIn && actionIds.Has(step.ActionID));
                const action = matchFrontier ? actionCache.Get(step.ActionID) : null;
                if (action) {
                    const sNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: flowAgent.Row.ID };
                    const tNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: action.Row.ID };
                    const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
                    const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
                    const edgeId = `derived:FlowAgentEdgeProvider:Composes:${sKey}:${tKey}`;
                    if (!emittedIds.has(edgeId)) {
                        emittedIds.add(edgeId);
                        edges.push({
                            ID: edgeId,
                            GraphName: ctx.Graph.Name,
                            TypeName: 'Composes',
                            InverseTypeName: 'Composed Into',
                            Source: sNode,
                            Target: tNode,
                            IsDirected: true,
                            Weight: FLOW_COMPOSE_WEIGHT,
                            Description: `Flow agent ${flowAgent.Row.Name} invokes action ${action.Row.Name} (step ${step.Name})`,
                            Attributes: { StepID: step.ID, StepName: step.Name, StepType: step.StepType },
                            Origin: 'Derived',
                            Status: flowAgent.Status === 'Proposed' || action.Status === 'Proposed' ? 'Proposed' : 'Approved',
                            Confidence: null,
                        });
                    }
                }
            }

            if (step.SubAgentID && !UUIDsEqual(step.AgentID, step.SubAgentID)) {
                const matchFrontier =
                    (wantOut && agentIds.Has(flowAgent.Row.ID)) || (wantIn && agentIds.Has(step.SubAgentID));
                const subAgent = matchFrontier ? anyAgentCache.Get(step.SubAgentID) : null;
                if (subAgent) {
                    const sNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: flowAgent.Row.ID };
                    const tNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: subAgent.Row.ID };
                    const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
                    const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
                    const edgeId = `derived:FlowAgentEdgeProvider:Composes:${sKey}:${tKey}`;
                    if (!emittedIds.has(edgeId)) {
                        emittedIds.add(edgeId);
                        edges.push({
                            ID: edgeId,
                            GraphName: ctx.Graph.Name,
                            TypeName: 'Composes',
                            InverseTypeName: 'Composed Into',
                            Source: sNode,
                            Target: tNode,
                            IsDirected: true,
                            Weight: FLOW_COMPOSE_WEIGHT,
                            Description: `Flow agent ${flowAgent.Row.Name} invokes sub-agent ${subAgent.Row.Name} (step ${step.Name})`,
                            Attributes: { StepID: step.ID, StepName: step.Name, StepType: step.StepType },
                            Origin: 'Derived',
                            Status: flowAgent.Status === 'Proposed' || subAgent.Status === 'Proposed' ? 'Proposed' : 'Approved',
                            Confidence: null,
                        });
                    }
                }
            }
        }
    }

    private async collectAgentActionEdges(
        agentIds: UUIDSet,
        actionIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        flowTypeIds: UUIDSet,
        agentsMetaId: string | undefined,
        actionsMetaId: string | undefined,
        actionAdapter: BaseCanonMemberAdapter,
        flowAgentCache: UUIDMap<AdmittedFlowAgent | null>,
        actionCache: UUIDMap<AdmittedAction | null>,
        emittedIds: Set<string>,
        ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const clauses: string[] = [];
        if (wantOut && agentIds.Size > 0) {
            clauses.push(`[AgentID] IN (${Array.from(agentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && actionIds.Size > 0) {
            clauses.push(`[ActionID] IN (${Array.from(actionIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentActionRow>(
            {
                EntityName: AGENT_ACTIONS_ENTITY,
                ExtraFilter: `[Status] = 'Active' AND (${clauses.join(' OR ')})`,
                Fields: ['ID', 'AgentID', 'ActionID', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        if (res.Results.length >= maxRows) {
            this.LogTruncation('FlowAgentEdgeProvider', AGENT_ACTIONS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const needAgents = new UUIDSet();
        const needActions = new UUIDSet();
        for (const row of res.Results) {
            if (row.AgentID && !flowAgentCache.Has(row.AgentID)) needAgents.Add(row.AgentID);
            if (row.ActionID && !actionCache.Has(row.ActionID)) needActions.Add(row.ActionID);
        }
        await Promise.all([
            needAgents.Size > 0
                ? this.loadAgents(needAgents, flowTypeIds, includeProposed, maxRows, flowAgentCache, ctx)
                : Promise.resolve(),
            needActions.Size > 0
                ? this.loadActions(needActions, actionAdapter, includeProposed, maxRows, actionCache, ctx)
                : Promise.resolve(),
        ]);

        for (const row of res.Results) {
            const flowAgent = row.AgentID ? flowAgentCache.Get(row.AgentID) : null;
            const action = row.ActionID ? actionCache.Get(row.ActionID) : null;
            if (!flowAgent || !action) continue;
            const sNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: flowAgent.Row.ID };
            const tNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: action.Row.ID };
            const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
            const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
            const edgeId = `derived:FlowAgentEdgeProvider:Composes:${sKey}:${tKey}`;
            if (emittedIds.has(edgeId)) continue;
            emittedIds.add(edgeId);
            edges.push({
                ID: edgeId,
                GraphName: ctx.Graph.Name,
                TypeName: 'Composes',
                InverseTypeName: 'Composed Into',
                Source: sNode,
                Target: tNode,
                IsDirected: true,
                Weight: FLOW_COMPOSE_WEIGHT,
                Description: `Flow agent ${flowAgent.Row.Name} uses action ${action.Row.Name}`,
                Attributes: { AgentActionID: row.ID },
                Origin: 'Derived',
                Status: flowAgent.Status === 'Proposed' || action.Status === 'Proposed' ? 'Proposed' : 'Approved',
                Confidence: null,
            });
        }
    }

    private async loadAgents(
        ids: UUIDSet,
        restrictFlowTypeIds: UUIDSet | null,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedFlowAgent | null>,
        ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>,
    ): Promise<void> {
        const quoted = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentRow>(
            {
                EntityName: AGENTS_ENTITY,
                ExtraFilter: `[ID] IN (${quoted})`,
                Fields: ['ID', 'Name', 'TypeID', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const isFlow = !restrictFlowTypeIds || (Boolean(row.TypeID) && restrictFlowTypeIds.Has(row.TypeID!));
                if (!isFlow) {
                    cache.Set(row.ID, null);
                } else if (row.Status === 'Active') {
                    cache.Set(row.ID, { Row: row, Status: 'Approved' });
                } else if (includeProposed && row.Status === 'Pending') {
                    cache.Set(row.ID, { Row: row, Status: 'Proposed' });
                } else {
                    cache.Set(row.ID, null);
                }
            }
        }
        for (const id of ids) {
            if (!cache.Has(id)) cache.Set(id, null);
        }
    }

    private async loadActions(
        ids: UUIDSet,
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedAction | null>,
        ctx: GraphProviderContext<FlowAgentEdgeProviderConfig>,
    ): Promise<void> {
        const quoted = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<ActionRow>(
            {
                EntityName: ACTIONS_ENTITY,
                ExtraFilter: `[ID] IN (${quoted})`,
                Fields: ['ID', 'Name', 'Status', 'Type', 'Code', 'RuntimeActionConfiguration', 'CodeApprovalStatus', 'CodeApprovedAt', 'CodeApprovedByUserID'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const evaluation = await adapter.Evaluate(row as unknown as CanonMemberFieldBag);
                if (IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed })) {
                    cache.Set(row.ID, { Row: row, Status: evaluation.State === 'Proposed' ? 'Proposed' : 'Approved' });
                } else {
                    cache.Set(row.ID, null);
                }
            }
        }
        for (const id of ids) {
            if (!cache.Has(id)) cache.Set(id, null);
        }
    }
}

/** Tree-shaking anchor for {@link FlowAgentEdgeProvider}. */
export function LoadFlowAgentEdgeProvider(): void {
    void FlowAgentEdgeProvider;
}
