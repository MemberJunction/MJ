import { Resolver, Mutation, Arg, Ctx } from "type-graphql";
import { ActionEngineServer } from "@memberjunction/actions";
import { EntityActionEngineServer } from "@memberjunction/actions";
import { Metadata, UserInfo, BaseEntity, CompositeKey, KeyValuePair, LogError, RunView, DatabaseProviderBase, EntityInfo, IMetadataProvider } from "@memberjunction/core";
import { ActionParam, ActionResult, EvaluateActionRunAuthorization, IsOwner, MJActionEntityExtended, ProjectActionParamValuesForUser } from "@memberjunction/actions-base";
import { UserCache } from "@memberjunction/generic-database-provider";
import { Field, InputType, ObjectType } from "type-graphql";
import { KeyValuePairInput } from "../generic/KeyValuePairInput.js";
import { AppContext, ProviderInfo } from "../types.js";
import { CopyScalarsAndArrays, EscapeSQLString, IndexByUUID, IsValidUUID, UUIDsEqual } from "@memberjunction/global";
import { GetReadOnlyProvider, GetReadWriteProvider } from "../util.js";
import { ResolverBase } from "../generic/ResolverBase.js";
import { IsScopeLimitedPrincipal } from "../auth/scopeLimitedPrincipal.js";
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from "../auth/scopeLimitedAccess.js";
import { AssertNotImpersonationSession } from "../auth/impersonationGuard.js";
import { EntityObjectDataBinding, ProjectActionParamsForCaller } from "../generic/actionOutputFieldSecurity.js";
import type { EntityActionInvocationParams, EntityActionResult, MJEntityActionEntityExtended } from "@memberjunction/actions-base";

/**
 * Lifecycle invocation types are internal CRUD triggers and must never be invoked directly
 * through the GraphQL `RunEntityAction` mutation.
 */
const LIFECYCLE_ENTITY_ACTION_INVOCATION_TYPES: ReadonlySet<string> = new Set<string>([
  'read',
  'validate',
  'beforecreate',
  'beforeupdate',
  'beforedelete',
  'aftercreate',
  'afterupdate',
  'afterdelete',
]);

/**
 * Input type for action parameters
 * Used to pass parameters to actions when invoking them
 */
@InputType()
export class ActionParamInput {
  /**
   * The name of the parameter
   */
  @Field()
  Name: string;

  /**
   * The value of the parameter
   * Complex objects should be serialized to JSON strings
   */
  @Field({ nullable: true })
  Value: string;

  /**
   * The data type of the parameter
   * Used for type conversion on the server
   */
  @Field()
  Type: string;
}

/**
 * Input type for running an action
 */
@InputType()
export class RunActionInput {
  /**
   * The ID of the action to run
   */
  @Field()
  ActionID: string;

  /**
   * Parameters to pass to the action
   */
  @Field(() => [ActionParamInput], { nullable: true })
  Params?: ActionParamInput[];

  /**
   * Ignored. A run started through this API always writes an action execution log row; the field
   * remains so that clients which send it still validate.
   */
  @Field(() => Boolean, { nullable: true })
  SkipActionLog?: boolean;
}
 
/**
 * Represents a collection of key-value pairs that make up a composite key
 * Used for both primary keys and foreign keys
 */
@InputType()
export class CompositeKeyInput {
  /**
   * The collection of key-value pairs that make up the composite key
   */
  @Field(() => [KeyValuePairInput])
  KeyValuePairs: KeyValuePairInput[];
}

/**
 * Input type for running entity actions
 */
@InputType()
export class EntityActionInput {
  /**
   * The ID of the entity action to run
   */
  @Field()
  EntityActionID: string;

  /**
   * The type of invocation (SingleRecord, View, List, etc.)
   */
  @Field()
  InvocationType: string;

  /**
   * The name of the entity
   * This is the preferred way to identify an entity as it's more human-readable than EntityID
   */
  @Field(() => String, { nullable: true })
  EntityName?: string;
  
  /**
   * The ID of the entity
   * Use EntityName instead when possible for better code readability
   * @deprecated Use EntityName instead when possible
   */
  @Field(() => String, { nullable: true })
  EntityID?: string;

  /**
   * The primary key of the entity record to act on
   * This is used for SingleRecord invocation types
   */
  @Field(() => CompositeKeyInput, { nullable: true })
  PrimaryKey?: CompositeKeyInput;

  /**
   * The ID of the list to operate on
   * This is used for List invocation types
   */
  @Field(() => String, { nullable: true })
  ListID?: string;

  /**
   * The ID of the view to operate on
   * This is used for View invocation types
   */
  @Field(() => String, { nullable: true })
  ViewID?: string;

  /**
   * Additional parameters to pass to the action
   */
  @Field(() => [ActionParamInput], { nullable: true })
  Params?: ActionParamInput[];
}

/**
 * Output type for action results
 * Used to return results from actions to clients
 */
@ObjectType()
export class ActionResultOutput {
  /**
   * Whether the action was executed successfully
   */
  @Field()
  Success: boolean;

  /**
   * Optional message describing the result of the action
   */
  @Field({ nullable: true })
  Message?: string;

  /**
   * Optional result code from the action
   */
  @Field(() => String, { nullable: true })
  ResultCode?: string;

  /**
   * Optional result data from the action
   * Complex objects are serialized to JSON strings
   */
  @Field(() => String, { nullable: true })
  ResultData?: string;
}

/**
 * Resolver for action-related GraphQL operations
 * Handles running actions and entity actions through GraphQL
 */
@Resolver()
export class ActionResolver extends ResolverBase {
  /**
   * Mutation for running an action.
   *
   * Scope-limited sessions are refused. Any other caller must be authorized for the action — see
   * {@link EvaluateActionRunAuthorization}: an Owner may run any action; anyone else needs a role that
   * holds an authorization linked to the action through `MJ: Action Authorizations`, or, when the
   * action has no such link, an action class that authorizes its caller itself. The run is always
   * logged.
   * @param input The input parameters for running the action
   * @param ctx The GraphQL context containing user authentication information
   * @returns The result of running the action
   */
  @RefuseImpersonationSessions()
  @Mutation(() => ActionResultOutput)
  async RunAction(
    @Arg("input") input: RunActionInput,
    @Ctx() ctx: AppContext
  ): Promise<ActionResultOutput> {
    AssertNotImpersonationSession(ctx.userPayload, 'RunAction');
    try {
      const user = this.getRunActionPrincipal(ctx);

      // Check API key scope authorization for action execution
      await this.CheckAPIKeyScopeAuthorization('action:execute', input.ActionID, ctx.userPayload);

      // Initialize the action engine
      await ActionEngineServer.Instance.Config(false, user);

      const action = this.findActionById(input.ActionID);
      await this.assertCanRunAction(action, user, ctx.providers);

      // Parse the parameters
      const params = this.parseActionParameters(input.Params);

      // Run the action — thread the request-scoped provider so provider-bound
      // actions (e.g. the semantic find-* / Search Entity actions, which call
      // params.Provider.SearchEntity) run against the caller's metadata layer.
      const result = await this.executeAction(action, user, params, ctx.providers);

      // Return the result, its output parameters projected for the caller
      return this.createActionResult(result, user, ctx.providers);
    } catch (e) {
      return this.handleActionError(e);
    }
  }

  /**
   * The authenticated caller of RunAction. A scope-limited session is refused: its confinement exists
   * only as row-level-security filters, and an action can reach data and services those filters never
   * cover.
   * @throws Error when there is no user or the session is scope-limited
   */
  private getRunActionPrincipal(ctx: AppContext): UserInfo {
    const user = ctx.userPayload?.userRecord;
    if (!user) {
      throw new Error("User is not authenticated");
    }
    if (IsScopeLimitedPrincipal(user)) {
      throw new Error("RunAction is not permitted for scope-limited sessions");
    }
    return user;
  }

  /**
   * Refuses the run unless the caller is authorized for the action — see
   * {@link EvaluateActionRunAuthorization}. The `MJ: Action Authorizations` rows, the authorization
   * tree and the role grants all come from the request's provider, or all from the global provider
   * when the request carries none.
   * @throws Error when the caller may not run the action
   */
  private async assertCanRunAction(action: MJActionEntityExtended, user: UserInfo, providers: Array<ProviderInfo>): Promise<void> {
    if (IsOwner(user)) {
      return; // an Owner may run any action, so nothing needs to be read
    }
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const actionAuthorizationIDs = await this.loadActionAuthorizationIDs(action.ID, provider);
    const metadata = provider ?? Metadata.Provider; // global-provider-ok: fallback only when the request carries no provider
    const actionAuthorizesCaller = ActionEngineServer.Instance.ActionAuthorizesCaller(action);
    const decision = EvaluateActionRunAuthorization(user, actionAuthorizationIDs, metadata, actionAuthorizesCaller);
    if (!decision.Allowed) {
      throw new Error(`Not authorized to run action ${action.ID}: ${decision.Reason}`);
    }
  }

  /**
   * The AuthorizationID of each `MJ: Action Authorizations` row for the action. Read as the system
   * user: this is the server's own authorization decision, so it must not depend on whether the
   * caller can read that entity.
   */
  private async loadActionAuthorizationIDs(actionID: string, provider: DatabaseProviderBase | null): Promise<string[]> {
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
      throw new Error("System user not found");
    }
    const result = await new RunView(provider).RunView<{ AuthorizationID: string }>({
      EntityName: 'MJ: Action Authorizations',
      ExtraFilter: `ActionID='${EscapeSQLString(actionID)}'`,
      Fields: ['AuthorizationID'],
      ResultType: 'simple'
    }, systemUser);
    if (!result.Success) {
      throw new Error(`Could not read the authorizations for action ${actionID}: ${result.ErrorMessage}`);
    }
    return result.Results.map(row => row.AuthorizationID);
  }

  /**
   * Finds an action by its ID
   * @param actionID The ID of the action to find
   * @returns The action
   * @throws Error if the action is not found
   * @private
   */
  private findActionById(actionID: string): MJActionEntityExtended {
    const action = ActionEngineServer.Instance.Actions.find(a => UUIDsEqual(a.ID, actionID));
    if (!action) {
      throw new Error(`Action with ID ${actionID} not found`);
    }
    return action;
  }

  /**
   * Parses action parameters from the input
   * @param inputParams The input parameters
   * @returns The parsed parameters
   * @private
   */
  private parseActionParameters(inputParams?: ActionParamInput[]): ActionParam[] {
    if (!inputParams || inputParams.length === 0) {
      return [];
    }

    return inputParams.map(p => {
      let value: any = p.Value;
      
      // Try to parse JSON for complex values
      try {
        if (p.Value && (p.Type === 'object' || p.Type === 'array')) {
          value = JSON.parse(p.Value);
        }
      } catch (e) {
        // If parsing fails, keep the original value
        const error = e as Error;
        LogError(`Failed to parse parameter value as JSON: ${error.message}`);
      }
      
      return {
        Name: p.Name,
        Value: value,
        Type: 'Input' // Default to Input type since we're sending parameters
      };
    });
  }

  /**
   * Executes an action. The run is always logged: a client cannot switch off the action execution log.
   * @param action The action to execute
   * @param user The user context
   * @param params The action parameters
   * @returns The action result
   * @private
   */
  private async executeAction(
    action: MJActionEntityExtended,
    user: UserInfo,
    params: ActionParam[],
    providers: Array<ProviderInfo>
  ): Promise<ActionResult> {
    // Resolve the request-scoped provider. Prefer read-write (actions may mutate);
    // fall back to read-only, then to the engine's global-Metadata default when no
    // request providers are present (preserves prior behavior).
    const provider = GetReadWriteProvider(providers, { allowFallbackToReadOnly: true }) ?? undefined;
    return await ActionEngineServer.Instance.RunAction({
      Action: action,
      ContextUser: user,
      Params: params,
      SkipActionLog: false,
      Filters: [],
      Provider: provider
    });
  }

  /**
   * Creates an action result from the execution result. The output parameters are projected for
   * the caller first (see {@link ProjectActionParamValuesForUser}): an action may return rows it
   * did not load as the caller, such as engine-cached or system-user rows, so an entity object is
   * sent as its field values projected for the caller and a plain row of a field-secured entity
   * loses the keys the caller is denied. An entity object of an entity the caller cannot read is
   * kept as it is, so `CopyScalarsAndArrays` drops it exactly as it always has.
   * @param result The execution result
   * @param user The caller the result is sent to
   * @param providers The request's providers, for the entity metadata the projection reads
   * @returns The formatted action result
   * @private
   */
  private createActionResult(result: ActionResult, user: UserInfo, providers: Array<ProviderInfo>): ActionResultOutput {
    const outputs = (result.Params || result.RunParams.Params || [])
              .filter(p => p.Type.trim().toLowerCase() === 'output' ||
                           p.Type.trim().toLowerCase() === 'both');
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true }) ?? undefined;
    const projected = ProjectActionParamValuesForUser(outputs, user, provider, { UnreadableEntityObjects: 'keep' }) ?? outputs;
    const receipt = result.ChatReceipt;
    if (receipt) {
      const safeProjected = projected.map((p) => CopyScalarsAndArrays(p));
      return {
        Success: result.Success,
        Message: receipt.Summary,
        ResultCode: result.Result?.ResultCode ?? result.ResultCode,
        ResultData: JSON.stringify({
          ChatReceipt: receipt,
          Params: safeProjected,
        }),
      };
    }
    return {
      Success: result.Success,
      Message: result.Message,
      ResultCode: result.Result?.ResultCode ?? result.ResultCode,
      ResultData: projected.length > 0 ? JSON.stringify(CopyScalarsAndArrays(projected)) : undefined
    };
  }

  /**
   * Handles errors in the action resolver
   * @param e The error
   * @returns An error result
   * @private
   */
  private handleActionError(e: unknown): ActionResultOutput {
    const error = e as Error;
    LogError(`Error in RunAction resolver: ${error}`);
    return {
      Success: false,
      Message: `Error executing action: ${error.message}`
    };
  }

  /**
   * Mutation for running an entity action
   * @param input The input parameters for running the entity action
   * @param ctx The GraphQL context containing user authentication information
   * @returns The result of running the entity action
   */
  @RefuseImpersonationSessions()
  @RefuseScopeLimitedPrincipals()
  @Mutation(() => ActionResultOutput)
  async RunEntityAction(
    @Arg("input") input: EntityActionInput,
    @Ctx() ctx: AppContext
  ): Promise<ActionResultOutput> {
    AssertNotImpersonationSession(ctx.userPayload, 'RunEntityAction');
    try {
      const user = this.getRunActionPrincipal(ctx);
      const systemUser = UserCache.Instance.GetSystemUser() ?? user;

      // Initialize both the entity action engine and action engine with systemUser so
      // singleton caches are never populated under a tenant-scoped caller
      await EntityActionEngineServer.Instance.Config(false, systemUser);
      await ActionEngineServer.Instance.Config(false, systemUser);

      // Resolve the entity action first so the API key scope check uses ActionID
      // (matching RunAction's resource contract); if missing, still check scope before throwing.
      const matchedEntityAction = EntityActionEngineServer.Instance.EntityActions.find(ea => UUIDsEqual(ea.ID, input.EntityActionID));
      await this.CheckAPIKeyScopeAuthorization(
        'action:execute',
        matchedEntityAction?.ActionID ?? input.EntityActionID,
        ctx.userPayload
      );

      // Get the entity action by ID and require it to be Active
      const entityAction = this.getEntityAction(input.EntityActionID);
      if (entityAction.Status !== 'Active') {
        throw new Error(`EntityAction '${entityAction.ID}' is not active (Status: ${entityAction.Status})`);
      }

      // Require a configured, active, non-lifecycle invocation type on this entity action
      this.assertValidEntityActionInvocationType(entityAction, input.InvocationType);

      // Enforce the same per-action run authorization gate as RunAction
      const action = this.findActionById(entityAction.ActionID);
      await this.assertCanRunAction(action, user, ctx.providers);

      // Verify any caller-supplied entity target matches entityAction.EntityID
      const resolvedEntity = this.resolveAndVerifyEntityActionTargetEntity(ctx.providers, entityAction, input);

      // Verify caller-supplied ViewID (and ListID) belong to entityAction.EntityID
      if (input.ViewID) {
        await this.assertViewMatchesEntityAction(ctx.providers, entityAction, input.ViewID, user);
      }
      if (input.ListID) {
        await this.assertListMatchesEntityAction(ctx.providers, entityAction, input.ListID, user);
      }

      // Create the base parameters
      const params = this.createBaseParams(entityAction, input.InvocationType, user);

      // Add entity object if we have entity information and primary key
      if (resolvedEntity && input.PrimaryKey && input.PrimaryKey.KeyValuePairs.length > 0) {
        await this.addEntityObject(ctx.providers, params, input, user, resolvedEntity);
      }

      // Add other parameters
      this.addOptionalParams(params, input);

      // Run the entity action
      const result = await EntityActionEngineServer.Instance.RunEntityAction(params);

      if (!result) {
        // The binding is scoped (ScopeEntityID/ScopeRecordID) and this record falls outside it, so
        // the action never ran. That is a legitimate answer, not a failure — dereferencing the null
        // here turned "this binding does not apply to that record" into a server error for the
        // caller. Reported as a successful no-op with an explicit message, so a client can tell it
        // apart from an action that ran and did nothing.
        return {
          Success: true,
          Message: 'The entity action did not run: its binding is scoped to different records.',
          ResultData: JSON.stringify({ Ran: false, Reason: 'OutOfScope' })
        };
      }

      // Return the result, its echoed parameters projected for the caller
      return {
        Success: result.Success,
        Message: result.Message,
        ResultData: JSON.stringify(this.projectEntityActionResult(result, entityAction, params.EntityObject, user, ctx.providers))
      };
    } catch (e) {
      return this.handleError(e);
    }
  }
 
  /**
   * Gets an entity action by ID
   * @param actionID The ID of the entity action
   * @returns The entity action
   * @throws Error if entity action is not found
   * @private
   */
  private getEntityAction(actionID: string): MJEntityActionEntityExtended {
    const entityAction = EntityActionEngineServer.Instance.EntityActions.find(ea => UUIDsEqual(ea.ID, actionID));
    if (!entityAction) {
      throw new Error(`EntityAction with ID ${actionID} not found`);
    }
    return entityAction;
  }

  /**
   * Validates that `invocationTypeName` is a non-lifecycle invocation type explicitly configured
   * and Active on `entityAction`.
   */
  private assertValidEntityActionInvocationType(entityAction: MJEntityActionEntityExtended, invocationTypeName: string): void {
    const normalized = (invocationTypeName ?? '').trim().toLowerCase();
    if (!normalized) {
      throw new Error('InvocationType is required for RunEntityAction');
    }
    if (LIFECYCLE_ENTITY_ACTION_INVOCATION_TYPES.has(normalized)) {
      throw new Error(`InvocationType '${invocationTypeName}' is a lifecycle trigger and cannot be invoked directly`);
    }
    const configuredInvocations = entityAction.Invocations ?? [];
    const invocationTypesById = IndexByUUID(EntityActionEngineServer.Instance.InvocationTypes ?? []);
    const matched = configuredInvocations.some((inv) => {
      if (inv.Status !== 'Active') {
        return false;
      }
      const directName = (inv.InvocationType ?? '').trim().toLowerCase();
      if (directName === normalized) {
        return true;
      }
      if (inv.InvocationTypeID) {
        const typeRow = invocationTypesById.Get(inv.InvocationTypeID);
        return (typeRow?.Name ?? '').trim().toLowerCase() === normalized;
      }
      return false;
    });
    if (!matched) {
      throw new Error(`InvocationType '${invocationTypeName}' is not an active configured invocation type for EntityAction '${entityAction.ID}'`);
    }
  }

  /**
   * Resolves `input.EntityName` / `input.EntityID` when supplied and verifies both match
   * `entityAction.EntityID`.
   */
  private resolveAndVerifyEntityActionTargetEntity(
    providers: Array<ProviderInfo>,
    entityAction: MJEntityActionEntityExtended,
    input: EntityActionInput
  ): EntityInfo | null {
    if (!input.EntityName && !input.EntityID) {
      return null;
    }
    const md = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    if (!md) {
      throw new Error('Database provider is not available');
    }

    let entityByName: EntityInfo | undefined;
    if (input.EntityName) {
      entityByName = md.EntityByName(input.EntityName);
      if (!entityByName) {
        throw new Error(`Entity with name ${input.EntityName} not found`);
      }
    }

    let entityById: EntityInfo | undefined;
    if (input.EntityID) {
      entityById = md.Entities.find(e => UUIDsEqual(e.ID, input.EntityID));
      if (!entityById) {
        throw new Error(`Entity with ID ${input.EntityID} not found`);
      }
    }

    if (entityByName && entityById && !UUIDsEqual(entityByName.ID, entityById.ID)) {
      throw new Error(`EntityName '${input.EntityName}' does not match EntityID '${input.EntityID}'`);
    }

    const resolved = entityByName ?? entityById ?? null;
    if (resolved && !UUIDsEqual(resolved.ID, entityAction.EntityID)) {
      throw new Error(`Entity '${resolved.Name}' does not match the target entity for EntityAction '${entityAction.ID}'`);
    }
    return resolved;
  }

  /**
   * Verifies that `viewID` is a valid UUID naming a User View accessible to `user` whose
   * `EntityID` matches `entityAction.EntityID`.
   */
  private async assertViewMatchesEntityAction(
    providers: Array<ProviderInfo>,
    entityAction: MJEntityActionEntityExtended,
    viewID: string,
    user: UserInfo
  ): Promise<void> {
    if (!IsValidUUID(viewID)) {
      throw new Error('ViewID must be a valid UUID');
    }
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const rv = new RunView(provider);
    const viewResult = await rv.RunView<{ ID: string; EntityID: string }>({
      EntityName: 'MJ: User Views',
      ExtraFilter: `ID='${EscapeSQLString(viewID)}'`,
      Fields: ['ID', 'EntityID'],
      MaxRows: 1,
      ResultType: 'simple',
    }, user);
    if (!viewResult.Success || !viewResult.Results || viewResult.Results.length === 0) {
      throw new Error('View not found or access denied');
    }
    if (!UUIDsEqual(viewResult.Results[0].EntityID, entityAction.EntityID)) {
      throw new Error(`View '${viewID}' does not belong to the target entity for EntityAction '${entityAction.ID}'`);
    }
  }

  /**
   * Verifies that `listID` is a valid UUID naming a List accessible to `user` whose
   * `EntityID` matches `entityAction.EntityID`.
   */
  private async assertListMatchesEntityAction(
    providers: Array<ProviderInfo>,
    entityAction: MJEntityActionEntityExtended,
    listID: string,
    user: UserInfo
  ): Promise<void> {
    if (!IsValidUUID(listID)) {
      throw new Error('ListID must be a valid UUID');
    }
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const rv = new RunView(provider);
    const listResult = await rv.RunView<{ ID: string; EntityID: string }>({
      EntityName: 'MJ: Lists',
      ExtraFilter: `ID='${EscapeSQLString(listID)}'`,
      Fields: ['ID', 'EntityID'],
      MaxRows: 1,
      ResultType: 'simple',
    }, user);
    if (!listResult.Success || !listResult.Results || listResult.Results.length === 0) {
      throw new Error('List not found or access denied');
    }
    if (!UUIDsEqual(listResult.Results[0].EntityID, entityAction.EntityID)) {
      throw new Error(`List '${listID}' does not belong to the target entity for EntityAction '${entityAction.ID}'`);
    }
  }

  /**
   * Creates the base parameters for the entity action
   * @param entityAction The entity action
   * @param invocationTypeName The invocation type name
   * @param user The authenticated user
   * @returns The base parameters
   * @private
   */
  private createBaseParams(entityAction: MJEntityActionEntityExtended, invocationTypeName: string, user: UserInfo): EntityActionInvocationParams & { Params?: ActionParam[] } {
    return {
      EntityAction: entityAction,
      InvocationType: { Name: invocationTypeName } as EntityActionInvocationParams['InvocationType'],
      ContextUser: user,
      Params: [],
    };
  }

  /**
   * Adds the entity object to the parameters
   * @param params The parameters to add to
   * @param input The input parameters
   * @param user The authenticated user
   * @private
   */
  private async addEntityObject(
    providers: Array<ProviderInfo>,
    params: EntityActionInvocationParams,
    input: EntityActionInput,
    user: UserInfo,
    entity: EntityInfo
  ): Promise<void> {
    const md = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });

    // Create a composite key and load the entity object FOR THE CALLER: with no user the load
    // falls back to the provider's current user, which on a server is the system user (every
    // column, and none of the caller's row-level security).
    const compositeKey = this.createCompositeKey(entity, input.PrimaryKey);
    const entityObject = await md.GetEntityObject(entity.Name, user);
    if (!await entityObject.InnerLoad(compositeKey)) {
      // One message whether the record is missing or out of the caller's reach.
      throw new Error('Record not found or access denied');
    }
    params.EntityObject = entityObject;
  }

  /**
   * The entity action result as it may be sent to `user`: its parameters, which the result echoes
   * (in `Params` and in `RunParams.Params`), projected for the caller wherever their entity is known.
   * That is any entity object among them, and the parameters bound to the record's field values
   * (`'Entity Object Data'`), whose entity is the bound record's. Any other value then passes the
   * general backstop ({@link ProjectActionParamValuesForUser}), which narrows plain objects shaped
   * like a row of a field-secured entity.
   */
  private projectEntityActionResult(
    result: EntityActionResult,
    entityAction: { EntityID?: string; Params?: Array<{ ActionParamID: string; ValueType: string }> },
    entityObject: BaseEntity | undefined,
    user: UserInfo,
    providers: Array<ProviderInfo>
  ): EntityActionResult {
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true }) ?? undefined;
    const binding = this.entityObjectDataBinding(entityAction, entityObject, provider);
    const project = (params: ActionParam[]) =>
      ProjectActionParamValuesForUser(ProjectActionParamsForCaller(params, user, provider, binding), user, provider, { UnreadableEntityObjects: 'keep' });
    const projected: EntityActionResult = { ...result, Params: project(result.Params) };
    if (result.RunParams) {
      projected.RunParams = { ...result.RunParams, Params: project(result.RunParams.Params) };
    }
    return projected;
  }

  /** The action parameters bound as `'Entity Object Data'`, with the entity their values belong to. */
  private entityObjectDataBinding(
    entityAction: { EntityID?: string; Params?: Array<{ ActionParamID: string; ValueType: string }> },
    entityObject: BaseEntity | undefined,
    provider: IMetadataProvider | undefined
  ): EntityObjectDataBinding | undefined {
    const entityInfo: EntityInfo | undefined = entityObject?.EntityInfo
      ?? provider?.Entities?.find(e => UUIDsEqual(e.ID, entityAction?.EntityID));
    if (!entityInfo) {
      return undefined;
    }
    const names = new Set<string>();
    const dataParams = (entityAction?.Params ?? []).filter(eap => eap.ValueType === 'Entity Object Data');
    const actionParamsById = dataParams.length > 0 ? IndexByUUID(ActionEngineServer.Instance.ActionParams) : null;
    for (const eap of dataParams) {
      const param = actionParamsById?.Get(eap.ActionParamID);
      if (param?.Name) names.add(param.Name.trim().toLowerCase());
    }
    return names.size > 0 ? { EntityInfo: entityInfo, ParamNames: names } : undefined;
  }

  /**
   * Creates a composite key from the input
   * @param entity The entity information
   * @param primaryKey The primary key input
   * @returns The composite key
   * @private
   */
  private createCompositeKey(entity: any, primaryKey: CompositeKeyInput): CompositeKey {
    const compositeKey = new CompositeKey();
    
    for (const kvp of primaryKey.KeyValuePairs) {
      // Convert value based on the field type if necessary
      const field = entity.Fields.find(f => f.Name === kvp.Key);
      let value: any = kvp.Value;
      
      // If the field is found, try to convert to proper type
      if (field) {
        value = this.convertValueToProperType(value, field);
      }
      
      // Add to composite key
      const kvPair = new KeyValuePair();
      kvPair.FieldName = kvp.Key;
      kvPair.Value = value;
      compositeKey.KeyValuePairs.push(kvPair);
    }
    
    return compositeKey;
  }

  /**
   * Converts a value to the proper type based on the field information
   * @param value The value to convert
   * @param field The field information
   * @returns The converted value
   * @private
   */
  private convertValueToProperType(value: any, field: any): any {
    // Simple conversion, could be enhanced for other types
    if (field.Type.toLowerCase().match(/int|decimal|float|money|numeric|real/) && !isNaN(Number(value))) {
      return Number(value);
    } else if (field.Type.toLowerCase().includes('date') && !isNaN(Date.parse(value))) {
      return new Date(value);
    }
    return value;
  }

  /**
   * Adds optional parameters to the entity action parameters
   * @param params The parameters to add to
   * @param input The input parameters
   * @private
   */
  private addOptionalParams(params: EntityActionInvocationParams & { Params?: ActionParam[] }, input: EntityActionInput): void {
    // Add list ID if provided
    if (input.ListID) {
      params.ListID = input.ListID;
    }

    // Add view ID if provided
    if (input.ViewID) {
      params.ViewID = input.ViewID;
    }

    // Add additional parameters if provided
    if (input.Params && input.Params.length > 0) {
      params.Params = input.Params.map(p => this.convertParameterValue(p));
    }
  }

  /**
   * Converts a parameter value to the proper format
   * @param p The parameter to convert
   * @returns The converted parameter
   * @private
   */
  private convertParameterValue(p: ActionParamInput): any {
    let value: any = p.Value;
    
    // Try to parse JSON for complex values
    try {
      if (p.Value && (p.Type === 'object' || p.Type === 'array')) {
        value = JSON.parse(p.Value);
      }
    } catch (e) {
      // If parsing fails, keep the original value
      const error = e as Error;
      LogError(`Failed to parse parameter value as JSON: ${error.message}`);
    }
    
    return {
      Name: p.Name,
      Value: value,
      Type: 'Input' // Default to Input type since we're sending parameters
    };
  }

  /**
   * Handles errors in the entity action resolver
   * @param e The error
   * @returns An error result
   * @private
   */
  private handleError(e: unknown): ActionResultOutput {
    const error = e as Error;
    LogError(`Error in RunEntityAction resolver: ${error}`);
    return {
      Success: false,
      Message: `Error executing entity action: ${error.message}`
    };
  }
}