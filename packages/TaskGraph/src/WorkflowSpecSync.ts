/**
 * @fileoverview Persists a `WorkflowSpec` by **reconciling substrates that already exist**.
 *
 * **The central design constraint: no new storage.** There is no `Workflow` table and there will not
 * be one. A workflow's WHAT is a Flow agent (the graph); its WHEN is a Scheduled Job or an Entity
 * Action binding. Inventing a parallel `Workflow` row would create a second definition of "a
 * scheduled thing", and the scheduler would then have two masters that can disagree — which is
 * exactly the class of divergence this whole program has been removing.
 *
 * So this is a **reconciler**, not a writer. It follows the pattern
 * `MJRecordProcessEntityServer.Save()` already proved: resolve the job type, find the rows this
 * definition owns, then upsert or disable them so the substrate matches the spec. Rows are matched
 * by a marker in their own `Configuration`, which is what makes ownership survive a rename.
 *
 * **Agent persistence crosses a seam.** Writing the Flow agent behind the graph is `AgentSpecSync`'s
 * job — it already owns atomic multi-entity agent writes and the mutation audit. Importing it here
 * would pull the agent-manager package into the execution substrate, so the host injects it instead.
 * A caller with no agent writer still gets correct trigger reconciliation and an honest error rather
 * than a half-persisted workflow.
 *
 * @module @memberjunction/task-graph
 */
import { type IEntityDataProvider, RunInEntityTransaction, IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, ExcludeByUUIDs, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    MJActionEntity,
    MJActionFilterEntity,
    MJActionParamEntity,
    MJEntityActionEntity,
    MJEntityActionFilterEntity,
    MJEntityActionInvocationEntity,
    MJEntityActionParamEntity,
    MJEntityActionInvocationTypeEntity,
    MJScheduledJobEntity,
    MJScheduledJobTypeEntity,
} from '@memberjunction/core-entities';
import { BuildChangeFilterCode } from '@memberjunction/actions-base';
import {
    FormatWorkflowValidationErrors,
    NormalizeInvocationType,
    NormalizeTriggers,
    ValidateSafeTriggerFilter,
    ValidateWorkflowSpec,
    type SaveAsWorkflowLoss,
    type WorkflowEntityEventTrigger,
    type WorkflowScheduleTrigger,
    type WorkflowSpec,
} from '@memberjunction/ai-core-plus';

/**
 * Scheduled Job Type that runs a workflow's Flow agent.
 *
 * `'Agent'` is an existing seeded type backed by `AgentScheduledJobDriver` — a workflow's schedule
 * reuses it rather than introducing a parallel one. `ScheduledJobType.DriverClass` is UNIQUE, so a
 * second type for the same driver is not merely redundant, it is impossible; discovering that is
 * what confirmed the substrate was already there and only the authoring surface was missing.
 */
export const RUN_WORKFLOW_JOB_TYPE = 'Agent';

/** Marker written into an owned row's `Configuration`, so ownership survives a rename. */
export const WORKFLOW_OWNER_KEY = 'WorkflowAgentID';

/**
 * The Action an entity-change trigger dispatches to.
 *
 * `Execute Agent` already exists and was written for exactly this: "a concrete dispatch target for
 * `AIAgent.ExposeAsAction`". Entity-action *invocation* is likewise already wired — the save pipeline
 * fires validate / before-save / after-save / before-delete / after-delete through
 * `HandleEntityActions`. So an entity-change trigger needs no new machinery at all; it needs a
 * binding row, which is what this creates.
 */
export const EXECUTE_AGENT_ACTION = 'Execute Agent';

/**
 * A trigger's scope, resolved from names to the IDs the binding stores.
 *
 * Both null means "every record of the entity". Present values narrow the binding through the
 * engine's own scope resolver, which is what makes "watch THIS invoice" actually watch one invoice.
 */
type TriggerScope = { EntityID: string | null; RecordID: string | null };

/** What a workflow's record-change binding is set to: `Active` only while the workflow is. */
type BindingStatus = MJEntityActionEntity['Status'];

/**
 * Record-change triggers that land on ONE binding row: same entity, same scope.
 *
 * `Conflicts` names the triggers whose filter differs from the first one's. A filter belongs to the
 * binding, so only one can be honoured; the rest are reported rather than silently overwritten.
 */
export type EntityEventBindingGroup = {
    Triggers: WorkflowEntityEventTrigger[];
    Conflicts: string[];
};

/**
 * Groups record-change triggers by the binding they reconcile onto (entity + scope).
 *
 * Exported for testing: it is the pure half of reconciliation, and the part that decides whether two
 * triggers collide.
 */
export function GroupEntityEventTriggers(events: readonly WorkflowEntityEventTrigger[]): EntityEventBindingGroup[] {
    const groups = new Map<string, EntityEventBindingGroup>();
    for (const event of events) {
        const key = [
            event.entityName.trim().toLowerCase(),
            (event.scopeEntityName ?? '').trim().toLowerCase(),
            (event.scopeRecordID ?? '').trim().toLowerCase(),
        ].join('|');
        const group = groups.get(key);
        if (!group) {
            groups.set(key, { Triggers: [event], Conflicts: [] });
            continue;
        }
        const filter = (event.filter ?? '').trim();
        const existingFilter = (group.Triggers[0].filter ?? '').trim();
        if (filter !== existingFilter) {
            group.Conflicts.push(
                `EntityEvent on ${event.entityName} (${event.invocationType}): its filter differs from another trigger on ` +
                `the same entity and scope, and one binding can carry only one filter. The first trigger's filter ` +
                `is in force; split the workflow or make the filters identical.`,
            );
            continue;
        }
        group.Triggers.push(event);
    }
    return [...groups.values()];
}

/** Everything reconciliation needs beyond the spec itself. */
export type WorkflowSyncContext = {
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    /** Reject partial reconciliation, including unsupported notifications and conversion losses. */
    ThrowOnReconcileError?: boolean;
};

/**
 * Persists the Flow agent behind a workflow's graph.
 *
 * Injected rather than imported so this package does not depend on the agent-manager. The host
 * supplies an implementation backed by `AgentSpecSync`, which is the one place that writes an agent.
 */
export type WorkflowAgentWriter = {
    /** Legacy writers may return just the ID. New writers also report conversion losses. */
    PersistFlowAgent(spec: WorkflowSpec, context: WorkflowSyncContext): Promise<string | {
        AgentID?: string; Losses: SaveAsWorkflowLoss[]; ErrorMessage?: string;
    }>;
};

export type WorkflowSyncResult = {
    Success: boolean;
    /** The Flow agent the workflow's graph persisted as — the handle for everything downstream. */
    AgentID?: string;
    /** Scheduled Jobs created, updated or disabled by this reconciliation. */
    ScheduledJobIDs: string[];
    /** Triggers the spec asked for that this build cannot yet reconcile, stated rather than dropped. */
    Unreconciled: string[];
    Losses: SaveAsWorkflowLoss[];
    ErrorMessage?: string;
};

/** Only the scheduled-job helpers receive the optional privileged identity. */
type ScheduleSyncContext = WorkflowSyncContext & { ScheduleWriter: UserInfo };

export class WorkflowSpecSync {
    constructor(private readonly agentWriter: WorkflowAgentWriter | null = null) {}

    /**
     * Reconciles every substrate a workflow owns, so they match the spec.
     *
     * Order matters: the agent is persisted first because a Scheduled Job needs its ID to point at,
     * and a job pointing at an agent that does not exist would be a scheduled no-op — the failure
     * mode where everything looks configured and nothing ever runs.
     */
    public async Persist(
        spec: WorkflowSpec, context: WorkflowSyncContext,
        options: {
            ThrowOnReconcileError?: boolean;
            /** Only for owned Scheduled Jobs, including retiring a removed schedule. Never for event bindings. */
            TriggerWriter?: UserInfo;
        } = {},
    ): Promise<WorkflowSyncResult> {
        const strict = options.ThrowOnReconcileError ?? context.ThrowOnReconcileError ?? false;
        const losses: SaveAsWorkflowLoss[] = [];
        const unreconciled: string[] = [];
        try {
            const validation = ValidateWorkflowSpec(spec);
            if (!validation.Valid) throw new Error(`Workflow "${spec?.name}" is invalid:\n${FormatWorkflowValidationErrors(validation.Errors)}`);
            if (!context.ContextUser?.ID) throw new Error('Workflow save requires a context user.');
            if (options.TriggerWriter && (!strict || !options.TriggerWriter.ID)) {
                throw new Error('A schedule writer requires an authorized transactional publication.');
            }
            const writer = this.agentWriter;
            if (!writer) throw new Error('No workflow agent writer is registered on this host.');
            const provider: IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> = context.Provider;
            if (strict && (provider.SupportsEntityTransactions !== true || typeof provider.BeginEntityTransaction !== 'function')) {
                throw new Error('Strict workflow reconciliation requires entity transaction support.');
            }
            return await RunInEntityTransaction(provider, async () => {
                const saved = await writer.PersistFlowAgent(spec, context);
                const result = typeof saved === 'string' ? { AgentID: saved, Losses: [] } : saved;
                losses.push(...result.Losses);
                if (!result.AgentID || result.ErrorMessage) throw new Error(result.ErrorMessage ?? 'The agent writer returned no ID.');
                if (strict && losses.length) throw new Error(losses.map(loss => loss.Detail).join('\n'));
                const triggers = await this.reconcileTriggers(spec, result.AgentID, {
                    ...context, ThrowOnReconcileError: strict,
                }, options.TriggerWriter ?? context.ContextUser);
                unreconciled.push(...triggers.Unreconciled);
                if (strict && unreconciled.length) throw new Error(unreconciled.join('\n'));
                return { Success: true, AgentID: result.AgentID, ...triggers, Losses: losses };
            });
        } catch (error) {
            if (strict) throw error;
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[WorkflowSpecSync] Persist failed for "${spec?.name}": ${message}`);
            return { Success: false, ScheduledJobIDs: [], Unreconciled: unreconciled, Losses: losses, ErrorMessage: message };
        }
    }

    /**
     * Brings the workflow's owned trigger rows in line with its spec.
     *
     * A trigger the spec no longer names has its owned row **disabled rather than deleted**. Deleting
     * would destroy the run history attached to it, and a workflow whose schedule someone removed by
     * mistake should be recoverable — the row carries counts, last-run and next-run that are the only
     * record that it ever fired.
     */
    private async reconcileTriggers(
        spec: WorkflowSpec,
        agentID: string,
        context: WorkflowSyncContext,
        scheduleWriter: UserInfo,
    ): Promise<{ ScheduledJobIDs: string[]; Unreconciled: string[] }> {
        const triggers = NormalizeTriggers(spec);
        const schedules = triggers.filter((t): t is WorkflowScheduleTrigger => t.type === 'Schedule');

        const events = triggers.filter((t): t is WorkflowEntityEventTrigger => t.type === 'EntityEvent');
        const unreconciled = await this.reconcileEntityEvents(spec, events, agentID, context);

        unreconciled.push(...this.notificationIssues(spec, schedules.length));
        const typeID = await this.resolveJobTypeID(context);
        const scheduleContext = { ...context, ScheduleWriter: scheduleWriter };
        const owned = await this.findOwnedJobs(typeID, agentID, scheduleContext);
        const jobIDs: string[] = [];
        const keep = new Set<string>();

        for (const schedule of schedules) {
            const key = this.scheduleKey(schedule);
            keep.add(key);
            const existing = owned.find((j) => this.scheduleKeyOf(j) === key) ?? null;
            jobIDs.push(await this.upsertScheduledJob(spec, agentID, typeID, schedule, existing, scheduleContext));
        }

        for (const job of owned) {
            if (keep.has(this.scheduleKeyOf(job) ?? '')) continue;
            // A paused workflow also has disabled jobs. Record removal separately so opening a
            // paused workflow cannot silently restore a deleted schedule. Upsert clears this flag.
            const config = SafeJSONParse<{ Removed?: boolean }>(job.Configuration ?? '');
            if (job.Status === 'Disabled' && (!context.ThrowOnReconcileError || config?.Removed)) continue;
            if (context.ThrowOnReconcileError) job.Configuration = JSON.stringify({ ...config, Removed: true });
            job.OwnerUserID = context.ContextUser.ID;
            job.Status = 'Disabled';
            if (await job.Save()) {
                jobIDs.push(job.ID);
                LogStatus(`[WorkflowSpecSync] Disabled scheduled job ${job.ID} — its trigger is no longer in the workflow.`);
            } else {
                unreconciled.push(`Could not disable scheduled job ${job.ID}: ${job.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        }

        return { ScheduledJobIDs: jobIDs, Unreconciled: unreconciled };
    }

    /** Identity of a schedule within a workflow — cron plus zone, matching `TriggerKey`. */
    private scheduleKey(trigger: WorkflowScheduleTrigger): string {
        return `${trigger.cron}|${trigger.timezone ?? ''}`;
    }

    /** The same identity, read back off a persisted job. */
    private scheduleKeyOf(job: MJScheduledJobEntity): string | null {
        return job.CronExpression ? `${job.CronExpression}|${job.Timezone ?? ''}` : null;
    }

    /**
     * Binds an entity-change trigger by creating the Entity Action rows the save pipeline already
     * reads.
     *
     * Nothing here teaches the platform a new trick. `HandleEntityActions` has fired entity actions
     * from the save pipeline all along; what was missing was a row saying "when an Invoice is
     * updated, run Execute Agent with this agent". Three rows express that: the `EntityAction`
     * (which entity, which action), the `EntityActionInvocation` (which change fires it), and an
     * `EntityActionParam` carrying the agent to run.
     *
     * Idempotent by lookup rather than by delete-and-recreate: re-saving a workflow must not detach
     * and re-attach a live trigger, because a change landing in that window would be missed.
     *
     * **Scope reconciles onto the binding's own `ScopeEntityID`/`ScopeRecordID`.** Those columns and
     * the engine's scope resolver already exist for exactly this; leaving them unset while the spec
     * declared a scope produced a workflow firing on every record of the entity while its author
     * believed it was watching one. `filter` reconciles the same way — onto an `ActionFilter` bound
     * through `EntityActionFilter`, the row the invocation path already consults.
     */
    private async reconcileEntityEvent(
        group: EntityEventBindingGroup,
        agentID: string,
        bindingStatus: BindingStatus,
        context: WorkflowSyncContext,
    ): Promise<string> {
        const trigger = group.Triggers[0];
        const rv = RunView.FromMetadataProvider(context.Provider);

        const entity = context.Provider.EntityByName(trigger.entityName);
        if (!entity) throw new Error(`entity "${trigger.entityName}" not found in metadata`);

        const scope = this.resolveScope(trigger, context);

        const actionResult = await rv.RunView<MJActionEntity>(
            { EntityName: 'MJ: Actions', ExtraFilter: `Name='${EXECUTE_AGENT_ACTION}'`, ResultType: 'entity_object' },
            context.ContextUser,
        );
        if (!actionResult.Success) throw new Error(`Could not read Execute Agent action: ${actionResult.ErrorMessage}`);
        const action = actionResult.Results?.[0];
        if (!action) throw new Error(`the '${EXECUTE_AGENT_ACTION}' action is not present — has the metadata seed been pushed?`);

        const invocationTypeIDs = await this.resolveInvocationTypeIDs(group.Triggers, context);

        const entityAction = await this.upsertEntityAction(entity.ID, action.ID, agentID, scope, bindingStatus, context);
        for (const invocationTypeID of invocationTypeIDs) {
            await this.upsertInvocation(entityAction.ID, invocationTypeID, context);
        }
        // An invocation the spec no longer names (the author changed "Update" to "Create") is
        // disabled, or the binding would go on firing on the change the author removed.
        await this.disableInvocationsExcept(entityAction.ID, invocationTypeIDs, context);

        // Which agent to run — fixed for the life of the binding.
        await this.upsertActionParam(entityAction.ID, action.ID, 'AgentID', 'Static', agentID, context);

        // WHICH RECORD changed. Without this the trigger fires and the agent has no idea what it is
        // looking at — a workflow that runs on every invoice update knowing nothing about any
        // invoice. `Entity Object Data` rather than `Entity Object` is not a preference: a
        // BaseEntity serializes to `{}` because its fields are getters, not enumerable own
        // properties, so the live instance would arrive empty. `GetAll()` is what survives the wire.
        await this.upsertActionParam(entityAction.ID, action.ID, 'Data', 'Entity Object Data', null, context);

        await this.reconcileTriggerFilter(entityAction.ID, trigger.filter ?? null, context);
        return entityAction.ID;
    }

    /**
     * Reconciles every record-change trigger, then disables any binding this workflow owns that
     * the spec no longer asks for.
     *
     * **A binding follows the workflow's status.** It is saved `Active` only while the spec is
     * `Active`; a `Draft` or `Paused` workflow keeps its bindings, `Disabled`, exactly as its
     * Scheduled Jobs are kept. Before this, a binding was saved `Active` whatever the status, so a
     * Draft workflow fired on the next matching save, and removing a trigger left its binding
     * firing. Both were documented gaps; neither was visible from the workflow itself.
     *
     * Triggers that share an entity and a scope share one binding (ownership is matched on agent +
     * scope), so they are grouped first: one binding, one invocation row per change type. A filter
     * lives on the binding, so two triggers in one group with DIFFERENT filters cannot both be
     * honoured. That is reported in the result rather than letting the second silently overwrite
     * the first.
     */
    private async reconcileEntityEvents(
        spec: WorkflowSpec,
        events: WorkflowEntityEventTrigger[],
        agentID: string,
        context: WorkflowSyncContext,
    ): Promise<string[]> {
        const bindingStatus: BindingStatus = spec.status === 'Active' ? 'Active' : 'Disabled';
        const unreconciled: string[] = [];
        const keptBindingIDs: string[] = [];

        for (const group of GroupEntityEventTriggers(events)) {
            for (const conflict of group.Conflicts) unreconciled.push(conflict);
            try {
                keptBindingIDs.push(await this.reconcileEntityEvent(group, agentID, bindingStatus, context));
            } catch (e) {
                // Reported, never dropped: a user who asked for "run this when an invoice changes"
                // and got a workflow that never fires has no way to discover why from the UI.
                unreconciled.push(`EntityEvent on ${group.Triggers[0].entityName}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        try {
            await this.disableUnwantedBindings(agentID, keptBindingIDs, context);
        } catch (e) {
            unreconciled.push(`Could not disable record-change triggers removed from the workflow: ${e instanceof Error ? e.message : String(e)}`);
        }
        return unreconciled;
    }

    /** The invocation type rows the group's triggers fire on, resolved by name. */
    private async resolveInvocationTypeIDs(
        triggers: readonly WorkflowEntityEventTrigger[],
        context: WorkflowSyncContext,
    ): Promise<string[]> {
        const names = new Set<string>();
        for (const trigger of triggers) {
            // Resolved through the shared normalizer so the shorthand an author writes ("Update") and
            // the name the platform fires ("AfterUpdate") cannot drift apart.
            const invocationName = NormalizeInvocationType(trigger.invocationType);
            if (!invocationName) throw new Error(`invocation type "${trigger.invocationType}" is not one this platform fires`);
            names.add(invocationName);
        }
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJEntityActionInvocationTypeEntity>(
            {
                EntityName: 'MJ: Entity Action Invocation Types',
                ExtraFilter: `Name IN (${[...names].map((n) => `'${EscapeSQLString(n)}'`).join(',')})`,
                ResultType: 'entity_object',
            },
            context.ContextUser,
        );
        if (!result.Success) throw new Error(`could not read invocation types: ${result.ErrorMessage}`);
        const rows = result.Results ?? [];
        const missing = [...names].filter((n) => !rows.some((r) => r.Name.trim().toLowerCase() === n.toLowerCase()));
        if (missing.length > 0) throw new Error(`invocation type "${missing.join('", "')}" is not seeded`);
        return rows.map((r) => r.ID);
    }

    /** Disables every invocation on a binding other than the ones the spec names. */
    private async disableInvocationsExcept(
        entityActionID: string,
        keepInvocationTypeIDs: readonly string[],
        context: WorkflowSyncContext,
    ): Promise<void> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJEntityActionInvocationEntity>(
            {
                EntityName: 'MJ: Entity Action Invocations',
                ExtraFilter: `EntityActionID='${entityActionID}' AND Status<>'Disabled'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!result.Success) throw new Error(`could not read the binding's invocations: ${result.ErrorMessage}`);
        const keep = new UUIDSet(keepInvocationTypeIDs);
        for (const invocation of result.Results ?? []) {
            if (keep.Has(invocation.InvocationTypeID)) continue;
            invocation.Status = 'Disabled';
            if (!(await invocation.Save())) {
                throw new Error(`could not disable a removed invocation: ${invocation.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        }
    }

    /**
     * Disables every `Execute Agent` binding owned by this workflow's agent that is not in `keep`.
     *
     * Disabled, not deleted, for the same reason a Scheduled Job is: the row and its filter are the
     * record of what the trigger was, and re-adding it reactivates the same binding.
     */
    private async disableUnwantedBindings(
        agentID: string,
        keepBindingIDs: readonly string[],
        context: WorkflowSyncContext,
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const params = await rv.RunView<MJEntityActionParamEntity>(
            {
                EntityName: 'MJ: Entity Action Params',
                ExtraFilter: `ActionParam='AgentID' AND ValueType='Static' AND LOWER(Value)='${EscapeSQLString(agentID.toLowerCase())}'`,
                ResultType: 'simple',
                Fields: ['ID', 'EntityActionID', 'Value'],
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!params.Success) throw new Error(`could not read the workflow's bindings: ${params.ErrorMessage}`);
        const ownedIDs = ExcludeByUUIDs(
            (params.Results ?? []).filter((p) => p.Value != null && UUIDsEqual(p.Value, agentID)).map((p) => p.EntityActionID),
            keepBindingIDs,
            (id) => id,
        );
        if (ownedIDs.length === 0) return;

        const bindings = await rv.RunView<MJEntityActionEntity>(
            {
                EntityName: 'MJ: Entity Actions',
                ExtraFilter: `ID IN (${ownedIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})${context.ThrowOnReconcileError ? '' : " AND Status<>'Disabled'"} AND Action='${EXECUTE_AGENT_ACTION}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!bindings.Success) throw new Error(`could not read the workflow's bindings: ${bindings.ErrorMessage}`);
        for (const binding of bindings.Results ?? []) {
            // Pausing keeps active invocations on the disabled binding. Removal retires them too.
            if (context.ThrowOnReconcileError) await this.disableInvocationsExcept(binding.ID, [], context);
            if (binding.Status === 'Disabled') continue;
            binding.Status = 'Disabled';
            if (!(await binding.Save())) {
                throw new Error(`could not disable binding ${binding.ID}: ${binding.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            LogStatus(`[WorkflowSpecSync] Disabled record-change binding ${binding.ID} — its trigger is no longer in the workflow.`);
        }
    }

    /**
     * Brings the binding's filter row in line with the trigger's predicate.
     *
     * The trigger's `filter` is an expression; what the platform evaluates is an `ActionFilter.Code`
     * bound through `EntityActionFilter`. That indirection is what lets a workflow narrow *when* it
     * fires without the workflow layer inventing an evaluator of its own — `RunSingleFilter` already
     * compiles, caches and fail-closes this code, and the change context it hands the expression is
     * the same one every other entity action sees.
     *
     * **Removing a filter disables the binding rather than deleting the row.** The `ActionFilter`
     * survives with its code intact, so re-adding the predicate is recoverable and the audit trail of
     * what this trigger used to be narrowed by does not evaporate on a save. A `Disabled` binding is
     * genuinely inert — {@link EntityActionInvocationSingleRecord.ResolveFilters} skips it, which
     * matters because filters fail closed, so a disabled-but-honored filter would not be a no-op, it
     * would be a permanent block.
     */
    private async reconcileTriggerFilter(
        entityActionID: string,
        filter: string | null,
        context: WorkflowSyncContext,
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const bindingResult = await rv.RunView<MJEntityActionFilterEntity>(
            {
                EntityName: 'MJ: Entity Action Filters',
                ExtraFilter: `EntityActionID='${entityActionID}'`,
                OrderBy: 'Sequence ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!bindingResult.Success) throw new Error(`Could not read trigger filters: ${bindingResult.ErrorMessage}`);
        const binding = bindingResult.Results?.[0] ?? null;
        const expression = filter?.trim() ?? '';

        if (!expression) {
            if (binding && binding.Status !== 'Disabled') {
                binding.Status = 'Disabled';
                if (!(await binding.Save())) {
                    throw new Error(
                        `could not clear the trigger's filter: ${binding.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            return;
        }

        const ownedID = binding ? await this.ownedFilterID(binding, context) : null;
        const filterRow = await this.upsertActionFilter(ownedID, expression, context);

        const row = binding
            ?? await context.Provider.GetEntityObject<MJEntityActionFilterEntity>('MJ: Entity Action Filters', context.ContextUser);
        if (!binding) row.NewRecord();
        row.EntityActionID = entityActionID;
        row.ActionFilterID = filterRow.ID;
        row.Sequence = 1;
        row.Status = 'Active';
        if (!(await row.Save())) {
            throw new Error(`could not bind the trigger's filter: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /** A link belongs to the workflow, but its predicate can be shared. In that case
     * make a private copy and change only this workflow's link. Include disabled links. */
    private async ownedFilterID(binding: MJEntityActionFilterEntity, context: WorkflowSyncContext): Promise<string | null> {
        const links = await RunView.FromMetadataProvider(context.Provider).RunView<Pick<MJEntityActionFilterEntity, 'ID'>>({
            EntityName: 'MJ: Entity Action Filters',
            ExtraFilter: 'ActionFilterID=@filterID',
            Parameters: { filterID: binding.ActionFilterID },
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        }, context.ContextUser);
        if (!links.Success) throw new Error('Cannot verify ownership of the workflow trigger filter.');
        return links.Results.length === 1 && UUIDsEqual(links.Results[0].ID, binding.ID) ? binding.ActionFilterID : null;
    }

    /**
     * Writes the filter row holding the generated predicate.
     *
     * Preserve the author's expression for editing. Only the parser's generated expression
     * goes into the executable wrapper. Live import verifies that the two agree.
     */
    private async upsertActionFilter(
        existingID: string | null,
        expression: string,
        context: WorkflowSyncContext,
    ): Promise<MJActionFilterEntity> {
        // Recheck the exact value here in case the spec changed after the initial validation.
        const filter = ValidateSafeTriggerFilter(expression);
        if (filter.Valid === false) throw new Error(filter.Message);
        if (!filter.Expression) throw new Error('A trigger filter expression is required.');
        const row = await context.Provider.GetEntityObject<MJActionFilterEntity>('MJ: Action Filters', context.ContextUser);
        if (existingID) {
            if (!(await row.Load(existingID))) {
                // The binding pointed at a row that is gone. Falling back to a fresh row is right:
                // the alternative is refusing to save a workflow because of a dangling reference the
                // author never created and cannot see.
                row.NewRecord();
            }
        } else {
            row.NewRecord();
        }

        row.Code = BuildChangeFilterCode(filter.Expression);
        row.UserDescription = expression;
        row.CodeExplanation =
            'Generated from a workflow trigger filter. The expression is evaluated against the record change ' +
            'that fired the trigger; the run proceeds only when it is true.';
        if (!(await row.Save())) {
            throw new Error(`could not save the trigger's filter: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return row;
    }

    /**
     * Turn the spec's scope names into the IDs the binding stores.
     *
     * A scope that names an entity the instance does not have is an error rather than a silent
     * widening: "watch this one invoice" degrading to "watch every invoice" is the failure the
     * scope columns exist to prevent.
     */
    private resolveScope(trigger: WorkflowEntityEventTrigger, context: WorkflowSyncContext): TriggerScope {
        if (!trigger.scopeEntityName?.trim()) {
            return { EntityID: null, RecordID: null };
        }
        const scopeEntity = context.Provider.EntityByName(trigger.scopeEntityName);
        if (!scopeEntity) throw new Error(`scope entity "${trigger.scopeEntityName}" not found in metadata`);
        return { EntityID: scopeEntity.ID, RecordID: trigger.scopeRecordID?.trim() || null };
    }

    /**
     * Finds or creates the Entity Action binding this workflow needs.
     *
     * **Each workflow owns its own binding row.** `Execute Agent` is one shared action, so every
     * workflow watching a given entity would otherwise land on the same `(EntityID, ActionID)` pair
     * — and reusing that row means rewriting its `AgentID`, which silently repoints the first
     * workflow's trigger at the second workflow's agent. Workflow A keeps looking configured, keeps
     * showing its trigger, and never runs again.
     *
     * That shape was briefly impossible: `UQ_EntityAction_ActionID_EntityID`, added by the v5.37.x
     * junction sweep, permitted one binding per (entity, action). The sweep's own stated scope was
     * "pure junction tables ... with no other meaningful data columns", which `EntityAction` — with
     * Status, Sequence, LoggingMode, scope columns and three owned child collections — never met.
     * `V202608080100__v6.1.x__Drop_EntityAction_Uniqueness` removes it, which also unblocks the
     * ordinary case of one action bound to one entity at two different events with different params.
     *
     * Ownership is therefore matched on the agent and the scope, not on entity + action alone.
     */
    private async upsertEntityAction(
        entityID: string,
        actionID: string,
        agentID: string,
        scope: TriggerScope,
        status: BindingStatus,
        context: WorkflowSyncContext,
    ): Promise<MJEntityActionEntity> {
        const existing = await this.findOwnedEntityAction(entityID, actionID, agentID, scope, context);
        if (existing) {
            if (existing.Status !== status) {
                existing.Status = status;
                if (!(await existing.Save())) {
                    throw new Error(`could not set the entity-action binding to ${status}: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }
            return existing;
        }

        const row = await context.Provider.GetEntityObject<MJEntityActionEntity>('MJ: Entity Actions', context.ContextUser);
        row.NewRecord();
        row.EntityID = entityID;
        row.ActionID = actionID;
        row.ScopeEntityID = scope.EntityID;
        row.ScopeRecordID = scope.RecordID;
        row.Status = status;
        if (!(await row.Save())) {
            throw new Error(`could not create the entity-action binding: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return row;
    }

    /**
     * This workflow's own binding at this scope, if it already has one.
     *
     * Ownership lives in the `AgentID` param rather than on the binding row, so candidates are
     * narrowed in SQL by entity + action + scope and then matched on that param. Scope is part of
     * the identity because narrowing a trigger to a different record is a *different* subscription,
     * not an edit of the existing one — matching without it would silently re-point the old binding.
     */
    private async findOwnedEntityAction(
        entityID: string,
        actionID: string,
        agentID: string,
        scope: TriggerScope,
        context: WorkflowSyncContext,
    ): Promise<MJEntityActionEntity | null> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const scopeFilter =
            `AND ScopeEntityID ${scope.EntityID ? `= '${scope.EntityID}'` : 'IS NULL'} ` +
            `AND ScopeRecordID ${scope.RecordID ? `= '${EscapeSQLString(scope.RecordID)}'` : 'IS NULL'}`;

        const result = await rv.RunView<MJEntityActionEntity>(
            {
                EntityName: 'MJ: Entity Actions',
                ExtraFilter: `EntityID='${entityID}' AND ActionID='${actionID}' ${scopeFilter}`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!result.Success) throw new Error(`Could not read entity actions: ${result.ErrorMessage}`);
        const candidates = result.Results ?? [];
        if (candidates.length === 0) return null;

        const params = await rv.RunView<MJEntityActionParamEntity>(
            {
                EntityName: 'MJ: Entity Action Params',
                ExtraFilter:
                    `ActionParam='AgentID' AND ValueType='Static' AND EntityActionID IN (${candidates.map((c) => `'${c.ID}'`).join(',')})`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!params.Success) throw new Error(`Could not read entity action parameters: ${params.ErrorMessage}`);
        const mine = (params.Results ?? []).find((p) => p.Value != null && UUIDsEqual(p.Value, agentID));
        return mine ? candidates.find((c) => UUIDsEqual(c.ID, mine.EntityActionID)) ?? null : null;
    }

    private async reactivate(invocation: MJEntityActionInvocationEntity): Promise<boolean> {
        invocation.Status = 'Active';
        return invocation.Save();
    }

    /** Finds or creates the invocation row that says which change fires the action. */
    private async upsertInvocation(
        entityActionID: string,
        invocationTypeID: string,
        context: WorkflowSyncContext,
    ): Promise<void> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJEntityActionInvocationEntity>(
            {
                EntityName: 'MJ: Entity Action Invocations',
                ExtraFilter: `EntityActionID='${entityActionID}' AND InvocationTypeID='${invocationTypeID}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!result.Success) throw new Error(`Could not read invocations: ${result.ErrorMessage}`);
        const existing = result.Results?.[0];
        if (existing) {
            if (existing.Status !== 'Active' && !(await this.reactivate(existing))) {
                throw new Error(`could not reactivate the invocation binding: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return;
        }

        const row = await context.Provider.GetEntityObject<MJEntityActionInvocationEntity>('MJ: Entity Action Invocations', context.ContextUser);
        row.NewRecord();
        row.EntityActionID = entityActionID;
        row.InvocationTypeID = invocationTypeID;
        row.Status = 'Active';
        if (!(await row.Save())) {
            throw new Error(`could not create the invocation binding: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /**
     * Finds or creates one Entity Action Param binding.
     *
     * `value` is null for value types the platform derives at invocation time (`Entity Object Data`,
     * `Entity Object`, `Entity Field`) — for those the ValueType *is* the instruction.
     */
    private async upsertActionParam(
        entityActionID: string,
        actionID: string,
        paramName: string,
        valueType: MJEntityActionParamEntity['ValueType'],
        value: string | null,
        context: WorkflowSyncContext,
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const paramResult = await rv.RunView<MJActionParamEntity>(
            {
                EntityName: 'MJ: Action Params',
                ExtraFilter: `ActionID='${actionID}' AND Name='${paramName}'`,
                ResultType: 'entity_object',
            },
            context.ContextUser,
        );
        if (!paramResult.Success) throw new Error(`Could not read action parameters: ${paramResult.ErrorMessage}`);
        const actionParam = paramResult.Results?.[0];
        if (!actionParam) {
            // Surfaced rather than left as a trigger that fires and does nothing useful.
            throw new Error(`the '${EXECUTE_AGENT_ACTION}' action has no ${paramName} parameter to bind`);
        }

        const existingResult = await rv.RunView<MJEntityActionParamEntity>(
            {
                EntityName: 'MJ: Entity Action Params',
                ExtraFilter: `EntityActionID='${entityActionID}' AND ActionParamID='${actionParam.ID}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            context.ContextUser,
        );
        if (!existingResult.Success) throw new Error(`Could not read existing action parameters: ${existingResult.ErrorMessage}`);
        const row = existingResult.Results?.[0]
            ?? await context.Provider.GetEntityObject<MJEntityActionParamEntity>('MJ: Entity Action Params', context.ContextUser);
        if (!existingResult.Results?.[0]) row.NewRecord();

        row.EntityActionID = entityActionID;
        row.ActionParamID = actionParam.ID;
        row.ValueType = valueType;
        row.Value = value;
        if (!(await row.Save())) {
            throw new Error(`could not bind ${paramName} to the trigger: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    private async resolveJobTypeID(context: WorkflowSyncContext): Promise<string> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJScheduledJobTypeEntity>(
            {
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: `Name='${RUN_WORKFLOW_JOB_TYPE}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            context.ContextUser,
        );
        if (!result.Success || (result.Results?.length ?? 0) === 0) {
            throw new Error(
                `Scheduled Job Type '${RUN_WORKFLOW_JOB_TYPE}' not found — has the metadata seed been pushed?`,
            );
        }
        return result.Results![0].ID;
    }

    /**
     * Finds the Scheduled Jobs this workflow owns.
     *
     * Matched on a marker inside `Configuration` rather than on name, so renaming a workflow does not
     * orphan its schedule and leave a second one firing alongside the new row.
     */
    private async findOwnedJobs(
        typeID: string,
        agentID: string,
        context: ScheduleSyncContext,
    ): Promise<MJScheduledJobEntity[]> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const owned = (job: Pick<MJScheduledJobEntity, 'Configuration'>) => {
            const cfg = SafeJSONParse<Record<string, string>>(job.Configuration ?? '');
            const owner = cfg?.[WORKFLOW_OWNER_KEY];
            return typeof owner === 'string' && UUIDsEqual(owner, agentID);
        };
        let filter = `JobTypeID='${EscapeSQLString(typeID)}'`;
        // Discover ownership as the caller. Never load the entire job catalog as the system user.
        if (context.ScheduleWriter !== context.ContextUser) {
            const visible = await rv.RunView<Pick<MJScheduledJobEntity, 'ID' | 'Configuration'>>({
                EntityName: 'MJ: Scheduled Jobs', ExtraFilter: filter, ResultType: 'simple',
                Fields: ['ID', 'Configuration'], BypassCache: true,
            }, context.ContextUser);
            if (!visible.Success) throw new Error(`Could not read scheduled jobs: ${visible.ErrorMessage}`);
            const ids = visible.Results.filter(owned).map(job => `'${EscapeSQLString(job.ID)}'`);
            if (!ids.length) return [];
            filter += ` AND ID IN (${ids.join(',')})`;
        }
        const result = await rv.RunView<MJScheduledJobEntity>({
            EntityName: 'MJ: Scheduled Jobs', ExtraFilter: filter, ResultType: 'entity_object', BypassCache: true,
        }, context.ScheduleWriter);
        if (!result.Success) throw new Error(`Could not read scheduled jobs: ${result.ErrorMessage}`);
        return result.Results.filter(owned);
    }

    private notificationIssues(spec: WorkflowSpec, scheduleCount: number): string[] {
        const requested = spec.notifications;
        if (!requested) return [];
        const issues: string[] = [];
        if (!scheduleCount || NormalizeTriggers(spec).some(trigger => trigger.type !== 'Schedule')) {
            issues.push('Run notifications are only supported for scheduled triggers.');
        }
        if (requested.condition === 'OnChange') issues.push('Scheduled jobs cannot deliver OnChange notifications.');
        if (new UUIDSet(requested.recipients).Size > 1) {
            issues.push('Scheduled jobs support a single notification recipient. No notification was enabled.');
        }
        return issues;
    }

    /** Creates or updates one owned Scheduled Job so it matches the trigger. */
    private async upsertScheduledJob(
        spec: WorkflowSpec,
        agentID: string,
        typeID: string,
        trigger: WorkflowScheduleTrigger,
        existing: MJScheduledJobEntity | null,
        context: ScheduleSyncContext,
    ): Promise<string> {
        const job = existing ?? await context.Provider.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', context.ScheduleWriter);
        if (!existing) job.NewRecord();
        job.OwnerUserID = context.ContextUser.ID;

        job.JobTypeID = typeID;
        job.Name = `Workflow: ${spec.name}`;
        job.Description = spec.description ?? null;
        job.CronExpression = trigger.cron;
        job.Timezone = trigger.timezone ?? null;
        job.Configuration = JSON.stringify({
            [WORKFLOW_OWNER_KEY]: agentID, AgentID: agentID, Notifications: spec.notifications,
        });
        // The spec's own status governs. A Draft or Paused workflow persists its schedule but does
        // not fire — which is what lets someone build the whole thing, look at it, and then turn it on.
        job.Status = spec.status === 'Active' ? 'Active' : 'Disabled';

        // ScheduledJobEngine targets one NotifyUserID (null selects the owner). Never silently
        // substitute a different recipient or approximate change detection by notifying on failure.
        const notifications = spec.notifications;
        const recipients = new UUIDSet(notifications?.recipients ?? []);
        const deliver = !!notifications && notifications.condition !== 'OnChange' && recipients.Size <= 1;
        job.NotifyUserID = deliver ? notifications.recipients[0] ?? null : null;
        // Workflow notifications are in-app. Do not inherit a stale email opt-in from a previous job.
        job.NotifyViaEmail = false;
        job.NotifyViaInApp = deliver;
        job.NotifyOnFailure = deliver;
        job.NotifyOnSuccess = deliver && notifications.condition === 'Always';

        if (!(await job.Save())) {
            throw new Error(
                `Could not save the schedule for workflow "${spec.name}": ${job.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return job.ID;
    }
}
