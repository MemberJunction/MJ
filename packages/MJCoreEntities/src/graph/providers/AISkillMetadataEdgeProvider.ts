import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    MJActionEntityType,
    MJAIAgentEntityType,
    MJAIAgentSkillEntityType,
    MJAISkillActionEntityType,
    MJAISkillEntityType,
    MJAISkillSubAgentEntityType,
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

/** Configuration for {@link AISkillMetadataEdgeProvider}. */
export interface AISkillMetadataEdgeProviderConfig {
    Include?: Array<'Actions' | 'SubAgents' | 'AgentSkills'>;
    MaxRowsPerStep?: number;
}

const SKILLS_ENTITY = 'MJ: AI Skills';
const SKILL_ACTIONS_ENTITY = 'MJ: AI Skill Actions';
const SKILL_SUB_AGENTS_ENTITY = 'MJ: AI Skill Sub Agents';
const AGENT_SKILLS_ENTITY = 'MJ: AI Agent Skills';
const ACTIONS_ENTITY = 'MJ: Actions';
const AGENTS_ENTITY = 'MJ: AI Agents';
const SKILL_ACTION_WEIGHT = 0.9; // Direct skill-to-action tool binding weight
const SKILL_AGENT_WEIGHT = 0.85; // Skill-to-agent / agent-to-skill binding weight

type SkillRow = Pick<MJAISkillEntityType, 'ID' | 'Name' | 'Status' | 'CanonApprovedAt' | 'CanonApprovedByUserID'>;
type SkillActionRow = Pick<MJAISkillActionEntityType, 'ID' | 'SkillID' | 'ActionID' | 'Role' | 'ExposeToModel'>;
type SkillSubAgentRow = Pick<MJAISkillSubAgentEntityType, 'ID' | 'SkillID' | 'SubAgentID'>;
type AgentSkillRow = Pick<MJAIAgentSkillEntityType, 'ID' | 'AgentID' | 'SkillID' | 'Status'>;
type ActionRow = Pick<
    MJActionEntityType,
    'ID' | 'Name' | 'Status' | 'Type' | 'Code' | 'RuntimeActionConfiguration' | 'CodeApprovalStatus' | 'CodeApprovedAt' | 'CodeApprovedByUserID'
>;
type AgentRow = Pick<MJAIAgentEntityType, 'ID' | 'Name' | 'Status'>;

interface AdmittedSkill {
    readonly Row: SkillRow;
    readonly Status: 'Approved' | 'Proposed';
}

interface AdmittedAction {
    readonly Row: ActionRow;
    readonly Status: 'Approved' | 'Proposed';
}

interface AdmittedAgent {
    readonly Row: AgentRow;
    readonly Status: 'Approved' | 'Proposed';
}

/**
 * Derived edge provider for active `MJ: AI Skills` (Canon U2 / Slice 2.1).
 *
 * Projects `DependsOn` edges between active skills and their approved actions (`MJ: AI Skill Actions`),
 * active sub-agents (`MJ: AI Skill Sub Agents`), and active agent grants (`MJ: AI Agent Skills`).
 * Enforces {@link AISkillCanonMemberAdapter} and {@link ActionCanonMemberAdapter} (D53) on every edge.
 */
@RegisterClass(BaseGraphEdgeProvider, 'AISkillMetadataEdgeProvider')
export class AISkillMetadataEdgeProvider extends BaseGraphEdgeProvider<AISkillMetadataEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0 || !MatchesEdgeTypeFilter('DependsOn', request.EdgeTypes)) {
            return [];
        }
        LoadCoreCanonMemberAdapters();
        const skillAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(SKILLS_ENTITY);
        const actionAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(ACTIONS_ENTITY);
        if (!skillAdapter || !actionAdapter) {
            return [];
        }

        const includeSet = new Set(ctx.Config?.Include ?? ['Actions', 'SubAgents', 'AgentSkills']);
        const skillIds = new UUIDSet();
        const actionIds = new UUIDSet();
        const agentIds = new UUIDSet();
        for (const n of request.Nodes) {
            const lower = n.EntityName.trim().toLowerCase();
            if (lower === 'mj: ai skills' || lower === 'ai skills') {
                skillIds.Add(n.RecordID);
            } else if (lower === 'mj: actions' || lower === 'actions') {
                actionIds.Add(n.RecordID);
            } else if (lower === 'mj: ai agents' || lower === 'ai agents') {
                agentIds.Add(n.RecordID);
            }
        }
        if (skillIds.Size === 0 && actionIds.Size === 0 && agentIds.Size === 0) {
            return [];
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const includeProposed = request.IncludeProposed === true;
        const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);
        const skillsMetaId = ctx.Provider.EntityByName(SKILLS_ENTITY)?.ID;
        const actionsMetaId = ctx.Provider.EntityByName(ACTIONS_ENTITY)?.ID;
        const agentsMetaId = ctx.Provider.EntityByName(AGENTS_ENTITY)?.ID;

        const skillCache = new UUIDMap<AdmittedSkill | null>();
        const actionCache = new UUIDMap<AdmittedAction | null>();
        const agentCache = new UUIDMap<AdmittedAgent | null>();
        const edges: GraphEdgeView[] = [];

        if (includeSet.has('Actions') && ((wantOut && skillIds.Size > 0) || (wantIn && actionIds.Size > 0))) {
            await this.collectSkillActionEdges(
                skillIds, actionIds, wantOut, wantIn, includeProposed, maxRows,
                skillsMetaId, actionsMetaId, skillAdapter, actionAdapter, skillCache, actionCache, ctx, edges,
            );
        }

        if (includeSet.has('SubAgents') && ((wantOut && skillIds.Size > 0) || (wantIn && agentIds.Size > 0))) {
            await this.collectSkillSubAgentEdges(
                skillIds, agentIds, wantOut, wantIn, includeProposed, maxRows,
                skillsMetaId, agentsMetaId, skillAdapter, skillCache, agentCache, ctx, edges,
            );
        }

        if (includeSet.has('AgentSkills') && ((wantOut && agentIds.Size > 0) || (wantIn && skillIds.Size > 0))) {
            await this.collectAgentSkillEdges(
                agentIds, skillIds, wantOut, wantIn, includeProposed, maxRows,
                agentsMetaId, skillsMetaId, skillAdapter, agentCache, skillCache, ctx, edges,
            );
        }

        return edges;
    }

    private async collectSkillActionEdges(
        skillIds: UUIDSet,
        actionIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        skillsMetaId: string | undefined,
        actionsMetaId: string | undefined,
        skillAdapter: BaseCanonMemberAdapter,
        actionAdapter: BaseCanonMemberAdapter,
        skillCache: UUIDMap<AdmittedSkill | null>,
        actionCache: UUIDMap<AdmittedAction | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const clauses: string[] = [];
        if (wantOut && skillIds.Size > 0) {
            clauses.push(`[SkillID] IN (${Array.from(skillIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && actionIds.Size > 0) {
            clauses.push(`[ActionID] IN (${Array.from(actionIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<SkillActionRow>(
            {
                EntityName: SKILL_ACTIONS_ENTITY,
                ExtraFilter: clauses.join(' OR '),
                Fields: ['ID', 'SkillID', 'ActionID', 'Role', 'ExposeToModel'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        if (res.Results.length >= maxRows) {
            this.LogTruncation('AISkillMetadataEdgeProvider', SKILL_ACTIONS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const needSkills = new UUIDSet();
        const needActions = new UUIDSet();
        for (const r of res.Results) {
            if (r.SkillID && !skillCache.Has(r.SkillID)) needSkills.Add(r.SkillID);
            if (r.ActionID && !actionCache.Has(r.ActionID)) needActions.Add(r.ActionID);
        }
        await Promise.all([
            needSkills.Size > 0 ? this.loadSkills(needSkills, skillAdapter, includeProposed, maxRows, skillCache, ctx) : Promise.resolve(),
            needActions.Size > 0 ? this.loadActions(needActions, actionAdapter, includeProposed, maxRows, actionCache, ctx) : Promise.resolve(),
        ]);

        for (const r of res.Results) {
            const skill = r.SkillID ? skillCache.Get(r.SkillID) : null;
            const action = r.ActionID ? actionCache.Get(r.ActionID) : null;
            if (!skill || !action) continue;
            const sNode: GraphNodeRef = { EntityName: SKILLS_ENTITY, EntityID: skillsMetaId, RecordID: skill.Row.ID };
            const tNode: GraphNodeRef = { EntityName: ACTIONS_ENTITY, EntityID: actionsMetaId, RecordID: action.Row.ID };
            const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
            const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
            edges.push({
                ID: `derived:AISkillMetadataEdgeProvider:DependsOn:${sKey}:${tKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: 'DependsOn',
                InverseTypeName: 'RequiredBy',
                Source: sNode,
                Target: tNode,
                IsDirected: true,
                Weight: SKILL_ACTION_WEIGHT,
                Description: `AI Skill ${skill.Row.Name} uses action ${action.Row.Name}`,
                Attributes: { Role: r.Role, ExposeToModel: r.ExposeToModel },
                Origin: 'Derived',
                Status: skill.Status === 'Proposed' || action.Status === 'Proposed' ? 'Proposed' : 'Approved',
                Confidence: null,
            });
        }
    }

    private async collectSkillSubAgentEdges(
        skillIds: UUIDSet,
        agentIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        skillsMetaId: string | undefined,
        agentsMetaId: string | undefined,
        skillAdapter: BaseCanonMemberAdapter,
        skillCache: UUIDMap<AdmittedSkill | null>,
        agentCache: UUIDMap<AdmittedAgent | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const clauses: string[] = [];
        if (wantOut && skillIds.Size > 0) {
            clauses.push(`[SkillID] IN (${Array.from(skillIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && agentIds.Size > 0) {
            clauses.push(`[SubAgentID] IN (${Array.from(agentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<SkillSubAgentRow>(
            {
                EntityName: SKILL_SUB_AGENTS_ENTITY,
                ExtraFilter: clauses.join(' OR '),
                Fields: ['ID', 'SkillID', 'SubAgentID'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        if (res.Results.length >= maxRows) {
            this.LogTruncation('AISkillMetadataEdgeProvider', SKILL_SUB_AGENTS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const needSkills = new UUIDSet();
        const needAgents = new UUIDSet();
        for (const r of res.Results) {
            if (r.SkillID && !skillCache.Has(r.SkillID)) needSkills.Add(r.SkillID);
            if (r.SubAgentID && !agentCache.Has(r.SubAgentID)) needAgents.Add(r.SubAgentID);
        }
        await Promise.all([
            needSkills.Size > 0 ? this.loadSkills(needSkills, skillAdapter, includeProposed, maxRows, skillCache, ctx) : Promise.resolve(),
            needAgents.Size > 0 ? this.loadAgents(needAgents, includeProposed, maxRows, agentCache, ctx) : Promise.resolve(),
        ]);

        for (const r of res.Results) {
            const skill = r.SkillID ? skillCache.Get(r.SkillID) : null;
            const agent = r.SubAgentID ? agentCache.Get(r.SubAgentID) : null;
            if (!skill || !agent) continue;
            const sNode: GraphNodeRef = { EntityName: SKILLS_ENTITY, EntityID: skillsMetaId, RecordID: skill.Row.ID };
            const tNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: agent.Row.ID };
            const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
            const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
            edges.push({
                ID: `derived:AISkillMetadataEdgeProvider:DependsOn:${sKey}:${tKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: 'DependsOn',
                InverseTypeName: 'RequiredBy',
                Source: sNode,
                Target: tNode,
                IsDirected: true,
                Weight: SKILL_AGENT_WEIGHT,
                Description: `AI Skill ${skill.Row.Name} invokes sub-agent ${agent.Row.Name}`,
                Attributes: { LinkKind: 'SkillSubAgent' },
                Origin: 'Derived',
                Status: skill.Status === 'Proposed' || agent.Status === 'Proposed' ? 'Proposed' : 'Approved',
                Confidence: null,
            });
        }
    }

    private async collectAgentSkillEdges(
        agentIds: UUIDSet,
        skillIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        maxRows: number,
        agentsMetaId: string | undefined,
        skillsMetaId: string | undefined,
        skillAdapter: BaseCanonMemberAdapter,
        agentCache: UUIDMap<AdmittedAgent | null>,
        skillCache: UUIDMap<AdmittedSkill | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const clauses: string[] = [];
        if (wantOut && agentIds.Size > 0) {
            clauses.push(`[AgentID] IN (${Array.from(agentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        if (wantIn && skillIds.Size > 0) {
            clauses.push(`[SkillID] IN (${Array.from(skillIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentSkillRow>(
            {
                EntityName: AGENT_SKILLS_ENTITY,
                ExtraFilter: `[Status] = 'Active' AND (${clauses.join(' OR ')})`,
                Fields: ['ID', 'AgentID', 'SkillID', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) return;
        if (res.Results.length >= maxRows) {
            this.LogTruncation('AISkillMetadataEdgeProvider', AGENT_SKILLS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const needAgents = new UUIDSet();
        const needSkills = new UUIDSet();
        for (const r of res.Results) {
            if (r.AgentID && !agentCache.Has(r.AgentID)) needAgents.Add(r.AgentID);
            if (r.SkillID && !skillCache.Has(r.SkillID)) needSkills.Add(r.SkillID);
        }
        await Promise.all([
            needAgents.Size > 0 ? this.loadAgents(needAgents, includeProposed, maxRows, agentCache, ctx) : Promise.resolve(),
            needSkills.Size > 0 ? this.loadSkills(needSkills, skillAdapter, includeProposed, maxRows, skillCache, ctx) : Promise.resolve(),
        ]);

        for (const r of res.Results) {
            const agent = r.AgentID ? agentCache.Get(r.AgentID) : null;
            const skill = r.SkillID ? skillCache.Get(r.SkillID) : null;
            if (!agent || !skill) continue;
            const sNode: GraphNodeRef = { EntityName: AGENTS_ENTITY, EntityID: agentsMetaId, RecordID: agent.Row.ID };
            const tNode: GraphNodeRef = { EntityName: SKILLS_ENTITY, EntityID: skillsMetaId, RecordID: skill.Row.ID };
            const sKey = FormatGraphNodeKey(sNode.EntityID ?? sNode.EntityName, sNode.RecordID);
            const tKey = FormatGraphNodeKey(tNode.EntityID ?? tNode.EntityName, tNode.RecordID);
            edges.push({
                ID: `derived:AISkillMetadataEdgeProvider:DependsOn:${sKey}:${tKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: 'DependsOn',
                InverseTypeName: 'RequiredBy',
                Source: sNode,
                Target: tNode,
                IsDirected: true,
                Weight: SKILL_AGENT_WEIGHT,
                Description: `AI Agent ${agent.Row.Name} uses skill ${skill.Row.Name}`,
                Attributes: { LinkKind: 'AgentSkill' },
                Origin: 'Derived',
                Status: agent.Status === 'Proposed' || skill.Status === 'Proposed' ? 'Proposed' : 'Approved',
                Confidence: null,
            });
        }
    }

    private async loadSkills(
        ids: UUIDSet,
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedSkill | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
    ): Promise<void> {
        const quoted = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<SkillRow>(
            {
                EntityName: SKILLS_ENTITY,
                ExtraFilter: `[ID] IN (${quoted})`,
                Fields: ['ID', 'Name', 'Status', 'CanonApprovedAt', 'CanonApprovedByUserID'],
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

    private async loadActions(
        ids: UUIDSet,
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedAction | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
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

    private async loadAgents(
        ids: UUIDSet,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedAgent | null>,
        ctx: GraphProviderContext<AISkillMetadataEdgeProviderConfig>,
    ): Promise<void> {
        const quoted = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentRow>(
            {
                EntityName: AGENTS_ENTITY,
                ExtraFilter: `[ID] IN (${quoted})`,
                Fields: ['ID', 'Name', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.Status === 'Active') {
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
}

/** Tree-shaking anchor for {@link AISkillMetadataEdgeProvider}. */
export function LoadAISkillMetadataEdgeProvider(): void {
    void AISkillMetadataEdgeProvider;
}
