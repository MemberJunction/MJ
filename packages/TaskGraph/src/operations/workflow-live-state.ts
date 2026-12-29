import { AgentSpecSync, FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import { BuildChangeFilterCode, CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import {
    AgentSpecToWorkflowDraft,
    ComputeWorkflowLiveFingerprint,
    ValidateSafeTriggerFilter,
    type AgentSpec,
    type WorkflowNotifications,
    type WorkflowTrigger,
    type FlowCompilerOptions,
    type FlowStepSettings,
} from '@memberjunction/ai-core-plus';
import {
    AuthorizationEvaluator, BuildValidatedHostRecordWhereClause, RemoteOperationError, RunView,
    type IMetadataProvider, type UserInfo, type RunViewParams,
} from '@memberjunction/core';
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
import { CanonicalWorkflowJSON, type WorkflowDraftDocument, type WorkflowValidationIssue } from '@memberjunction/workflow-studio-core';
import { EXECUTE_AGENT_ACTION, RUN_WORKFLOW_JOB_TYPE, WORKFLOW_OWNER_KEY } from '../WorkflowSpecSync';

export interface WorkflowState {
    Spec: AgentSpec;
    Draft: WorkflowDraftDocument;
    Fingerprint: string;
}

/** Live imports remain editable. Only a candidate that still contains an event is blocked. */
export function WorkflowEventTriggerDiagnostics(
    severity: WorkflowValidationIssue['Severity'], ...drafts: (WorkflowDraftDocument | undefined)[]
): WorkflowValidationIssue[] {
    if (!drafts.some(draft => draft && Object.values(draft.TriggersByID).some(trigger => trigger.Type === 'EntityEvent'))) return [];
    return [{
        Code: 'EntityEventPreviewOnly',
        Severity: severity,
        Message: 'Workflow Studio cannot publish record-change (EntityEvent) triggers yet because events cannot run as the workflow owner. ' +
            'Replace them with a Schedule or remove them to publish On-Demand.',
    }];
}

type TriggerState = { triggers: WorkflowTrigger[]; ids: string[]; notifications?: WorkflowNotifications };
type ActionConfig = FlowStepSettings & {
    /** Old live rows may still carry this before import normalizes them. */
    compensationActionId?: string;
    steps?: { name: string }[];
    actionName?: string;
    enqueue?: { actionName?: string; subAgentName?: string };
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
        if (
            this.User.IsOwner ||
            this.User.UserRoles?.some((role) => {
                const roleName = role.Role?.trim().toLowerCase();
                return !!roleName && roles.includes(roleName);
            })
        )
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
                    ExtraFilter: "ActionParam='AgentID' AND ValueType='Static' AND LOWER(Value)=@agent",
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
            if (expressions[key] || !row?.UserDescription || !this.matchesFilterCode(row.UserDescription, row.Code)) {
                throw new Error('Cannot safely import a custom or composite event filter.');
            }
            expressions[key] = row.UserDescription;
        }
        return expressions;
    }

    private matchesFilterCode(description: string, code: string): boolean {
        const parsed = ValidateSafeTriggerFilter(description);
        if (parsed.Valid && BuildChangeFilterCode(parsed.Expression) === code) return true;
        // Legacy rows wrapped the original text. Compare as inert strings so authors can
        // open and remove these triggers even if the predicate would now be rejected.
        return BuildChangeFilterCode(description) === code;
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

    public AgentAccess(id: string): {
        Agent: MJAIAgentEntity;
        CanView: boolean;
        CanEdit: boolean;
        CanPreview: boolean;
        CanInstantiate: boolean;
    } {
        const agent = this.agents.find((row) => UUIDsEqual(row.ID, id));
        if (!agent || !UUIDsEqual(agent.TypeID, FLOW_AGENT_TYPE_ID))
            throw new RemoteOperationError('FORBIDDEN', 'Forbidden. A readable Flow agent is required.');
        if (this.reader.IsAdmin()) {
            return { Agent: agent, CanView: true, CanEdit: true, CanPreview: true, CanInstantiate: true };
        }
        const access = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(agent, this.agents, this.permissions, this.reader.User);
        return {
            Agent: agent,
            CanView: access.canView,
            CanEdit: access.canView && access.canEdit,
            CanPreview: access.canView && access.canRun,
            CanInstantiate: access.canRun && access.canInstantiate,
        };
    }

    public CanInstantiateTemplate(baseAgentID?: string | null): boolean {
        try {
            this.Base(baseAgentID);
            return true;
        } catch {
            return false;
        }
    }

    public Agent(id: string, mode: 'View' | 'Edit' | 'Instantiate' | 'Preview'): MJAIAgentEntity {
        const access = this.AgentAccess(id);
        const admin = this.reader.IsAdmin();
        const allowed =
            mode === 'View'
                ? access.CanView
                : mode === 'Edit'
                  ? access.CanEdit
                  : mode === 'Preview'
                    ? access.CanPreview
                    : access.CanInstantiate;
        if (!allowed) throw new RemoteOperationError('FORBIDDEN', 'Insufficient workflow permissions for ' + mode + '.');
        if (mode === 'Instantiate' && (access.Agent.Status !== 'Active' || (!admin && access.Agent.InstantiationMode === 'None'))) {
            throw new Error('Flow template is not available for instantiation.');
        }
        return access.Agent;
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

    /** Match task submission's active + effective run permission, using the uncached
     * provider-bound catalog including ancestors. Names must resolve unambiguously. */
    public AuthorizeSubAgents(spec: AgentSpec): void {
        const ids = new UUIDSet();
        const names = new Set<string>();
        for (const step of spec.Steps ?? []) {
            if (step.SubAgentID) ids.Add(step.SubAgentID);
            else if (step.StepType === 'Sub-Agent' || step.LoopBodyType === 'Sub-Agent') {
                throw new Error('Select a sub-agent for ' + step.Name + ' before publishing.');
            }
            const config: ActionConfig =
                typeof step.Configuration === 'string' ? JSON.parse(step.Configuration) : (step.Configuration ?? {});
            if (config.enqueue?.subAgentName) names.add(config.enqueue.subAgentName.trim().toLowerCase());
        }
        const active = this.agents.filter((row) => row.Status === 'Active');
        for (const name of names) {
            const matches = active.filter((row) => row.Name.trim().toLowerCase() === name);
            if (matches.length !== 1) throw new Error('Missing or ambiguous active sub-agent: ' + name);
            ids.Add(matches[0].ID);
        }
        const authorized = new UUIDSet();
        for (const row of active) {
            if (!ids.Has(row.ID)) continue;
            const access = AIAgentPermissionHelper.ComputeEffectivePermissionsSync(row, this.agents, this.permissions, this.reader.User);
            if (access.canRun) authorized.Add(row.ID);
        }
        for (const id of ids) {
            if (!authorized.Has(id)) throw new RemoteOperationError('FORBIDDEN', 'Not authorized to run sub-agent ' + id + ' or the agent is inactive.');
        }
    }

    private bindingChecks(spec: AgentSpec) {
        return [
            { Code: 'BaseAgent', Check: () => { if (spec.BaseAgentID) this.Base(spec.BaseAgentID); } },
            { Code: 'SubAgent', Check: () => this.AuthorizeSubAgents(spec) },
            { Code: 'Action', Check: () => this.AuthorizeActions(spec) },
        ];
    }

    /** Opening a live workflow for repair gives no authority to publish its bindings. */
    public async LiveBindingDiagnostics(live: WorkflowState, draft?: WorkflowDraftDocument): Promise<{ Diagnostics?: WorkflowValidationIssue[] }> {
        const Diagnostics = WorkflowEventTriggerDiagnostics('warning', live.Draft, draft);
        for (const { Code, Check } of this.bindingChecks(live.Spec)) {
            try {
                await Check();
            } catch (error) {
                const Message = error instanceof Error ? error.message : 'Unable to resolve the live workflow binding.';
                Diagnostics.push({ Code, Message, Severity: 'warning' });
            }
        }
        return Diagnostics.length ? { Diagnostics } : {};
    }

    /** Publication always checks the materialized candidate and fails on the first refusal. */
    public async AuthorizeBindings(spec: AgentSpec): Promise<void> {
        for (const { Check } of this.bindingChecks(spec)) await Check();
    }

    /** Check both the watched entity and each scope under the caller, even for paused workflows.
     * Use the entity's actual key columns and recheck row visibility inside the publish lock. */
    public async AuthorizeTriggers(triggers: readonly WorkflowTrigger[]): Promise<void> {
        const { Provider, User } = this.reader;
        const scopes: RunViewParams[] = [];
        for (const trigger of triggers) {
            if (trigger.type !== 'EntityEvent') continue;
            const watched = Provider.EntityByName(trigger.entityName);
            if (!watched?.GetUserPermisions(User).CanRead)
                throw new RemoteOperationError('FORBIDDEN', 'Not authorized to read watched entity ' + trigger.entityName + '.');
            if (!trigger.scopeEntityName && !trigger.scopeRecordID) continue;
            const scope = trigger.scopeEntityName?.trim() && Provider.EntityByName(trigger.scopeEntityName);
            const record = trigger.scopeRecordID?.trim();
            if (!scope || !record || !scope.GetUserPermisions(User).CanRead)
                throw new RemoteOperationError('FORBIDDEN', 'A readable event scope record is required.');
            const filter = BuildValidatedHostRecordWhereClause(scope, record);
            if (!filter) throw new Error('Invalid event scope record key.');
            scopes.push({
                EntityName: scope.Name, ExtraFilter: filter, Fields: scope.PrimaryKeys.map(key => key.Name),
                ResultType: 'simple', BypassCache: true,
            });
        }
        if (!scopes.length) return;
        const results = await RunView.FromMetadataProvider(Provider).RunViews<Record<string, string | number>>(scopes, User);
        if (results.length !== scopes.length || results.some(result => !result.Success || result.Results?.length !== 1))
            throw new RemoteOperationError('FORBIDDEN', 'Not authorized to read the event scope record or it does not exist.');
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
        if (config.compensationActionId) ids.Add(config.compensationActionId);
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
