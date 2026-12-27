import { AgentSpecSync, FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import { BuildChangeFilterCode, CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import {
    AgentSpecToWorkflowDraft,
    ComputeWorkflowLiveFingerprint,
    type AgentSpec,
    type WorkflowNotifications,
    type WorkflowTrigger,
    type FlowCompilerOptions,
    type FlowStepSettings,
} from '@memberjunction/ai-core-plus';
import { AuthorizationEvaluator, RunView, type IMetadataProvider, type UserInfo, type RunViewParams } from '@memberjunction/core';
import type {
    MJAIAgentEntity,
    MJAIAgentPermissionEntity,
    MJActionEntity,
    MJAIPromptEntity,
    MJActionFilterEntity,
    MJEntityActionEntity,
    MJEntityActionFilterEntity,
    MJEntityActionInvocationEntity,
    MJEntityActionParamEntity,
    MJScheduledJobEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual, UUIDSet, NormalizeUUID, SafeJSONParse } from '@memberjunction/global';
import { CanonicalWorkflowJSON, type WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { EXECUTE_AGENT_ACTION, RUN_WORKFLOW_JOB_TYPE, WORKFLOW_OWNER_KEY } from '../WorkflowSpecSync';

export interface WorkflowState {
    Spec: AgentSpec;
    Draft: WorkflowDraftDocument;
    Fingerprint: string;
}
type TriggerState = { triggers: WorkflowTrigger[]; ids: string[]; notifications?: WorkflowNotifications };
type ActionConfig = FlowStepSettings & {
    steps?: { name: string }[];
    actionName?: string;
    enqueue?: { actionName?: string };
};

function idList(ids: string[]): string {
    if (!ids.length || !ids.every((id) => IsValidUUID(id))) throw new Error('Invalid workflow binding identity.');
    return ids.map((id) => "'" + EscapeSQLString(id) + "'").join(',');
}

/** Caller-scoped, uncached reads. A failed query is never treated as an empty live definition. */
export class WorkflowReader {
    public constructor(
        public readonly Provider: IMetadataProvider,
        public readonly User: UserInfo
    ) {
        if (!User?.ID || User.MagicLinkScope || User.IsMagicLinkAnonymous)
            throw new Error('An authenticated workflow user is required.');
    }

    public async Rows<T>(request: RunViewParams): Promise<T[]> {
        const result = await RunView.FromMetadataProvider(this.Provider).RunView<T>({ ...request, BypassCache: true }, this.User);
        if (!result.Success) throw new Error('Unable to load ' + request.EntityName + ': ' + result.ErrorMessage);
        return result.Results;
    }

    public IsAdmin(): boolean {
        const roles = ['administrator', 'system administrator', 'admin', 'administration', 'agent administrator'];
        if (this.User.Type?.toLowerCase() === 'owner' || this.User.UserRoles?.some((role) => roles.includes(role.Role?.toLowerCase())))
            return true;
        const all = this.Provider.Authorizations ?? [];
        const auth = all.find((a) => a.Name === 'AI: Agent Administration');
        return !!auth && new AuthorizationEvaluator().UserCanExecuteWithAncestors(auth, this.User, all);
    }

    public async Catalog(): Promise<WorkflowCatalog> {
        const results = await RunView.FromMetadataProvider(this.Provider).RunViews<
            MJAIAgentEntity | MJAIAgentPermissionEntity | MJActionEntity | MJAIPromptEntity
        >(
            [
                {
                    EntityName: 'MJ: AI Agents',
                    ResultType: 'simple',
                    Fields: ['ID', 'Name', 'TypeID', 'OwnerUserID', 'BaseAgentID', 'Status', 'InstantiationMode'],
                    BypassCache: true,
                },
                { EntityName: 'MJ: AI Agent Permissions', ResultType: 'entity_object', BypassCache: true },
                { EntityName: 'MJ: Actions', ResultType: 'simple', Fields: ['ID', 'Name', 'Config'], BypassCache: true },
                { EntityName: 'MJ: AI Prompts', ResultType: 'simple', Fields: ['ID', 'Name'], BypassCache: true },
            ],
            this.User
        );
        for (const r of results) if (!r.Success) throw new Error('Cannot resolve workflow capabilities: ' + r.ErrorMessage);
        return new WorkflowCatalog(
            this,
            results[0].Results as MJAIAgentEntity[],
            results[1].Results as MJAIAgentPermissionEntity[],
            results[2].Results as MJActionEntity[],
            results[3].Results as MJAIPromptEntity[]
        );
    }

    public async Live(agentID: string): Promise<WorkflowState> {
        if (!IsValidUUID(agentID)) throw new Error('Invalid workflow agent ID.');
        const { Spec } = await AgentSpecSync.LoadFromDatabase(agentID, this.User, false, this.Provider);
        if (!UUIDsEqual(Spec.TypeID, FLOW_AGENT_TYPE_ID)) throw new Error('Only Flow agents can be edited.');
        const { triggers, ids, notifications } = await this.triggers(Spec);
        const Fingerprint = await ComputeWorkflowLiveFingerprint(Spec, triggers, notifications);
        const Draft = AgentSpecToWorkflowDraft(Spec, triggers, {
            TriggerIDs: ids,
            Notifications: notifications,
            Base: { LiveFingerprint: Fingerprint },
        });
        return { Spec, Fingerprint, Draft };
    }

    private async triggers(spec: AgentSpec): Promise<TriggerState> {
        const result: TriggerState = { triggers: [], ids: [] };
        const [jobs, params] = await RunView.FromMetadataProvider(this.Provider).RunViews<
            MJScheduledJobEntity | MJEntityActionParamEntity
        >(
            [
                {
                    EntityName: 'MJ: Scheduled Jobs',
                    ExtraFilter: 'JobType=@type',
                    Parameters: { type: RUN_WORKFLOW_JOB_TYPE },
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                {
                    EntityName: 'MJ: Entity Action Params',
                    ExtraFilter: "ActionParam='AgentID' AND LOWER(Value)=@agent",
                    Parameters: { agent: spec.ID.toLowerCase() },
                    Fields: ['EntityActionID'],
                    ResultType: 'simple',
                    BypassCache: true,
                },
            ],
            this.User
        );
        if (!jobs.Success || !params.Success) throw new Error('Unable to read workflow triggers.');
        for (const job of jobs.Results as MJScheduledJobEntity[]) {
            const config = SafeJSONParse<{ WorkflowAgentID: string; Notifications?: WorkflowNotifications; Removed?: boolean }>(
                job.Configuration ?? ''
            );
            if (!config || !UUIDsEqual(config[WORKFLOW_OWNER_KEY], spec.ID) || config.Removed) continue;
            if (job.Status === 'Disabled' && spec.Status === 'Active') continue;
            const note = job.NotifyViaInApp
                ? {
                      condition: job.NotifyOnSuccess ? ('Always' as const) : ('OnFailure' as const),
                      recipients: job.NotifyUserID ? [job.NotifyUserID] : [],
                  }
                : undefined;
            if (
                job.NotifyViaEmail ||
                (result.ids.length && CanonicalWorkflowJSON([note]) !== CanonicalWorkflowJSON([result.notifications]))
            ) {
                throw new Error('Schedule-specific notifications cannot be represented by a single workflow setting.');
            }
            result.notifications = note;
            result.triggers.push({ type: 'Schedule', cron: job.CronExpression, timezone: job.Timezone ?? undefined });
            result.ids.push(job.ID);
        }
        const owned = (params.Results as MJEntityActionParamEntity[]).map((p) => p.EntityActionID);
        if (owned.length) await this.events(owned, result, spec.Status === 'Active');
        if (!result.ids.length) {
            result.ids.push('on-demand');
            result.triggers.push({ type: 'OnDemand' });
        }
        return result;
    }

    private async events(owned: string[], result: TriggerState, active: boolean): Promise<void> {
        const ids = idList(owned);
        const children = 'EntityActionID IN (' + ids + ") AND Status='Active'";
        const [bindings, invocations, filters] = await RunView.FromMetadataProvider(this.Provider).RunViews<
            MJEntityActionEntity | MJEntityActionInvocationEntity | MJEntityActionFilterEntity
        >(
            [
                {
                    EntityName: 'MJ: Entity Actions',
                    ExtraFilter: 'ID IN (' + ids + ') AND Action=@action' + (active ? " AND Status='Active'" : ''),
                    Parameters: { action: EXECUTE_AGENT_ACTION },
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                { EntityName: 'MJ: Entity Action Invocations', ExtraFilter: children, ResultType: 'entity_object', BypassCache: true },
                { EntityName: 'MJ: Entity Action Filters', ExtraFilter: children, ResultType: 'entity_object', BypassCache: true },
            ],
            this.User
        );
        if (!bindings.Success || !invocations.Success || !filters.Success) throw new Error('Unable to load event trigger bindings.');
        const expressions = await this.filters(filters.Results as MJEntityActionFilterEntity[]);
        const byBinding = Object.fromEntries((bindings.Results as MJEntityActionEntity[]).map((b) => [NormalizeUUID(b.ID), b]));
        for (const invocation of invocations.Results as MJEntityActionInvocationEntity[]) {
            const b = byBinding[NormalizeUUID(invocation.EntityActionID)];
            if (!b) continue;
            if (!b.Entity || !invocation.InvocationType) throw new Error('Incomplete workflow event binding.');
            result.ids.push(invocation.ID);
            result.triggers.push({
                type: 'EntityEvent',
                entityName: b.Entity,
                invocationType: invocation.InvocationType,
                filter: expressions[NormalizeUUID(b.ID)],
                scopeEntityName: b.ScopeEntity ?? undefined,
                scopeRecordID: b.ScopeRecordID ?? undefined,
            });
        }
    }

    private async filters(links: MJEntityActionFilterEntity[]): Promise<Record<string, string>> {
        if (!links.length) return {};
        const rows = await this.Rows<MJActionFilterEntity>({
            EntityName: 'MJ: Action Filters',
            ResultType: 'entity_object',
            ExtraFilter: 'ID IN (' + idList(links.map((link) => link.ActionFilterID)) + ')',
        });
        const byID = Object.fromEntries(rows.map((row) => [NormalizeUUID(row.ID), row]));
        const expressions: Record<string, string> = {};
        for (const link of links) {
            const row = byID[NormalizeUUID(link.ActionFilterID)];
            const key = NormalizeUUID(link.EntityActionID);
            if (expressions[key] || !row?.UserDescription || BuildChangeFilterCode(row.UserDescription) !== row.Code) {
                throw new Error('Cannot safely import a custom or composite event filter.');
            }
            expressions[key] = row.UserDescription;
        }
        return expressions;
    }
}

export class WorkflowCatalog {
    public constructor(
        private readonly reader: WorkflowReader,
        private readonly agents: MJAIAgentEntity[],
        private readonly permissions: MJAIAgentPermissionEntity[],
        public readonly Actions: MJActionEntity[],
        private readonly prompts: MJAIPromptEntity[]
    ) {}

    public Agent(id: string, mode: 'Edit' | 'Instantiate' | 'Preview'): MJAIAgentEntity {
        const agent = this.agents.find((row) => UUIDsEqual(row.ID, id));
        if (!agent || !UUIDsEqual(agent.TypeID, FLOW_AGENT_TYPE_ID)) throw new Error('A readable Flow agent is required.');
        const access = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(agent, this.agents, this.permissions, this.reader.User);
        const admin = this.reader.IsAdmin();
        const allowed =
            mode === 'Edit'
                ? access.canView && access.canEdit
                : mode === 'Preview'
                  ? access.canRun && access.canView
                  : access.canRun && access.canInstantiate;
        if (!allowed && !admin) throw new Error('Insufficient workflow permissions for ' + mode + '.');
        if (mode === 'Instantiate' && (agent.Status !== 'Active' || (!admin && agent.InstantiationMode === 'None'))) {
            throw new Error('Flow template is not available for instantiation.');
        }
        return agent;
    }

    public Base(id?: string | null): string | undefined {
        if (!id && this.reader.IsAdmin()) return undefined;
        return this.Agent(id || FLOW_WORKFLOW_BASE_TEMPLATE_ID, 'Instantiate').ID;
    }

    public Names(spec: AgentSpec): Pick<FlowCompilerOptions, 'ResolveAgentName' | 'ResolveActionName' | 'ResolvePromptName'> {
        const names = (rows: { ID: string; Name: string }[]) =>
            Object.fromEntries(rows.map((row) => [NormalizeUUID(row.ID), row.Name]));
        const actions = names(this.Actions);
        const agents = names(this.agents);
        const prompts = names(this.prompts);
        for (const step of spec.Steps ?? []) if (step.PromptText && !step.PromptID) prompts[NormalizeUUID(step.ID)] = step.Name;
        return {
            ResolveAgentName: (id) => agents[NormalizeUUID(id)] ?? null,
            ResolveActionName: (id) => actions[NormalizeUUID(id)] ?? null,
            ResolvePromptName: (id) => prompts[NormalizeUUID(id)] ?? null,
        };
    }

    public async AuthorizeActions(spec: AgentSpec): Promise<void> {
        const ids = CollectWorkflowActionIDs(spec, this.Actions);
        const refusal = await CheckActionRunAuthorization(ids, this.reader.User, this.reader.Provider, this.reader.User);
        if (refusal) throw new Error('Not authorized to run workflow action ' + refusal.ActionID + ': ' + refusal.Reason);
    }
}

/** Include multi-action loops, disabled steps, cleanup, compensation and enqueue targets. */
export function CollectWorkflowActionIDs(spec: AgentSpec, actions: readonly Pick<MJActionEntity, 'Name' | 'ID'>[]): string[] {
    const ids = new UUIDSet(spec.Actions?.map((a) => a.ActionID));
    const named = new Set<string>();
    for (const step of spec.Steps ?? []) {
        if (step.ActionID) ids.Add(step.ActionID);
        const config: ActionConfig =
            typeof step.Configuration === 'string' ? JSON.parse(step.Configuration) : (step.Configuration ?? {});
        if (config.compensation?.compensationActionId) ids.Add(config.compensation.compensationActionId);
        for (const name of [config.actionName, config.enqueue?.actionName, config.compensation?.compensationActionName])
            if (name) named.add(name.trim().toLowerCase());
        for (const action of config.steps ?? []) named.add(action.name.trim().toLowerCase());
    }
    for (const name of named) {
        const matches = actions.filter((a) => a.Name.trim().toLowerCase() === name);
        if (matches.length !== 1) throw new Error('Cannot authorize missing or ambiguous action: ' + name);
        ids.Add(matches[0].ID);
    }
    return [...ids];
}
