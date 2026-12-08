import { MJGlobal, MJLruCache, RegisterClass, SafeJSONParse, UUIDsEqual } from "@memberjunction/global";
import { MJActionFilterEntity, MJActionParamEntity, MJEntityActionParamEntity } from "@memberjunction/core-entities";
import { BaseEntity, DatabaseProviderBase, LogError, LogStatus, Metadata, RunView, UserInfo, WellKnownUserSource } from "@memberjunction/core";
import {
    ActionInvocationProvenance,
    ActionParam,
    ActionResult,
    ActionResultSimple,
    DurableEntityActionRegistry,
    EntityActionInvocationParams,
    EntityActionResult,
    IsEntityActionInScope,
    MJActionEntityExtended,
    RedactParamsToRecord,
    ResolveEntityActionScopeResolver,
    RunActionParams,
} from "@memberjunction/actions-base";
import { ActionEngineServer } from "../generic/ActionEngine";

/**
 * Lifecycle events a durable binding may defer.
 *
 * Duplicated from the workflow layer's list rather than imported, because importing it would give
 * the action engine a dependency on `@memberjunction/ai-core-plus` — which itself depends on
 * `actions-base`, so the edge would run the wrong way through the graph for three string literals.
 */
const AFTER_INVOCATION_TYPES: readonly string[] = ['AfterCreate', 'AfterUpdate', 'AfterDelete'];

/**
 * The invocation types a record lifecycle event dispatches. A binding's `RunAsUserID` applies only
 * to these, and only when the provider's lifecycle dispatch fired them
 * (`EntityActionInvocationParams.DispatchedByRecordEvent`).
 */
const RECORD_EVENT_INVOCATION_TYPES: readonly string[] = [
    'Validate', 'BeforeCreate', 'BeforeUpdate', 'BeforeDelete', ...AFTER_INVOCATION_TYPES,
];

/**
 * Base class for invocation of any entity action invocation type
 */
export abstract class EntityActionInvocationBase {
    /**
     * Runs the action for this invocation type.
     *
     * **Returns null when the action did not run at all** — the binding is scoped
     * (`ScopeEntityID`/`ScopeRecordID`) and this record falls outside it, or a filter refused it.
     * That is an ordinary outcome, not a failure: there is simply no result to report. The type
     * says so because callers were dereferencing it — `HandleEntityActions` guards correctly, the
     * GraphQL resolver did not, and an out-of-scope binding surfaced to clients as a server error.
     */
    public abstract InvokeAction(params: EntityActionInvocationParams): Promise<EntityActionResult | null>

    /**
     * Case insensitive helper method to find a param by valueType
     * @param allParams 
     * @param valueType 
     */
    public FindActionParam(allParams: MJActionParamEntity[], valueType: "Scalar" | "Simple Object" | "BaseEntity Sub-Class" | "Other"): MJActionParamEntity {
        return allParams.find(p => p.ValueType.trim().toLowerCase() === valueType.trim().toLowerCase());
    }

    public MapActionResultToEntityActionResult(result: ActionResult): EntityActionResult {
        return {
            Success: result.Success,
            Message: result.Message,
            AIDirectives: result.AIDirectives,
            RunParams: result.RunParams,
            LogEntry: result.LogEntry
        }
    }

    /**
     * Builds the {@link ActionInvocationProvenance} for a dispatch: which binding fired, from which
     * lifecycle event, against which record. Stamped onto `ActionExecutionLog` so a workflow failure is
     * diagnosable without correlating by timestamp, and used by the redaction rules — the binding's
     * `EntityActionParam` rows are what carry `ValueType` and the per-binding `LogValue` override.
     *
     * @param entityObject the record the run operates on; omitted for a dispatch not yet resolved to one.
     */
    public BuildProvenance(params: EntityActionInvocationParams, entityObject?: BaseEntity): ActionInvocationProvenance {
        return {
            EntityActionID: params.EntityAction?.ID,
            EntityActionInvocationTypeID: params.InvocationType?.ID,
            TargetEntityID: params.EntityAction?.EntityID,
            // ToConcatenatedString(), not ToString(): "ID|abc123" is MJ's canonical serialized
            // record-ID format (the same one RecordChange.RecordID uses), so TargetRecordID lines
            // up with every other persisted record pointer. ToString() is a display format.
            TargetRecordID: entityObject?.PrimaryKey?.ToConcatenatedString(),
            LoggingMode: params.EntityAction?.LoggingMode,
            EntityActionParams: params.EntityAction?.Params
        };
    }

    /**
     * This method will map the Entity Action Params to the Action Params and where needed evaluate scripts to get the run-time values that need
     * to get passed to the Action.
     * @param params 
     * @param entityActionParams 
     * @param entityObject 
     * @returns 
     */
    public async MapParams(params: MJActionParamEntity[], entityActionParams: MJEntityActionParamEntity[], entityObject: BaseEntity): Promise<ActionParam[]> {
        const returnValues: ActionParam[] = [];
        for (const eap of entityActionParams) {
            const param = params.find(p => UUIDsEqual(p.ID, eap.ActionParamID));
            let value: any = null;

            switch (eap.ValueType) {
                case 'Static':
                    // value could be a scalar or could be JSON. if JSON, we need to parse it so attempt to parse it and if we get a non-null value
                    // back then we use that, otherwise we use the original value
                    const jsonValue = SafeJSONParse(eap.Value);
                    if (jsonValue)
                        value = jsonValue;
                    else
                        value = eap.Value;
                    break;
                case 'Entity Object':
                    value = entityObject;
                    break;
                case 'Entity Object Data':
                    // The record's field values as a plain object. BaseEntity fields are getters, not
                    // enumerable own properties, so an action that spreads or JSON-serializes an
                    // 'Entity Object' value gets `{}` — GetAll() is what actually carries the data.
                    // fls-guard: object built for params.ContextUser by the invoker; width follows its user
                    value = entityObject.GetAll();
                    break;
                case 'Entity Field':
                    value = entityObject[eap.Value];
                    break;
                case 'Script':
                    value = await this.SafeEvalScript(eap.ID, eap.Value, entityObject);
                    break;
            }

            returnValues.push(
                {
                    Name: param.Name,
                    Value: value,
                    Type: param.Type
                }
            );
        }

        return returnValues;
    }

    // Bounded LRU cache prevents unbounded growth from one compiled function per unique EntityActionID.
    private _scriptCache = new MJLruCache<string, (...args: unknown[]) => Promise<unknown>>({ maxSize: 1000 });

    /**
     * Attempt to execute a script and wraps in try/catch to handle any errors so that no exceptions are thrown
     * The scripts are passed an object called EntityActionContext which has a property called entityObject that is the entity object
     * for the current Entity Action. The script can do whatever it wants to do, and passes back a value in the result property of the EntityActionContext object
     * @param scriptText the script to execute
     * @param entityObject the entity object to pass to the script
     */
    public async SafeEvalScript(EntityActionID: string, scriptText: string, entityObject: BaseEntity): Promise<any> {
        const entityActionContext = { 
            entityObject,
            result: null 
        };
    
        try {
            let scriptFunction = this._scriptCache.Get(EntityActionID);
            if (!scriptFunction) {
                scriptFunction = new Function('EntityActionContext', `
                    return (async () => {
                        ${scriptText}
                    })();
                `) as (...args: unknown[]) => Promise<unknown>;
                this._scriptCache.Set(EntityActionID, scriptFunction);
            }

            const ret = await scriptFunction(entityActionContext);
            return ret || entityActionContext.result;
        }
        catch (e) {
            console.error(`Error executing script: ${e.message}`);
            return null;
        }
    }
}

/**
 * Base class for invocation of any entity action invocation type that is single record oriented
 */
@RegisterClass(EntityActionInvocationBase, 'Read')
@RegisterClass(EntityActionInvocationBase, 'BeforeCreate')
@RegisterClass(EntityActionInvocationBase, 'BeforeUpdate')
@RegisterClass(EntityActionInvocationBase, 'BeforeDelete')
@RegisterClass(EntityActionInvocationBase, 'AfterCreate')
@RegisterClass(EntityActionInvocationBase, 'AfterUpdate')
@RegisterClass(EntityActionInvocationBase, 'AfterDelete')
@RegisterClass(EntityActionInvocationBase, 'SingleRecord')
export class EntityActionInvocationSingleRecord extends EntityActionInvocationBase {
    public async ValidateParams(params: EntityActionInvocationParams): Promise<boolean> {
        // for this type of invocation we need to validate that the EntityObject is not null
        if (!params.EntityObject) {
            throw new Error('EntityObject is required for single record invocation - Create/Read/Update/Delete');
        }
        return true;
    }

    /**
     * The deferral that hands this run to the durable substrate, or `undefined` to execute normally.
     *
     * Returns undefined for every case that must stay inline: a binding that did not opt in, or a
     * lifecycle event that participates in the save (Validate / Before*).
     *
     * After* + Durable with no queue submitter (local / no-queue process — e.g. CLI
     * `mj sync push`): do **not** nest in the caller's EntityTransactionScope. Hand the run to the
     * provider's post-commit queue (`RunAfterCommit`): it runs once the ambient transaction commits
     * and is dropped if that transaction rolls back. Dropping the work on a *successful* save would
     * make Durable worse than leaving it off; nesting it is what blew up cheese (LogActivity inside
     * Person.Save on a shared provider).
     */
    /**
     * The action's param definitions from the engine's live `ActionParams` list. Read this rather than
     * `action.Params.Items`: that collection is cached and keeps serving the pre-save row after an
     * in-place engine update (it refreshes only on a changed array reference or length).
     */
    protected liveParamDefinitionsFor(action: MJActionEntityExtended): MJActionParamEntity[] {
        return ActionEngineServer.Instance.ActionParams.filter((p) => UUIDsEqual(p.ActionID, action.ID));
    }

    protected BuildDurableDeferral(
        params: EntityActionInvocationParams,
        action: MJActionEntityExtended,
    ): ((runParams: RunActionParams) => Promise<ActionResultSimple | null>) | undefined {
        if (params.EntityAction.RunMode !== 'Durable') {
            return undefined;
        }
        // Validate and Before* run inside the save and can abort it. Deferring one would decide the
        // save's outcome after it had already happened, which is a different feature, not durability.
        if (!AFTER_INVOCATION_TYPES.includes(params.InvocationType?.Name)) {
            return undefined;
        }
        const submitter = DurableEntityActionRegistry.Instance.Submitter;
        if (!submitter && !ActionEngineServer.Instance.IsActionHostedHere(action)) {
            // No queue to hand the run to, and no class to run it with: this process does not host the action
            // (it loads only some of the host's apps). Running it here could only fail, on every save; the
            // process that hosts the action runs it from its own saves.
            return async (): Promise<ActionResultSimple> => this.notHostedHere(params, action);
        }
        if (!submitter) {
            return async (runParams: RunActionParams): Promise<ActionResultSimple | null> => {
                this.scheduleDurableLocalRun(params, action, runParams);
                return {
                    Success: true,
                    ResultCode: 'DEFERRED_LOCAL',
                    Message: 'Durable action deferred until the ambient transaction commits, and dropped if it rolls back ' +
                        '(no queue submitter in this process).',
                };
            };
        }

        return async (runParams: RunActionParams): Promise<ActionResultSimple | null> => {
            const submission = await submitter.Submit({
                EntityActionID: params.EntityAction.ID,
                ActionID: action.ID,
                ActionName: action.Name,
                EntityID: params.EntityObject.EntityInfo.ID,
                EntityName: params.EntityObject.EntityInfo.Name,
                RecordID: params.EntityObject.PrimaryKey.ToConcatenatedString(),
                InvocationType: params.InvocationType.Name,
                // Persistent, user-visible storage: nothing writes a raw ActionParam[] there. Redacted
                // through the same rules ActionExecutionLog.Params goes through, so the binding's
                // LogValue rows decide what survives — but stored by name, not as an array, because
                // TaskGraphActionRunner re-hydrates this payload into a run by parameter name.
                //
                // The definitions come from the engine's live ActionParam list — the same source the log
                // redaction reads (ActionEngine.ParamDefinitionsFor) — not from `action.Params`, a cached
                // collection that keeps serving the pre-save row after an in-place engine update. Reading
                // that one let a runtime LogValue=0 redact the log while its value still reached the Task.
                RedactedParams: RedactParamsToRecord(
                    runParams.Params,
                    this.liveParamDefinitionsFor(action),
                    params.EntityAction.Params,
                ),
                ContextUser: params.ContextUser,
                Provider: params.EntityObject.ProviderToUse,
            });

            if (submission.Success) {
                return {
                    Success: true,
                    ResultCode: 'SUBMITTED',
                    Message: `Submitted for durable execution as task graph ${submission.ParentTaskID ?? '(unknown)'}.`,
                };
            }

            // Declining the deferral runs the action normally. See the doc comment above: dropping
            // the work would make opting into durability worse than not opting in. When the save's
            // transaction is still open (transactional outbox enlistment), defer the inline fallback
            // onto RunAfterCommit so it runs right after commit instead of nesting inside the save tx.
            LogError(
                `Entity Action ${params.EntityAction.ID} asked for durable dispatch but ran inline instead: ` +
                `${submission.ErrorMessage ?? 'the durable submission failed'}`,
            );
            const savingProvider = params.EntityObject.ProviderToUse;
            if (isProviderInAmbientTransactionWithPostCommit(savingProvider)) {
                this.scheduleDurableLocalRun(params, action, runParams);
                return {
                    Success: true,
                    ResultCode: 'DEFERRED_LOCAL',
                    Message: 'Durable submission declined; inline fallback deferred until the ambient transaction commits.',
                };
            }
            return null;
        };
    }

    /** Bindings already reported as not hosted in this process (reported once each, not on every save). */
    private static readonly notHostedReported = new Set<string>();

    /**
     * The result of a Durable binding this process can neither queue nor run: `NOT_HOSTED`, reported once per
     * binding per process. Not a successful run, so `Success` is false; not an error of the save that fired it.
     */
    protected notHostedHere(params: EntityActionInvocationParams, action: MJActionEntityExtended): ActionResultSimple {
        const message =
            `Durable entity action ${params.EntityAction.ID} (${action.Name}) did not run in this process: it has no ` +
            `durable queue to hand the run to, and the action's class is not registered here. A process that loads ` +
            `the app owning this action runs it.`;
        if (!EntityActionInvocationSingleRecord.notHostedReported.has(params.EntityAction.ID)) {
            EntityActionInvocationSingleRecord.notHostedReported.add(params.EntityAction.ID);
            LogStatus(message);
        }
        return { Success: false, ResultCode: 'NOT_HOSTED', Message: message };
    }

    /**
     * Local / no-queue Durable fallback (CLI `mj sync push` is one host): run the action without
     * DeferExecution once the save is durable. When the entity's provider has a post-commit queue
     * (`DatabaseProviderBase.RunAfterCommit`), the run follows the transaction the save ran in —
     * identified by `params.PostCommitToken`, captured when the save dispatched the action — waiting
     * for its outermost commit and discarded if it (or the savepoint the save ran in) rolls back, so
     * it never fires against rows that no longer exist. That holds even when this registers after the
     * transaction settled. A provider without one runs it on the next tick, fire-and-forget. Errors are
     * logged; the originating Save already succeeded. Protected so subclasses can replace the policy.
     */
    protected scheduleDurableLocalRun(
        params: EntityActionInvocationParams,
        action: MJActionEntityExtended,
        runParams: RunActionParams,
    ): void {
        const { DeferExecution: _d, ...rest } = runParams;
        const run = async (): Promise<void> => {
            try {
                await ActionEngineServer.Instance.RunAction(rest);
            } catch (e: unknown) {
                LogError(
                    `Durable entity action ${params.EntityAction.ID} (${action.Name}) failed after deferral: ` +
                    `${e instanceof Error ? e.message : String(e)}`,
                );
            }
        };
        const provider = params.EntityObject?.ProviderToUse;
        if (hasPostCommitQueue(provider)) {
            provider.RunAfterCommit(run, `Durable entity action ${action.Name}`, params.PostCommitToken);
        } else {
            // Next tick, as before: let the save that triggered this finish unwinding first.
            setImmediate(() => void run());
        }
    }

    /**
     * The filter rows that gate this binding, in the order the binding declares.
     *
     * Two things this does beyond the obvious lookup:
     *
     * 1. **`Disabled` bindings are skipped.** Filters fail closed by design, so a disabled binding
     *    that still gated would not merely be inert — it would *prevent* the action, and the only
     *    visible symptom is a trigger that silently stopped firing. `Pending` still gates: it is the
     *    column default, so treating it as inert would open every gate that was never explicitly
     *    activated.
     * 2. **An unresolvable filter is reported separately, and prevents the run.** A binding pointing
     *    at an `ActionFilter` the engine cannot see is a misconfiguration; running unfiltered would be
     *    the worst possible reading of it, since the whole point of the row is to narrow when this
     *    fires. Previously the undefined entry reached the evaluator and threw there — fail-closed by
     *    accident, with no usable reason in the log.
     */
    protected ResolveFilters(params: EntityActionInvocationParams): { Filters: MJActionFilterEntity[]; Unresolved: string[] } {
        const bindings = [...params.EntityAction.Filters]
            .filter(f => f.Status !== 'Disabled')
            .sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0));

        const Filters: MJActionFilterEntity[] = [];
        const Unresolved: string[] = [];
        for (const binding of bindings) {
            const filter = ActionEngineServer.Instance.ActionFilters.find(fi => UUIDsEqual(fi.ID, binding.ActionFilterID));
            if (filter) {
                Filters.push(filter);
            } else {
                Unresolved.push(binding.ActionFilterID);
            }
        }
        return { Filters, Unresolved };
    }

    /**
     * Whether this run takes the binding's `RunAsUserID`: only a record event the provider's lifecycle
     * dispatch fired (`DispatchedByRecordEvent`) for a `Validate`, `Before*` or `After*` type.
     *
     * Anything else was asked for by a caller — `RunEntityAction` over GraphQL, a View or List
     * fan-out, a direct call — and runs as that caller. The invocation type alone is not enough: the
     * GraphQL mutation takes it as input, so a caller naming `AfterCreate` would otherwise run the
     * action with the principal's grants.
     */
    protected AppliesRunAsUser(params: EntityActionInvocationParams): boolean {
        return params.DispatchedByRecordEvent === true
            && RECORD_EVENT_INVOCATION_TYPES.includes(params.InvocationType?.Name);
    }

    /**
     * The user this binding runs as: for a record event ({@link AppliesRunAsUser}), its `RunAsUserID`
     * service principal when one is configured; otherwise the user whose save fired it, or the caller
     * who invoked it. A configured principal that does not resolve is an error, never a fallback —
     * running as the saving user would quietly do the very thing the binding was configured not to
     * do. `WellKnownUserSource.GetServicePrincipal` resolves only an active user that is neither the
     * system user nor an Owner.
     */
    protected async ResolveRunAsUser(
        params: EntityActionInvocationParams,
    ): Promise<{ User: UserInfo | undefined; Error?: undefined } | { User?: undefined; Error: string }> {
        const runAsUserID = params.EntityAction.RunAsUserID;
        if (!runAsUserID || !this.AppliesRunAsUser(params)) {
            return { User: params.ContextUser };
        }
        // The provider that owns the saved record's metadata: in a multi-connection host, the principal
        // is resolved on the same connection as the save that fired the binding.
        const provider = params.EntityObject?.EntityInfo?.OwningProvider ?? Metadata.Provider;
        const principal = await WellKnownUserSource.Instance.GetServicePrincipal(provider, runAsUserID);
        if (!principal) {
            return {
                Error:
                    `This entity action runs as user ${runAsUserID}, which does not resolve to an active service ` +
                    `principal (the system user and Owners never do), so it did not run. It never falls back to ` +
                    `the user who saved the record.`,
            };
        }
        return { User: principal };
    }

    public async InvokeAction(params: EntityActionInvocationParams): Promise<EntityActionResult | null> {
        // for this type of invocation we need to validate that the EntityObject is not null
        if (this.ValidateParams(params)) {
            // A binding narrowed to one configuration record (ScopeEntityID/ScopeRecordID) only fires for
            // records that fall under it. Checked HERE rather than at each dispatch site because every
            // path — provider lifecycle hooks, List/View fan-out, direct invocation — funnels through
            // single-record invocation, so this is the one place the check cannot be forgotten.
            const inScope = await IsEntityActionInScope(params.EntityAction, params.EntityObject, name => ResolveEntityActionScopeResolver(name));
            if (!inScope) {
                return null;
            }

            // Who the binding runs as decides everything after this point: the action's own reads and
            // writes, its filters, and — for a durable binding — the user its task graph is submitted as.
            // A record event takes the binding's RunAsUserID; an invocation a caller asked for runs as
            // that caller.
            const runAs = await this.ResolveRunAsUser(params);
            if (runAs.Error !== undefined) {
                LogError(`Entity Action ${params.EntityAction.ID}: ${runAs.Error}`);
                return { Success: false, Message: runAs.Error, RunParams: null, LogEntry: null };
            }
            if (runAs.User !== params.ContextUser) {
                params = Object.assign(new EntityActionInvocationParams(), params, { ContextUser: runAs.User });
            }

            // now do the work
            // get the class that is derived from BaseAction for the Action Name
            await ActionEngineServer.Instance.Config(false, params.ContextUser);

            // prepare the variables for the action
            const action = ActionEngineServer.Instance.Actions.find(a => UUIDsEqual(a.ID, params.EntityAction.ActionID));
            // Named from the live definitions, the same list the durable payload and the log are redacted
            // against: redaction matches definitions BY NAME, so a name from the stale cached collection
            // (after an in-place rename) matched nothing and applied no rule at all.
            const internalParams = await this.MapParams(this.liveParamDefinitionsFor(action), params.EntityAction.Params, params.EntityObject);
            const { Filters: filters, Unresolved } = this.ResolveFilters(params);
            if (Unresolved.length > 0) {
                const message =
                    `This entity action is gated by ${Unresolved.length === 1 ? 'a filter' : 'filters'} the engine cannot ` +
                    `resolve (${Unresolved.join(', ')}), so it did not run. Filters fail closed by design — running ` +
                    `unfiltered would ignore the narrowing the binding exists to express.`;
                LogError(`Entity Action ${params.EntityAction.ID}: ${message}`);
                return { Success: false, Message: message, RunParams: null, LogEntry: null };
            }
            
            const result = await ActionEngineServer.Instance.RunAction({
                Action: action,
                ContextUser: params.ContextUser,
                Filters: filters,
                Params: internalParams,
                // Carried so a filter can decide on the transition rather than only the end state.
                // Captured by the dispatcher before the save finished; see EntityChangeContext.
                EntityChange: params.EntityChange,
                // Durability replaces EXECUTION, not the gates. Passed as a deferral so scope (above)
                // and the binding's filters (inside RunAction) both decide first — submitting earlier
                // would fire a scoped durable trigger for every record and a filtered one on every
                // save, which is the opposite of what those rows were configured to do.
                DeferExecution: this.BuildDurableDeferral(params, action),
                Provenance: this.BuildProvenance(params, params.EntityObject)
            });

            return result;
        }
        else
            return null;
    }
}

/**
 * Base class for invocation of any entity action invocation type that is multiple-record oriented. Handles
 * getting the list of records from the provided parameters (either ListID or ViewID), getting the actual records
 * for each of those scenarios, and then invoking the action for each record, aggregating the results and returning
 * a single ActionResult object.
 */
@RegisterClass(EntityActionInvocationBase, 'List')
@RegisterClass(EntityActionInvocationBase, 'View')
export class EntityActionInvocationMultipleRecords extends EntityActionInvocationBase {
    public async ValidateParams(params: EntityActionInvocationParams): Promise<boolean> {
        // for this type of invocation we need to validate that the EntityObject is not null
        const invoType = params.InvocationType.Name.trim().toLowerCase();
        if (invoType === 'list' && !params.ListID) {
            throw new Error('ListID is required for multiple record invocation when InvocationType=List');
        }
        else if (invoType === 'view' && !params.ViewID) {
            throw new Error('ViewID is required for multiple record invocation when InvocationType=View');
        }
        else if (invoType !== 'list' && invoType !== 'view') {
            throw new Error('This class only supports invocation types of List or View.');
        }
        else
           return true;
    }

    public async InvokeAction(params: EntityActionInvocationParams): Promise<EntityActionResult | null> {
        // for this type of invocation we need to validate that we have either a list or a view 
        if (this.ValidateParams(params)) {
            // now do the work
            // get the class that is derived from BaseAction for the Action Name
            await ActionEngineServer.Instance.Config(false, params.ContextUser);

            // prepare the variables for the action
            const action = ActionEngineServer.Instance.Actions.find(a => UUIDsEqual(a.ID, params.EntityAction.ActionID));

            // get the priority sub-class for the SingleRecord invocation type that we need now
            const invocationInstance = MJGlobal.Instance.ClassFactory.CreateInstance<EntityActionInvocationBase>(EntityActionInvocationBase, 'SingleRecord'); // get the single record class
            if (!invocationInstance)
                throw new Error('Error creating instance of invocation type');

            // now, we loop through the list of records and invoke the action for each one
            const recordList: BaseEntity[] = await this.GetRecordList(params);
            const results: EntityActionResult[] = [];
            for (const record of recordList) {
                const innerParams = {...params};
                innerParams.EntityObject = record;
                const result = await invocationInstance.InvokeAction(innerParams);
                if (result) {
                    // null means the binding is scoped and this record falls outside it — not a failure,
                    // so it must not drag the consolidated Success down.
                    results.push(result);
                }
            }

            const consolidatedResult: EntityActionResult = {
                Success: results.every(r => r.Success),
                Message: results.map(r => r.Message).join('\n'),
                RunParams: null,
                LogEntry: null
            }
            return consolidatedResult;
        }
        else
            return null;
    }

    /**
     * Resolves the record set for a View or List invocation into loaded entity objects, which the
     * per-record loop in {@link InvokeAction} then processes one at a time.
     */
    protected async GetRecordList(params: EntityActionInvocationParams): Promise<BaseEntity[]> {
        const invoType = params.InvocationType.Name.trim().toLowerCase();
        if (invoType === 'view') {
            return this.loadRecordsForView(params);
        }
        else if (invoType === 'list') {
            return this.loadRecordsForList(params);
        }
        return [];
    }

    /** Loads all records of a User View as entity objects. */
    protected async loadRecordsForView(params: EntityActionInvocationParams): Promise<BaseEntity[]> {
        const rv = new RunView();
        const result = await rv.RunView<BaseEntity>({
            ViewID: params.ViewID,
            ResultType: 'entity_object'
        }, params.ContextUser);
        if (!result.Success) {
            throw new Error(`Failed to load records for view '${params.ViewID}': ${result.ErrorMessage}`);
        }
        return result.Results ?? [];
    }

    /** Loads all members of a List as entity objects (single-primary-key entities). */
    protected async loadRecordsForList(params: EntityActionInvocationParams): Promise<BaseEntity[]> {
        const entity = new Metadata().EntityByID(params.EntityAction.EntityID); // global-provider-ok: entity-definition lookup (structural metadata, not per-user/per-provider data); this invocation class isn't provider-threaded yet (multi-provider migration debt), consistent with the new RunView() above
        if (!entity) {
            throw new Error(`Entity '${params.EntityAction.EntityID}' for this entity action was not found in metadata`);
        }
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`List invocation currently supports single-primary-key entities only; '${entity.Name}' has a composite key`);
        }

        const rv = new RunView();
        const memberResult = await rv.RunView<{ RecordID: string }>({
            EntityName: 'MJ: List Details',
            ExtraFilter: `ListID='${params.ListID}'`,
            Fields: ['RecordID'],
            ResultType: 'simple'
        }, params.ContextUser);
        if (!memberResult.Success) {
            throw new Error(`Failed to load members for list '${params.ListID}': ${memberResult.ErrorMessage}`);
        }
        const recordIDs = (memberResult.Results ?? []).map(r => String(r.RecordID)).filter(id => id.length > 0);
        if (recordIDs.length === 0) {
            return [];
        }

        const pk = entity.FirstPrimaryKey; // first-pk-ok: guarded above — List invocation throws for composite keys (PrimaryKeys.length !== 1), so this column is the whole key
        const numericKey = this.isNumericFieldType(pk.Type);
        const inList = recordIDs
            .map(id => numericKey ? id.replace(/[^0-9.\-]/g, '') : `'${id.replace(/'/g, "''")}'`)
            .join(',');
        const result = await rv.RunView<BaseEntity>({
            EntityName: entity.Name,
            ExtraFilter: `${pk.Name} IN (${inList})`,
            ResultType: 'entity_object'
        }, params.ContextUser);
        if (!result.Success) {
            throw new Error(`Failed to load list member records for '${entity.Name}': ${result.ErrorMessage}`);
        }
        return result.Results ?? [];
    }

    /** True when a PK column type is numeric (so its values must not be quoted in a filter). */
    protected isNumericFieldType(type: string): boolean {
        const t = (type || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
        return ['int', 'integer', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'money', 'smallmoney', 'float', 'real', 'double precision', 'serial', 'bigserial'].includes(t);
    }
}

/**
 * Handles the `Validate` invocation type.
 *
 * **Deliberately has no `InvokeAction` of its own.** It used to override the single-record
 * implementation with a near-copy that had drifted into a strict subset: same parameter mapping,
 * same filters, but missing two things the parent does.
 *
 * 1. **Scope resolution.** The override never called `IsEntityActionInScope`, so a binding narrowed
 *    to one record via `ScopeEntityID`/`ScopeRecordID` ran `Validate` against *every* record of the
 *    entity — the same class of bug as a workflow trigger that claims to be scoped and is not.
 * 2. **Provenance.** `RunAction` was called without it, so logging and redaction could not see which
 *    binding produced the run — meaning a whole-record `Validate` parameter was logged raw, ignoring
 *    the binding's `LogValue` rows and its `LoggingMode`.
 *
 * Inheriting is what keeps those two facts true for `Validate` forever, rather than until the next
 * time the two copies drift. The class remains because `@RegisterClass` needs a distinct type to
 * resolve the `Validate` key.
 */
@RegisterClass(EntityActionInvocationBase, 'Validate')
export class EntityActionInvocationValidate extends EntityActionInvocationSingleRecord {
}

/**
 * True when `provider` exposes {@link DatabaseProviderBase.RunAfterCommit}. Checked structurally
 * rather than with `instanceof`, so any provider that implements the post-commit contract qualifies.
 */
function hasPostCommitQueue(provider: object | undefined | null): provider is Pick<DatabaseProviderBase, 'RunAfterCommit'> {
    return !!provider && 'RunAfterCommit' in provider && typeof provider.RunAfterCommit === 'function';
}

function isProviderInAmbientTransactionWithPostCommit(
    provider: object | undefined | null,
): provider is Pick<DatabaseProviderBase, 'RunAfterCommit'> & { TransactionDepth: number } {
    return (
        hasPostCommitQueue(provider) &&
        'TransactionDepth' in provider &&
        typeof provider.TransactionDepth === 'number' &&
        provider.TransactionDepth > 0
    );
}
