import { BaseEngine, BaseEnginePropertyConfig, BaseEntity, IMetadataProvider, PostCommitToken, UserInfo } from "@memberjunction/core";
import { UUIDsEqual } from "@memberjunction/global";
import { MJActionExecutionLogEntity, MJActionResultCodeEntity, MJEntityActionFilterEntity, MJEntityActionInvocationEntity, MJEntityActionInvocationTypeEntity, MJEntityActionParamEntity } from "@memberjunction/core-entities";
import { ActionParam, AIDirective, RunActionParams } from "./ActionEngine-Base";
import { EntityChangeContext } from "./EntityChangeContext";
import { MJEntityActionEntityExtended } from "./MJEntityActionEntityExtended";
import { IsEntityActionInScope, ResolveEntityActionScopeResolver } from "./EntityActionScopeResolver";

/**
 * Parameters type for invoking an entity action
 */
export class EntityActionInvocationParams {
    /**
     * The entity action to be invoked
     */
    public EntityAction: MJEntityActionEntityExtended;

    /**
     * The type of entity/action invocation to be performed
     */
    public InvocationType: MJEntityActionInvocationTypeEntity;

    /**
     * The user context for the invocation.  
     */
    public ContextUser?: UserInfo;

    /**
     * If the invocation type is single record oriented, this parameter will be needed
     */
    public EntityObject?: BaseEntity;
    /**
     * If the invocation type is view-oriented, this parameter will be needed
     */
    public ViewID?: string;
    /**
     * If the invocation type is list-oriented, this parameter will be needed
     */
    public ListID?: string;

    /**
     * What changed about the record, for filters that need both sides of the save.
     *
     * Captured by the dispatcher at the moment the lifecycle event fires, **not** read from the entity
     * later: `After*` dispatch is fire-and-forget, and by the time an action's filter runs the entity
     * has been reloaded from the save's returned row and its `OldValue`s reset. A filter reading the
     * live entity would see before-values identical to after-values and conclude nothing changed.
     *
     * Absent on invocations with no save behind them (a View or List fan-out, a direct call).
     */
    public EntityChange?: EntityChangeContext;

    /**
     * The transaction frames that were open on the entity's provider when the lifecycle event fired,
     * from `DatabaseProviderBase.CapturePostCommitToken()`. Captured by the dispatcher before its first
     * `await`, for the same reason as {@link EntityChange}: a Durable `After*` run deferred with no
     * queue submitter is handed to `RunAfterCommit` with this token, so it follows the save's own
     * transaction — run once that commits, dropped if it rolled back — even when it registers late.
     *
     * Absent outside a transaction and on invocations with no save behind them.
     */
    public PostCommitToken?: PostCommitToken;

    /**
     * True only when a record lifecycle event fired this run: the database provider's
     * `HandleEntityActions` dispatch of a `Validate`, `Before*` or `After*` binding for a save or
     * delete that is happening in this process.
     *
     * It decides who the run is FOR. A binding's `RunAsUserID` service principal applies only to these
     * runs, because nobody chose to start them — the platform did, on behalf of the configuration.
     * Every other invocation (`RunEntityAction` over GraphQL, a View or List fan-out, a direct call)
     * has a caller who asked for it, and runs as that caller: honouring the principal there would let
     * any signed-in user borrow its grants by invoking the binding.
     *
     * Never set from client input. Absent means "not a record event".
     */
    public DispatchedByRecordEvent?: boolean;
}


/**
 * Class that has the result of a complete action execution, returned by the Run method of the ActionEngine.
 */
export class EntityActionResult {
    /**
     * Contains the parameters that were used to run the action as a convenience.
     */
    public RunParams: RunActionParams;
       
    /**
     * Indicates if the action was successful or not.
     */
    public Success: boolean;
 
    /**
     * A code that indicates the outcome of the action. Will be one of the possible ResultCodes enumerated in the MJActionResultCodeEntity
     */
    public Result?: MJActionResultCodeEntity;
 
    /**
     * Whenever an action is executed a log entry is created. This log entry is stored in the database and can be used to track the execution of the action. This property contains the log entry object for the action that was run.
     * Note that the log entry will be created 
     */
    public LogEntry?: MJActionExecutionLogEntity;
 
    /**
     * Optional, a message an action can include that describes the outcome of the action. This is typically used to display a message to the user.
     */
    public Message?: string;
 
    /**
     * All parameters including inputs and outputs are provided here for convenience
     */
    public Params?: ActionParam[];

    /**
     * Optional array of structured directives for the AI agent.
     * Propagated from ActionResult.AIDirectives.
     */
    public AIDirectives?: AIDirective[];
 }

/**
 * The purpose of this class is to handle the invocation of actions for entities in all of the supported invocation contexts.
 */
export class EntityActionEngineBase extends BaseEngine<EntityActionEngineBase> {
    public static get Instance(): EntityActionEngineBase {
        return super.getInstance<EntityActionEngineBase>("EntityActionEngineBase");
    }

 
    // internal instance properties used for the singleton pattern
    private _EntityActions: MJEntityActionEntityExtended[] = [];  // case-violation-ok-legacy-back-compat: the name is also a string literal that resolves this member at runtime, so renaming it breaks the lookup
    private _EntityActionParams: MJEntityActionParamEntity[] = [];  // case-violation-ok-legacy-back-compat: the name is also a string literal that resolves this member at runtime, so renaming it breaks the lookup
    private _EntityActionInvocationTypes: MJEntityActionInvocationTypeEntity[] = [];  // case-violation-ok-legacy-back-compat: the name is also a string literal that resolves this member at runtime, so renaming it breaks the lookup
    private _EntityActionFilters: MJEntityActionFilterEntity[] = [];  // case-violation-ok-legacy-back-compat: the name is also a string literal that resolves this member at runtime, so renaming it breaks the lookup
    private _EntityActionInvocations: MJEntityActionInvocationEntity[] = [];  // case-violation-ok-legacy-back-compat: the name is also a string literal that resolves this member at runtime, so renaming it breaks the lookup

    /**
     * This method is called to configure the ActionEngine. It loads the metadata for the actions, filters, and result codes and caches them in the GlobalObjectStore. You must call this method before running any actions.
     * If this method was previously run on the instance of the ActionEngine, it will return immediately without re-loading the metadata. If you want to force a reload of the metadata, you can pass true for the forceReload parameter.
     * @param forceRefresh If true, the metadata will be loaded from the database even if it was previously loaded.
     * @param contextUser If you are running the action on the server side you must pass this in, but it is not required in an environment where a user is authenticated directly, e.g. a browser or other client. 
     */
    public async Config(forceRefresh: boolean = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            {
                EntityName: 'MJ: Entity Action Invocation Types',
                PropertyName: '_EntityActionInvocationTypes',
                CacheLocal: true
            },
            {
                EntityName: 'MJ: Entity Action Filters',
                PropertyName: '_EntityActionFilters',
                CacheLocal: true
            },
            {
                EntityName: 'MJ: Entity Action Invocations',
                PropertyName: '_EntityActionInvocations',
                CacheLocal: true
            },
            {
                EntityName: 'MJ: Entity Actions', // sub-class for this will handle dynamic loading of filters, invocations, and params when needed by callers of those read-only properties
                PropertyName: '_EntityActions',
                CacheLocal: true
            },
            {
                EntityName: 'MJ: Entity Action Params',
                PropertyName: '_EntityActionParams',
                CacheLocal: true
            }
        ]; 
        await this.Load(configs, provider, forceRefresh, contextUser);
    }


    /**
     * List of all the MJEntityActionInvocationTypeEntity objects that are available for use in the system. Make sure you call Config() before any other methods on this class.
     */
    public get InvocationTypes(): MJEntityActionInvocationTypeEntity[] {
        return this._EntityActionInvocationTypes;
    }

    /**
     * List of all the MJEntityActionFilterEntity objects that are available for use in the system. Make sure you call Config() before any other methods on this class.
     */
    public get Filters(): MJEntityActionFilterEntity[] {
        return this._EntityActionFilters;
    }

    /**
     * List of all the MJEntityActionInvocationEntity objects that are available for use in the system. Make sure you call Config() before any other methods on this class.
     */
    public get Invocations(): MJEntityActionInvocationEntity[] {
        return this._EntityActionInvocations;
    }

    /** 
     * List of all the Entity Action objects that are available for use in the system. Make sure you call Config() before any other methods on this class.
     */
    public get EntityActions(): MJEntityActionEntityExtended[] {
        return this._EntityActions;
    }

    /**
     * List of all of the Entity Action Params that are available for use in the system. Make sure you call Config() before any other methods on this class.
     */
    public get Params(): MJEntityActionParamEntity[] {   
        return this._EntityActionParams;
    }

    /**
     * Helper method to get the MJEntityActionEntityExtended object for a given entity name
     * @param entityName 
     * @param status Optional, if provided will filter the results based on the status
     * @returns 
     */
    public GetActionsByEntityName(entityName: string, status?: 'Active' | 'Pending' | 'Disabled'): MJEntityActionEntityExtended[] {
        return this.SortBySequence(
            this._EntityActions.filter(e => (!status || e.Status === status) && e.Entity.trim().toLowerCase() === entityName.trim().toLowerCase())
        );
    }

    /**
     * Orders bindings the way they will execute: ascending `Sequence`, ties broken by `Name` so the
     * order is total and stable rather than dependent on how the rows happened to load.
     *
     * The dispatch loop runs bindings in array order, so this ordering IS the execution contract —
     * a `Validate` binding that normalizes a field must be able to run before one that checks it.
     * `Sequence` defaults to 0, so unsequenced bindings keep their pre-existing name-ordered behaviour
     * relative to each other and run before anything deliberately pushed later.
     */
    protected SortBySequence(entityActions: MJEntityActionEntityExtended[]): MJEntityActionEntityExtended[] {
        return [...entityActions].sort((a, b) => {
            const bySequence = (a.Sequence ?? 0) - (b.Sequence ?? 0);
            return bySequence !== 0 ? bySequence : (a.Action ?? '').localeCompare(b.Action ?? '');
        });
    }

    /**
     * Narrows a candidate set to the bindings that apply to `subject`, honouring `ScopeEntityID` /
     * `ScopeRecordID`. Unscoped bindings (the overwhelming majority, and the pre-existing behaviour)
     * always apply; scoped ones are asked of the `@RegisterClass`-resolved
     * {@link EntityActionScopeResolver} for their scope entity.
     *
     * Call this from a dispatch path that has a record in hand. Ordering from
     * {@link SortBySequence} is preserved.
     */
    public async FilterByScope(
        entityActions: MJEntityActionEntityExtended[],
        subject: BaseEntity | undefined | null
    ): Promise<MJEntityActionEntityExtended[]> {
        const verdicts = await Promise.all(
            entityActions.map(ea => IsEntityActionInScope(ea, subject, name => ResolveEntityActionScopeResolver(name)))
        );
        return entityActions.filter((_ea, i) => verdicts[i]);
    }

    /**
     * Helper method to get the MJEntityActionEntityExtended object for a given entity ID
     * @param entityID 
     * @returns 
     */
    public GetActionsByEntityID(entityID: string): MJEntityActionEntityExtended[] {
        return this.SortBySequence(this._EntityActions.filter(e => UUIDsEqual(e.EntityID, entityID)));
    }

    /**
     * Helper method to get the MJEntityActionEntityExtended object for a given entity name and invocation type
     * @param entityName 
     * @param invocationType 
     * @param status Optional, if provided will filter the results based on the status
     * @returns 
     */
    public GetActionsByEntityNameAndInvocationType(entityName: string, invocationType: string, status?: 'Active' | 'Pending' | 'Disabled'): MJEntityActionEntityExtended[] {
        const entityActions = this.GetActionsByEntityName(entityName, status);
        // now extract the ones that have the right invocation type
        return entityActions.filter(e => { 
            const invocations = e.Invocations.find(i => (!status || i.Status === status) && i.InvocationType.trim().toLowerCase() === invocationType.trim().toLowerCase())
            return invocations ? true : false;
        });
    }
}