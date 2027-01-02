export { RunAsActionRoot } from './ActionExecutionContext';
import {
   LifecycleDispatches,
   TrustedNestedDispatches,
   SameActionProvider,
   CurrentActionPrincipal,
   CurrentActionEntity,
   RefuseAction,
   WithActionExecution,
   type ActionExecutionPolicy,
   type ActionExecutionPrincipal,
} from './ActionExecutionContext';
import { CheckActionRunAuthorization, IsOwner, type ActionRunRefusal } from '@memberjunction/actions-base';
import { ActionProgressPolicy, StartProgressDeadline } from './ObjectiveProgressPolicy';
import { BindProgressWindowParams, OpenProgressWindow, CloseProgressWindow, RunWithProgress } from './ActionProgress';
import { BaseEntitySaveQueue, LogError, LogErrorEx, LogStatus, Metadata, RunView, type RunViewParams, UserInfo, IMetadataProvider, DatabaseProviderBase, WellKnownUserSource } from "@memberjunction/core";
import { MJActionEntity, MJActionExecutionLogEntity, MJActionEntity_IRuntimeActionConfiguration, MJActionCategoryEntity, MJActionFilterEntity, MJActionLibraryEntity, MJActionParamEntity, MJActionResultCodeEntity } from "@memberjunction/core-entities";
import { BaseSingleton, EscapeSQLString, MJGlobal, MJLruCache, SafeJSONParse, UUIDsEqual } from "@memberjunction/global";
import { BaseAction, BindActionLaunchBoundary, ClearActionLaunchBoundary } from "./BaseAction";
import { BaseActionFilter } from "./BaseActionFilter";
import {
    ActionEngineBase,
    MJActionEntityExtended,
    ActionParam,
    ActionResult,
    ActionResultSimple,
    RunActionParams,
    RuntimeActionConfigurationSchema,
    RuntimeActionBridgeBuilder,
    RedactParamsToJSON,
    ProjectActionParamValuesForUser,
    EntityChangeContext,
    DidFieldChange,
    DidFieldChangeToValue,
    ActionAudienceReaders,
    AUDIENCE_UNSUPPORTED_RESULT_CODE,
    ActionClassAuthorizesCaller,
    CreateContractGovernedNamedPersonRequest,
    EnforceServerBoundHiddenScopeParams,
    RequiresReceiptOnlyChatReturn,
    ShapeActionReturnForChat,
    SubmitContractGovernedWorkflow,
    type HostGrantedWorkflowSubmissionPayload,
    type HostGrantedWorkflowSubmissionResult,
    type NamedPersonAgentRequestPayload,
    type NamedPersonAgentRequestReceipt,
    type ReceiptOnlyReturnShapingPolicy,
    type ServerBoundHiddenScopeParamDeclaration,
    type SupportsAudienceContract
} from "@memberjunction/actions-base";
import { RuntimeActionExecutor } from "@memberjunction/action-runtime";
import type { BridgeHandlerMap } from "@memberjunction/code-execution";

 

/**
 * The `Message` on a run that a filter prevented.
 *
 * Exported because it is the only thing distinguishing a prevented run from an executed one in
 * `ActionExecutionLog` — both write a row, deliberately, so an operator can see that a filter
 * refused rather than wondering why nothing happened.
 */
export const ACTION_PREVENTED_BY_FILTER_MESSAGE =
   'Filters were run and the result indicated this action should not be executed. This is a Success condition as filters returning false is not considered an error.';

/**
 * Result codes for outcomes the engine decides itself, before or around the action's own code (#4690). They are
 * plain text on `ActionExecutionLog.ResultCode`, not `MJ: Action Result Codes` rows: no action declares them, and a
 * NULL code would hide why an action did not run.
 */
export const ENGINE_RESULT_CODES = {
   /** `ValidateInputs` refused the parameters; the action did not run. */
   InputValidationFailed: 'INPUT_VALIDATION_FAILED',
   /** A filter returned false; the action did not run (a success condition). */
   PreventedByFilter: 'PREVENTED_BY_FILTER',
   /** The action exceeded its wall-clock limit (`MaxExecutionTimeMS` or the engine default). */
   Timeout: 'TIMEOUT',
   /** The caller's signal aborted the run. */
   Aborted: 'ABORTED',
} as const;

/** Why `CheckAudience` refuses every action under a malformed audience (the refusal message's closing clause). */
const MALFORMED_AUDIENCE_REASON = 'the audience naming them is malformed, so who they are cannot be checked';

/**
 * Execution context handed to an Action Filter's `Code` when the engine evaluates it inline
 * (i.e. when no {@link BaseActionFilter} subclass is registered for the filter). The code runs
 * with this object bound as `ActionFilterContext` and signals its verdict either by returning
 * a boolean or by assigning `ActionFilterContext.result`.
 */
export interface ActionFilterContext {
   /** The full parameters of the action run being gated, including Action, Params, and ContextUser. */
   params: RunActionParams;
   /** The filter row being evaluated. */
   filter: MJActionFilterEntity;
   /** Alternative verdict channel: filter code may assign true (allow) / false (prevent) here instead of returning. */
   result: boolean | null;

   /**
    * What changed about the record, when the run came from an entity lifecycle event.
    *
    * `undefined` for a run with no save behind it — a direct invocation, a View/List fan-out, an
    * agent calling the action. Filter code must therefore treat absence as "I cannot tell", which
    * the helpers below already do by returning false.
    */
   change?: EntityChangeContext;

   /** Field values as they were before the change. Empty object when there is no change context. */
   OldValues: Readonly<Record<string, unknown>>;
   /** Field values as they are now. Empty object when there is no change context. */
   NewValues: Readonly<Record<string, unknown>>;

   /**
    * `true` when the named field's value actually differs across this save.
    *
    * Bound to the run's change context so filter code reads as the question it is asking:
    * `return ActionFilterContext.DidFieldChange('Status')`. False on a create — a field that was
    * never anything else did not *change* to what it is.
    */
   DidFieldChange(fieldName: string): boolean;

   /**
    * `true` when the named field changed AND its new value equals `value`.
    *
    * The transition predicate — "when Status becomes Approved" — as opposed to the state predicate
    * "when Status is Approved", which fires on every subsequent save too. Comparison is loose across
    * the string boundary metadata forces, so `'1'`, `1` and `true` compare equal.
    */
   DidFieldChangeToValue(fieldName: string, value: unknown): boolean;
}

/**
 * Opens a provider on the host's read-only database login. Resolves null when the host has no
 * read-only login configured.
 */
export type ReadOnlyProviderFactory = () => Promise<DatabaseProviderBase | null>;

/**
 * The host's checks for SQL a caller wrote, so that an action which runs such SQL applies the same
 * rules as the host's own ad-hoc SQL API. MJServer registers one at startup.
 */
export interface AdhocSQLAuthorizer {
   /**
    * Why `contextUser` may not run `sql` on `provider`, or null when they may. The host checks the
    * SQL as it will run: one read statement, and every table it reads an entity view the user may
    * read in full.
    */
   Authorize(sql: string, provider: DatabaseProviderBase, contextUser: UserInfo): string | null;

   /** The timeout, in seconds, to run with when the caller asks for `requestedSeconds`. */
   ClampTimeoutSeconds(requestedSeconds: number | undefined): number;
}

/**
 * Base class for executing actions. This class can be sub-classed if desired if you would like to modify the logic across ALL actions. To do so, sub-class this class and use the
 * @RegisterClass decorator from the @memberjunction/global package to register your sub-class with the ClassFactory. This will cause your sub-class to be used instead of this base class when the Metadata object insantiates the ActionEngine.
 */
export class ActionEngineServer extends BaseSingleton<ActionEngineServer> {


   public static get Instance(): ActionEngineServer {
      return super.getInstance<ActionEngineServer>();
   }

   /**
    * ActionEngineServer is the server-side CAPABILITY layer (action execution, filters, logging). It
    * does NOT extend ActionEngineBase and NEVER caches its own copy of the action metadata — it would
    * otherwise be a second BaseEngine singleton issuing a duplicate RunViews batch and holding a second
    * copy of all 6 cached arrays (the "Duplicate RunView Detected" telemetry warning). Instead it
    * COMPOSES the single ActionEngineBase cache and proxies every cached collection / lookup to it,
    * exactly like {@link AIEngine} wraps AIEngineBase. {@link Config} delegates to the base so there is
    * one cache, loaded once, shared by every consumer (and reused by AIEngine.RefreshActions via the
    * BaseEngineRegistry).
    */
   private get base(): ActionEngineBase {
      return ActionEngineBase.Instance;
   }

   /**
    * Server-side context user for action execution and log stamping. Held HERE (not borrowed from the
    * base) and captured on Config(), mirroring AIEngine which keeps its own _contextUser distinct from
    * the shared base cache. Falls back to the base's context user when not explicitly set.
    */
   private _contextUser?: UserInfo;

   /**
    * Ensures the single ActionEngineBase metadata cache is loaded. Delegates entirely to the base —
    * ActionEngineServer holds no metadata of its own.
    *
    * Delegates to `this.base.Config()` first so `BaseEngine.ResolveContextUser()` resolves and locks
    * the server's system user on database providers; a subsequent per-request `Config(false, uiUser)`
    * (for example from `BaseAgent` running an action for a non-Owner UI caller) must never downgrade
    * `this._contextUser` and break `StartActionLog` writes to `MJ: Action Execution Logs`.
    */
   public async Config(forceRefresh: boolean = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
      await this.base.Config(forceRefresh, contextUser, provider);
      if (this.base.ContextUser) {
         this._contextUser = this.base.ContextUser;
      } else if (contextUser && !this._contextUser) {
         this._contextUser = contextUser;
      }
   }

   /** True once the underlying ActionEngineBase cache has loaded. */
   public get Loaded(): boolean { return this.base.Loaded; }

   public get ContextUser(): UserInfo { return (this._contextUser ?? this.base.ContextUser) as UserInfo; }
   public set ContextUser(value: UserInfo) { this._contextUser = value; }

   // No initializer, so running the constructor again on the live singleton keeps the registration.
   private _readOnlyProviderFactory?: ReadOnlyProviderFactory;

   /**
    * Registers how the host opens a provider on its read-only database login. MJServer registers one
    * at startup. A second registration through this setter throws; code running inside the server
    * process can still replace it.
    * @throws Error when a factory is already registered
    */
   public SetReadOnlyProviderFactory(factory: ReadOnlyProviderFactory): void {
      if (this._readOnlyProviderFactory) {
         throw new Error('A read-only provider factory is already registered with the action engine; a second registration is not allowed.');
      }
      this._readOnlyProviderFactory = factory;
   }

   /**
    * A provider on the host's read-only database login, for actions that run caller-supplied SQL.
    * Such actions run only here and never fall back to the read-write provider, so they refuse when
    * this resolves null: no factory registered, or no read-only login configured.
    */
   public async GetReadOnlyProvider(): Promise<DatabaseProviderBase | null> {
      return this._readOnlyProviderFactory ? await this._readOnlyProviderFactory() : null;
   }

   // No initializer, so running the constructor again on the live singleton keeps the registration.
   private _adhocSQLAuthorizer?: AdhocSQLAuthorizer;

   /**
    * Registers the host's checks for SQL a caller wrote. MJServer registers one at startup. A second
    * registration through this setter throws; code running inside the server process can still
    * replace it.
    * @throws Error when an authorizer is already registered
    */
   public SetAdhocSQLAuthorizer(authorizer: AdhocSQLAuthorizer): void {
      if (this._adhocSQLAuthorizer) {
         throw new Error('An ad-hoc SQL authorizer is already registered with the action engine; a second registration is not allowed.');
      }
      this._adhocSQLAuthorizer = authorizer;
   }

   /**
    * The host's checks for SQL a caller wrote. Actions that run such SQL refuse when this is null.
    */
   public get AdhocSQLAuthorizer(): AdhocSQLAuthorizer | null {
      return this._adhocSQLAuthorizer ?? null;
   }

   /**
    * True when the class that runs `action` declares {@link BaseAction.AuthorizesCaller} itself. The
    * class is resolved the way {@link RunClassBasedAction} resolves it. A subclass that overrides a
    * marked action does not inherit the marker. A Runtime action, or one with no registered class,
    * does not authorize its caller.
    */
   public ActionAuthorizesCaller(action: MJActionEntity): boolean {
      return ActionClassAuthorizesCaller(action, BaseAction);
   }

   // ── Proxied cached collections (single source of truth: ActionEngineBase.Instance) ──
   public get Actions(): MJActionEntityExtended[] { return this.base.Actions; }
   public get ActionCategories(): MJActionCategoryEntity[] { return this.base.ActionCategories; }
   public get ActionParams(): MJActionParamEntity[] { return this.base.ActionParams; }
   public get ActionFilters(): MJActionFilterEntity[] { return this.base.ActionFilters; }
   public get ActionResultCodes(): MJActionResultCodeEntity[] { return this.base.ActionResultCodes; }
   public get ActionLibraries(): MJActionLibraryEntity[] { return this.base.ActionLibraries; }
   public get CoreActions(): MJActionEntityExtended[] { return this.base.CoreActions; }
   public get NonCoreActions(): MJActionEntityExtended[] { return this.base.NonCoreActions; }
   public get CoreActionsRootCategoryID(): string { return this.base.CoreActionsRootCategoryID; }

   // ── Proxied lookups ──
   public IsChildCategoryOf(categoryId: string, parentCategoryId: string): boolean { return this.base.IsChildCategoryOf(categoryId, parentCategoryId); }
   public IsCoreAction(action: MJActionEntityExtended): boolean { return this.base.IsCoreAction(action); }
   public IsCoreActionCategory(categoryId: string): boolean { return this.base.IsCoreActionCategory(categoryId); }
   public GetActionByName(actionName: string): MJActionEntityExtended | undefined { return this.base.GetActionByName(actionName); }

   /**
    * Fire-and-forget queue for action-execution-log writes. Action-execution logging is observability —
    * the action's result is returned regardless of whether the log row persists — so both the INSERT
    * ('started') and the UPDATE ('ended') run off the DB round-trip critical path. `result.LogEntry.ID`
    * is valid immediately because `NewRecord()` client-generates the uniqueidentifier PK.
    *
    * The queue keys by the log entity instance, so {@link EndActionLog}'s 'ended' UPDATE chains after that
    * row's 'started' INSERT and applies its mutation *inside* the post-INSERT task — the UPDATE can never
    * race the INSERT's reload (the "stuck at EndedAt=NULL / shows Running forever" bug is structurally
    * impossible). The queue is self-bounding (in-flight tasks only), so it needs no flush on this
    * long-lived singleton.
    *
    * `detachFromTransaction`: nothing awaits these saves inside a transaction today, so a log row written
    * from inside a save's transaction (a durable submission) would otherwise reach SQL behind its COMMIT
    * and be lost (#6251 EA6). Detaching is safe here because every FK on the row points at metadata
    * (Action, User, Entity Action, Entity Action Invocation Type, Entity), never at a row the open
    * transaction created.
    *
    * The one way to wait on these saves is `result.LogEntryPersisted`, which RecordSetProcessor awaits
    * outside any transaction. Awaiting it inside a transaction that changed one of those metadata rows
    * would wait on itself: the detached INSERT blocks on that row's lock until the COMMIT, and the COMMIT
    * waits for the INSERT.
    */
   private readonly _logQueue = new BaseEntitySaveQueue({ saveReturnMode: 'datestamps_only', detachFromTransaction: true });
   /** Per-run cache of resolved BaseAction instances so CheckAudience, ValidateInputs, and RunClassBasedAction share one instance. */
   private readonly _actionInstanceCache = new WeakMap<RunActionParams, BaseAction | null>();
   /** Maps a per-driver shallow execution copy (`driverParams`) back to its owning `params` key so instance caching stays single-shot (Astra R14-H10). */
   private readonly _driverParamsOwner = new WeakMap<RunActionParams, RunActionParams>();
   /** Per-run cache of provider-scoped `MJ: Action Params` definitions for secondary-provider log redaction (Astra R9-H3). */
   private readonly _resolvedParamDefsCache = new WeakMap<RunActionParams, { readonly Resolved: boolean; readonly Defs: MJActionParamEntity[] }>();
   /**
    * Per-run chained AbortSignal + dispatch tracker shared between RunActionWithTimeout and InternalRunAction
    * without altering InternalRunAction's protected 2-argument signature (Astra R13-H11).
    */
   private readonly _activeExecutionContexts = new WeakMap<RunActionParams, { readonly Signal: AbortSignal; readonly ExecState: { Dispatched: boolean } }>();

   /**
    * Engine-default timeout applied to any action whose
    * `MaxExecutionTimeMS` is NULL. Intentionally generous (2 hours) because
    * some integration actions do legitimately long sync work; per-action
    * overrides should be used to tighten this for anything agent-facing.
    * Sub-classes can override to globally change the default.
    */
   protected get DefaultActionTimeoutMS(): number {
      return 2 * 60 * 60 * 1000;
   }

   public async RunAction(params: RunActionParams): Promise<ActionResult> {
      const agentDispatch = this.agentDispatches.get(params);
      this.agentDispatches.delete(params);
      return this.dispatch(
         params,
         agentDispatch?.AgentID,
         LifecycleDispatches.delete(params),
         TrustedNestedDispatches.delete(params),
         agentDispatch?.RuntimeAdded === true
      );
   }

   /**
    * Server-only helper for an action (or trusted server bridge) that invokes a fixed inner helper
    * action as part of an already-authorized outer action under the same principal and provider.
    * Outside an active outer action, behaves identically to {@link RunAction} and requires full
    * authorization.
    */
   public async RunNestedAction(params: RunActionParams): Promise<ActionResult> {
      if (CurrentActionPrincipal()) {
         TrustedNestedDispatches.add(params);
      }
      try {
         return await this.RunAction(params);
      } finally {
         TrustedNestedDispatches.delete(params);
      }
   }

   /** Only server agent runners supply the binding. The host policy verifies it independently. */
   public async RunAgentAction(params: RunActionParams, agentID: string, runtimeAdded = false): Promise<ActionResult> {
      this.agentDispatches.set(params, { AgentID: agentID, RuntimeAdded: runtimeAdded });
      try {
         return await this.RunAction(params);
      } finally {
         this.agentDispatches.delete(params);
      }
   }

   private async metadataReadUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
      try {
         const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
         if (systemUser) return systemUser;
      } catch {
         // Unit tests without a live user cache fall back to the engine or caller user.
      }
      return this.ContextUser ?? fallback;
   }

   private readonly agentDispatches = new WeakMap<RunActionParams, { readonly AgentID: string; readonly RuntimeAdded?: boolean }>();
   private executionPolicy: ActionExecutionPolicy = {
      Check: async ({ ActionID, Principal }) =>
         CheckActionRunAuthorization([ActionID], Principal.User, Principal.Provider, await this.metadataReadUser(Principal.Provider, Principal.User))
   };

   public SetExecutionPolicy(policy: ActionExecutionPolicy): void {
      this.executionPolicy = policy;
   }

   public async CheckRunAuthorization(action: MJActionEntity, principal: ActionExecutionPrincipal): Promise<ActionRunRefusal | null> {
      if (action?.Status !== 'Active') return RefuseAction(action?.ID);
      return WithActionExecution(principal, this.executionPolicy, context => context.Authorize(action.ID));
   }

   private async dispatch(params: RunActionParams, agentID?: string, lifecycle = false, trustedNested = false, runtimeAdded = false): Promise<ActionResult> {
      if (!params.Action || params.Action.Status !== 'Active') {
         const actionName = params.Action?.Name ?? 'unknown';
         const statusLabel = params.Action?.Status ?? 'missing';
         const msg = `Action '${actionName}' is not Active (Status: '${statusLabel}').`;
         LogErrorEx({
            message: `ActionEngineServer.RunAction refused execution: ${msg}`,
            severity: 'warning',
            category: 'ActionEngine',
         });
         return {
            Success: false,
            Message: msg,
            ResultCode: 'ACTION_NOT_ACTIVE',
            PreDispatchAborted: true,
            LogEntry: null,
            Params: params.Params,
            RunParams: params
         };
      }
      const user = params.ContextUser;
      const signal = params.AbortSignal;
      const parent = CurrentActionPrincipal();
      const parentAction = CurrentActionEntity();
      const provider = params.Provider ?? parent?.Provider ?? Metadata.Provider; // global-provider-ok: default for standalone server calls
      const id = params.Action.ID;
      const refused = (): ActionResult => ({
         Success: false, ResultCode: 'ACTION_NOT_AUTHORIZED', PreDispatchAborted: true,
         Message: RefuseAction(id).Reason, LogEntry: null, Params: [],
         RunParams: { Action: params.Action, ContextUser: user, Params: [], Filters: [] }
      });
      if (!user?.ID || !provider || !id) return refused();
      const principal = { User: user, Provider: provider };
      const sameParentPrincipal = !!parent && SameActionProvider(parent.Provider, provider) && UUIDsEqual(parent.User.ID, user.ID);
      if (parent && !sameParentPrincipal) return refused();
      const action = await this.resolveExecutionAction(params.Action, principal);
      if (!action || action.Status !== 'Active') return refused();
      // Automatic bindings are authorized at write time. Fixed server-declared nested helpers and
      // schema-declared child->parent wrappers inherit the already-authorized outer action's grant
      // for the same user and provider; caller-chosen nested actions still run the host policy.
      const isDeclaredParentWrapper = sameParentPrincipal && !!parentAction?.ParentID && UUIDsEqual(parentAction.ParentID, action.ID);
      const inheritOuterGrant = lifecycle || (sameParentPrincipal && (trustedNested || isDeclaredParentWrapper));
      const policy = inheritOuterGrant ? { Check: async () => null } : this.executionPolicy;
      return WithActionExecution(principal, policy, async context => {
         const refusal = await context.Authorize(id);
         if (signal?.aborted) {
            return { ...refused(), ResultCode: ENGINE_RESULT_CODES.Aborted,
               Message: typeof signal.reason === 'string' ? signal.reason : 'Action was aborted before dispatch.' };
         }
         if (refusal || !UUIDsEqual(action.ID, id) || action.Status !== 'Active') return refused();
         return this.runAuthorized({ ...params, Action: action, ContextUser: user, Provider: provider, AbortSignal: signal });
      }, agentID, signal, action, runtimeAdded);
   }

   private async resolveExecutionAction(candidate: MJActionEntity, principal: ActionExecutionPrincipal): Promise<MJActionEntity | null> {
      const id = candidate.ID;
      try {
         if (this.isBaseEngineBoundToProvider(principal.Provider)) {
            const cached = this.Actions.find(a => UUIDsEqual(a.ID, id));
            if (cached) return cached;
         }
         const readUser = await this.metadataReadUser(principal.Provider, principal.User);
         const action = await principal.Provider.GetEntityObject<MJActionEntity>('MJ: Actions', readUser);
         if (await action.Load(id) && UUIDsEqual(action.ID, id)) {
            return action;
         }
         return IsOwner(principal.User) && candidate.Status === 'Active' ? candidate : null;
      } catch {
         return null;
      }
   }

   private async runAuthorized(params: RunActionParams): Promise<ActionResult> {
      try {
         const buildPreDispatchAbortResult = (): ActionResult => ({
            Success: false,
            Message:
               typeof params.AbortSignal?.reason === 'string'
                  ? params.AbortSignal.reason
                  : `Action '${params.Action.Name}' was aborted before dispatch`,
            ResultCode: ENGINE_RESULT_CODES.Aborted,
            PreDispatchAborted: true,
            LogEntry: null,
            Params: params.Params,
            RunParams: params,
            Result: undefined
         });
         if (params.AbortSignal?.aborted) {
            return buildPreDispatchAbortResult();
         }
         // An audience the run cannot honour refuses it before anything else — no validation, no filters, no log
         // row: the action never runs. Otherwise the audience is normalized for the action (see CheckAudience).
         const audienceRefusal = this.CheckAudience(params);
         if (audienceRefusal) {
            audienceRefusal.PreDispatchAborted = true;
            return audienceRefusal;
         }
         const scopeRefusal = this.EnforceServerBoundScope(params);
         if (scopeRefusal) {
            scopeRefusal.PreDispatchAborted = true;
            return scopeRefusal;
         }
         // Resolve provider-scoped ActionParam definitions BEFORE snapshotting inputs when running
         // against a secondary database provider whose redaction rules may differ from ActionEngineBase.Instance (Astra R9-H3).
         await this.ResolveProviderScopedParamDefinitions(params);
         if (params.AbortSignal?.aborted) {
            return buildPreDispatchAbortResult();
         }
         // Snapshot the inputs BEFORE anything can run — see SnapshotInputParams. Threaded down every
         // path (validation failure, filter refusal, timeout, normal run) so all four write the same
         // as-called values into ActionExecutionLog.Params.
         const inputSnapshot = this.SnapshotInputParams(params);
         const validInputs: boolean = await this.ValidateInputs(params);
         if (params.AbortSignal?.aborted) {
            return buildPreDispatchAbortResult();
         }
         if(!validInputs){
            const result: ActionResult = {
               Success: false,
               Message: "Input validation failed. This is a failure condition.",
               ResultCode: ENGINE_RESULT_CODES.InputValidationFailed,
               PreDispatchAborted: true,
               LogEntry: null,
               Params: params.Params,
               RunParams: params
            };

            if(this.ShouldLogOutcome(params, result)){
               result.LogEntry = await this.StartAndEndActionLog(params, result, inputSnapshot);
            }

            return result;
         }

         const filtersPassed: boolean = await this.RunFilters(params);
         if (params.AbortSignal?.aborted) {
            return buildPreDispatchAbortResult();
         }
         if(!filtersPassed){
            // filters indicated we should NOT run this action
            const result: ActionResult = {
               Success: true,
               Message: ACTION_PREVENTED_BY_FILTER_MESSAGE,
               ResultCode: ENGINE_RESULT_CODES.PreventedByFilter,
               LogEntry: null, // initially null
               Params: params.Params,
               RunParams: params
            };

            if(this.ShouldLogOutcome(params, result)){
               result.LogEntry = await this.StartAndEndActionLog(params, result, inputSnapshot);
            }

            // RETURNING here is the entire point of a filter. Without it this block logged a refusal
            // and then fell through to run the action anyway — so every filter recorded that it had
            // prevented something while preventing nothing. The refusal row made it look like the
            // mechanism worked, which is why it survived: the observable said "prevented" and the side
            // effect happened regardless.
            return result;
         }

         return await this.RunActionWithTimeout(params, inputSnapshot);
      } finally {
         this._actionInstanceCache.delete(params);
         this._resolvedParamDefsCache.delete(params);
      }
   }

   /**
    * Wraps `InternalRunAction()` with a timeout. Only a registered class reporting a new
    * verified milestone can renew the inherited default. Explicit limits remain absolute.
    * (`Action.MaxExecutionTimeMS`, falling back to `DefaultActionTimeoutMS`)
    * and an `AbortSignal` passed to the action via `params.AbortSignal`.
    *
    * Enforcement is cooperative: when the timeout fires we set an abort on
    * the signal so in-flight `fetch`/`setTimeout`/custom polling logic can
    * short-circuit, and we race the action against a rejection that surfaces
    * a `TIMEOUT` result. If the caller already supplied an `AbortSignal`
    * (e.g. when being run from a Runtime-action bridge that has its own
    * abort), we chain to it so either source can trigger cancellation.
    */
   protected async RunActionWithTimeout(params: RunActionParams, inputSnapshot?: string): Promise<ActionResult> {
      const inherited = params.Action.MaxExecutionTimeMS == null && params.Action.Type === 'Custom';
      const policy = inherited ? ActionProgressPolicy(params.Action.ID) : undefined;
      const actionTimeoutMS = params.Action.MaxExecutionTimeMS ?? policy?.InactivityTimeoutMs ?? this.DefaultActionTimeoutMS;

      // Chain with any upstream AbortSignal (e.g. Runtime-action bridge).
      const controller = new AbortController();
      const externalSignal = params.AbortSignal;
      const relayExternalAbort = () => {
         if (!controller.signal.aborted) {
            controller.abort(externalSignal?.reason ?? 'upstream abort');
         }
      };
      if (externalSignal) {
         if (externalSignal.aborted) {
            relayExternalAbort();
         } else {
            externalSignal.addEventListener('abort', relayExternalAbort, { once: true });
         }
      }

      // Wall-clock timeout. Remembered so the result can say TIMEOUT rather than ABORTED.
      let timedOut = false;
      const onTimeout = () => {
         if (!controller.signal.aborted) {
            timedOut = true;
            const clock = policy ? 'the verified progress inactivity window'
               : params.Action.MaxExecutionTimeMS == null ? 'the default action timeout' : 'MaxExecutionTimeMS';
            controller.abort(`Action '${params.Action.Name}' exceeded ${clock} (${deadline.Duration()}ms)`);
         }
      };
      const deadline = StartProgressDeadline(actionTimeoutMS, onTimeout);
      if (policy) OpenProgressWindow(controller.signal, params, deadline);

      // Assign the chained signal onto params so BaseAction subclasses can poll it.
      const previousSignal = params.AbortSignal;
      params.AbortSignal = controller.signal;

      let rejectOnAbort: (() => void) | undefined;
      const execState = { Dispatched: false };
      const runCtx = { Signal: controller.signal, ExecState: execState };
      this._activeExecutionContexts.set(params, runCtx);
      try {
         const timeoutPromise = new Promise<ActionResult>((_resolve, reject) => {
            rejectOnAbort = () => reject(new Error(String(controller.signal.reason ?? 'aborted')));
            controller.signal.addEventListener('abort', rejectOnAbort, { once: true });
         });

         try {
            if (controller.signal.aborted) throw new Error('Upstream abort');
            return await Promise.race([
               this.InternalRunAction(params, inputSnapshot),
               timeoutPromise
            ]);
         } catch (err) {
            // Timeout or upstream abort. `Result` is left undefined (no action declares these codes as
            // metadata rows); `ResultCode` carries TIMEOUT or ABORTED as text so the log row says why (#4690).
            if (controller.signal.aborted) {
               const message =
                  typeof controller.signal.reason === 'string'
                     ? controller.signal.reason
                     : `Action '${params.Action.Name}' was aborted`;
               const timeoutResult: ActionResult = {
                  Success: false,
                  Message: message,
                  ResultCode: timedOut ? ENGINE_RESULT_CODES.Timeout : ENGINE_RESULT_CODES.Aborted,
                  PreDispatchAborted: !execState.Dispatched,
                  LogEntry: null,
                  Params: params.Params,
                  RunParams: params,
                  Result: undefined
               };
               if (this.ShouldLogOutcome(params, timeoutResult)) {
                  timeoutResult.LogEntry = await this.StartAndEndActionLog(params, timeoutResult, inputSnapshot);
               }
               return timeoutResult;
            }
            // Real runtime error unrelated to abort — rethrow so upstream handling catches it.
            throw err;
         }
      } finally {
         if (this._activeExecutionContexts.get(params) === runCtx) {
            this._activeExecutionContexts.delete(params);
         }
         if (rejectOnAbort) controller.signal.removeEventListener('abort', rejectOnAbort);
         CloseProgressWindow(controller.signal);
         deadline.Stop();
         if (externalSignal) {
            externalSignal.removeEventListener('abort', relayExternalAbort);
         }
         // Restore whatever AbortSignal the caller had in place so we don't leak our own.
         params.AbortSignal = previousSignal;
      }
   }
   

   protected GetActionParamsForAction(action: MJActionEntityExtended): ActionParam[] {
      const params: ActionParam[] = action.Params.Items.map((param: MJActionParamEntity) => {
         let value: any = null;
         switch (param.ValueType) {
            case 'Scalar':
               value = param.DefaultValue;
               break;
            case 'Simple Object':
               const jsonValue = SafeJSONParse(param.DefaultValue);
               if (jsonValue){
                  value = jsonValue;
               }
               else{
                  value = param.DefaultValue;
               }
               break;
            case 'BaseEntity Sub-Class':
            case 'Other':
               value = param.DefaultValue;
               break;
            default:
               LogError(`Unknown ValueType ${param.ValueType} for param ${param.Name} in action ${action.Name}`);
               value = param.DefaultValue;
               break;

         }

         return {
            Name: param.Name,
            Type: param.Type,
            Value: value
         };
      });

      return params;
   }

   /**
    * This method handles input validation. Subclasses can override this method to provide custom input validation.
    */
   protected async ValidateInputs(params: RunActionParams): Promise<boolean> {
      return true;
   }

   /**
    * This method runs any filters for the action. Subclasses can override this method to provide custom filter logic.
    */
   protected async RunFilters(params: RunActionParams): Promise<boolean> {
      if (params.Filters) {
         for (let filter of params.Filters) {
            if (!await this.RunSingleFilter(params, filter)) {
               return false;
            }
         }
      }
      return true; // if we get here we either had no filters or passed them all
   }

   /**
    * Bounded cache of compiled filter functions. Keyed by filter ID + row version so an edited
    * filter's Code is recompiled on next use instead of serving the stale compilation.
    */
   private _filterCache = new MJLruCache<string, (context: ActionFilterContext) => Promise<unknown>>({ maxSize: 1000 });

   /**
    * Runs a single Action Filter and returns whether the action should proceed.
    *
    * Resolution order:
    * 1. A {@link BaseActionFilter} subclass registered with the ClassFactory under the filter's ID
    *    (the CodeGen / custom-subclass pattern documented on BaseActionFilter) wins when present.
    * 2. Otherwise the filter's `Code` column — JavaScript that evaluates to true (allow) or
    *    false (prevent), per the column contract — is compiled once per filter row version and
    *    executed with an {@link ActionFilterContext} argument. The code may `return` its verdict
    *    or assign `ActionFilterContext.result`.
    *
    * Failure semantics are FAIL-CLOSED: a filter that throws, yields a non-boolean, or has no
    * evaluable logic prevents the action and logs the reason. A broken gate must not silently
    * allow execution — silently allowing everything is precisely the pre-fix bug this replaces.
    *
    * Subclasses can still override this method entirely to provide custom filter logic.
    */
   protected async RunSingleFilter(params: RunActionParams, filter: MJActionFilterEntity): Promise<boolean> {
      try {
         const registered = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseActionFilter, filter.ID);
         if (registered && registered.length > 0) {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseActionFilter>(BaseActionFilter, filter.ID);
            if (instance) {
               return await instance.Run(params, filter) === true;
            }
         }

         const code = filter.Code?.trim();
         if (!code) {
            LogError(`Action Filter ${filter.ID} has no Code and no registered BaseActionFilter subclass — failing closed, action prevented.`);
            return false;
         }

         const cacheKey = `${filter.ID}:${filter.__mj_UpdatedAt instanceof Date ? filter.__mj_UpdatedAt.getTime() : ''}`;
         let filterFunction = this._filterCache.Get(cacheKey);
         if (!filterFunction) {
            filterFunction = new Function('ActionFilterContext', `
               return (async () => {
                  ${code}
               })();
            `) as (context: ActionFilterContext) => Promise<unknown>;
            this._filterCache.Set(cacheKey, filterFunction);
         }

         const change = params.EntityChange;
         const context: ActionFilterContext = {
            params,
            filter,
            result: null,
            change,
            OldValues: change?.OldValues ?? {},
            NewValues: change?.NewValues ?? {},
            DidFieldChange: (fieldName) => DidFieldChange(change, fieldName),
            DidFieldChangeToValue: (fieldName, value) => DidFieldChangeToValue(change, fieldName, value),
         };
         const returned = await filterFunction(context);
         const verdict = returned ?? context.result;
         if (typeof verdict !== 'boolean') {
            LogError(`Action Filter ${filter.ID} evaluated to a non-boolean verdict (${String(verdict)}) — failing closed, action prevented.`);
            return false;
         }
         return verdict;
      }
      catch (e) {
         LogErrorEx({
            message: `Action Filter ${filter.ID} threw during evaluation — failing closed, action prevented.`,
            error: e instanceof Error ? e : new Error(String(e))
         });
         return false;
      }
   }

   protected async InternalRunAction(
      params: RunActionParams,
      inputSnapshot?: string
   ): Promise<ActionResult> {
      // Astra R13-H11: Capture the chained timeout+caller signal synchronously before the first
      // await so it survives RunActionWithTimeout's finally cleanup, and recheck before every
      // awaited boundary so a cancelled or timed-out run NEVER invokes DeferExecution or the driver.
      const runCtx = this._activeExecutionContexts.get(params);
      const effectiveSignal = runCtx?.Signal ?? params.AbortSignal;
      const execState = runCtx?.ExecState;
      const isAborted = (): boolean => Boolean(effectiveSignal?.aborted || params.AbortSignal?.aborted);
      const makePreDispatchAbort = (): ActionResult => ({
         RunParams: params,
         Success: false,
         ResultCode: ENGINE_RESULT_CODES.Aborted,
         PreDispatchAborted: true,
         Message:
            typeof effectiveSignal?.reason === 'string'
               ? effectiveSignal.reason
               : `Action '${params.Action.Name}' was aborted before dispatch`,
         LogEntry: undefined,
         Params: params.Params,
         Result: undefined
      });
      if (isAborted()) {
         return makePreDispatchAbort();
      }
      const loggingMode = this.ResolveLoggingMode(params);
      let logEntry: MJActionExecutionLogEntity | undefined;
      if(!params.SkipActionLog && loggingMode !== 'None'){
         // Under 'FailuresOnly' the row is built but the 'started' INSERT is withheld: if the run
         // succeeds nothing is ever written, and if it fails EndActionLog's force-persist inserts it.
         logEntry = await this.StartActionLog(params, loggingMode === 'All', inputSnapshot);
         if (isAborted()) {
            return makePreDispatchAbort();
         }
         if (loggingMode === 'All') {
            params.ActionExecutionLogID = logEntry.ID;
            const queuedLogEntry = logEntry;
            params.AwaitActionExecutionLog = async (): Promise<string | null> => {
               await this._logQueue.Settled(queuedLogEntry);
               return queuedLogEntry.IsSaved && queuedLogEntry.LatestResult?.Success !== false
                  ? queuedLogEntry.ID
                  : null;
            };
         } else {
            params.AwaitActionExecutionLog = async (): Promise<string | null> => null;
         }
      }

      try {
         // Branch by Action.Type. Runtime actions go through the sandboxed
         // RuntimeActionExecutor; Custom / Generated (and legacy rows where
         // Type may be null) flow through the existing ClassFactory path.
         // A deferral takes the place of execution, never of the gates above it — validation and
         // filters have already run by the time control reaches here. A deferral that returns null
         // declined, so the action runs normally.
         if (isAborted()) {
            return makePreDispatchAbort();
         }
         // Astra R14-H10: Give the driver / deferral its own shallow execution copy whose
         // AbortSignal stays permanently bound to controller.signal for its full lifetime, even
         // after RunActionWithTimeout's finally restores caller params.AbortSignal on timeout.
         const driverParams: RunActionParams = effectiveSignal
            ? { ...params, AbortSignal: effectiveSignal }
            : params;
         if (driverParams !== params) {
            this._driverParamsOwner.set(driverParams, params);
            if (effectiveSignal) {
               BindProgressWindowParams(effectiveSignal, params, driverParams);
            }
         }
         let deferred: ActionResultSimple | null = null;
         if (params.DeferExecution) {
            if (execState) execState.Dispatched = true;
            deferred = await params.DeferExecution(driverParams);
         }
         if (deferred === null && isAborted()) {
            return makePreDispatchAbort();
         }
         let rawSimpleResult: ActionResultSimple;
         if (deferred !== null) {
            rawSimpleResult = deferred;
         } else if (params.Action.Type === 'Runtime') {
            if (execState) execState.Dispatched = true;
            rawSimpleResult = await this.RunRuntimeAction(driverParams);
         } else {
            const actionInstance = this.GetOrCreateActionInstance(driverParams);
            if (actionInstance?.DeclaresExplicitLaunchBoundary) {
               // Astra R15-M24: Keep execState.Dispatched=false during pre-launch resolution until
               // the trusted wrapper action calls MarkLaunchStarted() right before launching effects.
               if (execState) {
                  BindActionLaunchBoundary(driverParams, () => {
                     execState.Dispatched = true;
                  });
               }
               try {
                  rawSimpleResult = await this.RunClassBasedAction(driverParams);
               } finally {
                  ClearActionLaunchBoundary(driverParams);
               }
            } else {
               if (execState) execState.Dispatched = true;
               rawSimpleResult = await this.RunClassBasedAction(driverParams);
            }
         }
         const simpleResult = this.ApplyReceiptOnlyChatReturnShaping(params, rawSimpleResult);

         const resultCodeEntity: MJActionResultCodeEntity | undefined =
            typeof this.base?.GetResultCode === 'function' && this.ActionResultCodes === this.base.ActionResultCodes
               ? this.base.GetResultCode(params.Action.ID, simpleResult.ResultCode)
               : this.ActionResultCodes.find(r => UUIDsEqual(r.ActionID, params.Action.ID) &&
                                                  r.ResultCode.trim().toLowerCase() === simpleResult.ResultCode.trim().toLowerCase());
         const trustedPreDispatchAborted =
            !simpleResult.Success && simpleResult.PreDispatchAborted === true && !execState?.Dispatched;
         const result: ActionResult = {
            RunParams: params,
            Success: simpleResult.Success,
            ResultCode: simpleResult.ResultCode,
            ...(trustedPreDispatchAborted ? { PreDispatchAborted: true } : {}),
            Message: simpleResult.Message,
            AIDirectives: simpleResult.AIDirectives,
            ErrorRecovery: simpleResult.ErrorRecovery,
            ...(simpleResult.ChatReceipt ? { ChatReceipt: simpleResult.ChatReceipt } : {}),
            // Only compiled action drivers can attest to runs they started. Neither a runtime
            // action's JSON nor a deferral receipt is authorization to link a prompt run.
            ...(deferred === null && params.Action.Type !== 'Runtime' && rawSimpleResult.PromptRuns?.length
               ? { PromptRuns: rawSimpleResult.PromptRuns } : {}),
            LogEntry: logEntry,
            Params: simpleResult.Params || params.Params,
            Result: resultCodeEntity
         };

         if(logEntry && this.ShouldLogOutcome(params, result)){
            await this.EndActionLog(logEntry, params, result);
         }
         else if (logEntry) {
            // 'FailuresOnly' + success: the row was never inserted, so drop it rather than return a
            // LogEntry pointing at a row that does not exist.
            result.LogEntry = undefined;
         }

         return result;
      }
      catch (e) {
         // if we get here, something went wrong in the action code.
         // NOTE: LogError's 2nd positional arg is `logToFileName`, NOT the error —
         // passing the error there silently swallows it. Use LogErrorEx so the
         // real message + stack trace actually print to the console.
         LogErrorEx({ message: `Error running action ${params.Action.Name}`, error: e instanceof Error ? e : new Error(String(e)) });
         const result: ActionResult = {
            RunParams: params,
            Success: false,
            Message: `Error running action ${params.Action.Name}: ${e instanceof Error ? e.message : String(e)}`,
            LogEntry: logEntry,
            Params: params.Params,
            Result: undefined
         };

         if(logEntry){
            // An exception is always a failure, so every logging mode except 'None' records it —
            // and 'None' never produced a logEntry in the first place.
            await this.EndActionLog(logEntry, params, result);
         }

         return result;
      }
   }

   /**
    * Resolves and runs a Custom / Generated action via the ClassFactory.
    * This is the pre-existing path — factored out of `InternalRunAction` so
    * the Type dispatch is readable.
    */
   protected async RunClassBasedAction(params: RunActionParams): Promise<ActionResultSimple> {
      const action = this.GetOrCreateActionInstance(params);
      if (!action) {
         throw new Error(`Could not find a class for action ${params.Action.Name}.`);
      }
      return await RunWithProgress(action, params);
   }

   /**
    * Returns the memoized `BaseAction` instance for `params` (or creates it once via `CreateActionInstance`),
    * avoiding duplicate `ClassFactory.CreateInstance` calls across `CheckAudience`, `ValidateInputs`, and `RunClassBasedAction`.
    */
   protected GetOrCreateActionInstance(params: RunActionParams): BaseAction | null {
      const cacheKey = this._driverParamsOwner.get(params) ?? params;
      if (this._actionInstanceCache.has(cacheKey)) {
         return this._actionInstanceCache.get(cacheKey) ?? null;
      }
      const instance = this.CreateActionInstance(params);
      this._actionInstanceCache.set(cacheKey, instance);
      return instance;
   }

   /**
    * The registered class for a Custom / Generated action — keyed by its `DriverClass`, else its `Name` — or
    * null when nothing more specific than `BaseAction` is registered.
    */
   protected CreateActionInstance(params: RunActionParams): BaseAction | null {
      const action = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
         BaseAction,
         params.Action.DriverClass || params.Action.Name,
         params.ContextUser
      );
      return action && action.constructor !== BaseAction ? action : null;
   }

   /**
    * The audience gate ({@link RunActionParams.Audience}): the refusal when the audience adds a reader beyond
    * the caller and this run cannot honour it, else null — after normalizing the audience to the distinct
    * readers beyond the caller, or clearing it when it adds nobody, so the action sees exactly the people to check.
    *
    * Refused, for EVERY action, under a malformed audience (`Readers` not an array, a reader that is not an object
    * or has no `ID` — see {@link ActionAudienceReaders}): who the readers are cannot be checked, so no action may run
    * as if there were none, nor pass it on to one that would take it as no audience. Refused under a well-formed
    * audience that adds a reader: an action whose class does not declare `BaseAction.SupportsAudience`, or has no
    * registered class; a runtime-defined action, whose code cannot declare support; and any deferred run, which
    * hands the work to a path that executes it later, outside this gate. The refusal carries
    * {@link AUDIENCE_UNSUPPORTED_RESULT_CODE} and writes no execution log row, since nothing ran. Protected so a
    * host can change the rule.
    */
   protected CheckAudience(params: RunActionParams): ActionResult | null {
      const readers = ActionAudienceReaders(params.Audience, params.ContextUser);
      if (readers !== null && readers.length === 0) {
         params.Audience = undefined;
         if (params.IsStructuralAudience !== true) {
            return null;
         }
      }
      const reason = readers === null ? MALFORMED_AUDIENCE_REASON : this.audienceUnsupportedReason(params);
      if (!reason && (readers || params.IsStructuralAudience === true)) {
         if (readers && readers.length > 0) {
            params.Audience = { Readers: readers };
         }
         return null;
      }
      LogStatus(`ActionEngine: action '${params.Action.Name}' refused under an audience — ${reason}.`);
      return {
         RunParams: params,
         Success: false,
         ResultCode: AUDIENCE_UNSUPPORTED_RESULT_CODE,
         Message: `Action '${params.Action.Name}' is not available here: its output would be shown to people besides the caller, and ${reason}.`,
         LogEntry: undefined,
         Params: params.Params,
         Result: undefined
      };
   }

   /** Why this run cannot honour an audience, or null when it can. */
   private audienceUnsupportedReason(params: RunActionParams): string | null {
      if (params.DeferExecution) {
         return 'a deferred run executes later, outside this dispatch, where nothing holds it to the audience';
      }
      if (params.Action.Type === 'Runtime') {
         return 'a runtime-defined action cannot declare that it honours an audience';
      }
      const actionInstance = this.GetOrCreateActionInstance(params);
      const contract = this.resolveAudienceContract(params, actionInstance);
      const supportsAudience = actionInstance?.SupportsAudience === true || contract?.SupportsAudience === true;
      if (!supportsAudience) {
         return 'it has not declared that it can limit what it returns to what every one of them may see';
      }
      if (contract?.SupportedModes && contract.SupportedModes.length > 0) {
         const activeMode = params.IsStructuralAudience === true ? 'ScopeCommonReach' : 'Intersection';
         if (!contract.SupportedModes.includes(activeMode)) {
            return `its SupportsAudience contract does not support audience mode '${activeMode}'`;
         }
      }
      return null;
   }

   /**
    * Enforces server-bound hidden scope parameter declarations and explicit server bindings on `params`.
    * Untrusted client/LLM parameters matching a server-bound scope name are rejected (or stripped and
    * overwritten when `OverridePolicy === 'StripAndInject'`), and authoritative server values are
    * injected with `Bound: true`.
    */
   protected EnforceServerBoundScope(params: RunActionParams): ActionResult | null {
      const actionInstance =
         params.Action && params.Action.Type !== 'Runtime'
            ? this.GetOrCreateActionInstance(params)
            : null;
      const declarations = this.collectHiddenScopeDeclarations(params, actionInstance);
      if (declarations.length === 0 && !params.ServerBoundScopeParams) {
         return null;
      }

      const enforcement = EnforceServerBoundHiddenScopeParams(params, declarations);
      params.Params = enforcement.EnforcedParams;
      if (enforcement.Allowed) {
         return null;
      }

      LogStatus(`ActionEngine: action '${params.Action.Name}' refused hidden scope override — ${enforcement.RefusalMessage ?? 'invalid server-bound scope'}.`);
      return {
         RunParams: params,
         Success: false,
         ResultCode: enforcement.ResultCode,
         Message: enforcement.RefusalMessage ?? 'Server-bound hidden scope validation failed.',
         LogEntry: undefined,
         Params: enforcement.EnforcedParams,
         Result: undefined,
      };
   }

   /**
    * Shapes the action result into a sanitized confirmation receipt when receipt-only chat return
    * shaping is active for this action or dispatch.
    */
   protected ApplyReceiptOnlyChatReturnShaping(
      params: RunActionParams,
      simpleResult: ActionResultSimple
   ): ActionResultSimple {
      const actionInstance =
         params.Action && params.Action.Type !== 'Runtime'
            ? this.GetOrCreateActionInstance(params)
            : null;
      const contract = this.resolveAudienceContract(params, actionInstance);
      const isAudienceScoped = params.Audience !== undefined || params.IsStructuralAudience === true;
      if (!RequiresReceiptOnlyChatReturn(contract, params.ChatReturnShaping, isAudienceScoped)) {
         return simpleResult;
      }

      const policy: ReceiptOnlyReturnShapingPolicy | undefined = params.ChatReturnShaping ?? contract?.ReturnShaping;
      if (!policy) {
         return simpleResult;
      }

      const hiddenParamNames = this.collectHiddenScopeDeclarations(params, actionInstance).map((d) => d.ParamName);
      if (params.ServerBoundScopeParams) {
         hiddenParamNames.push(...Object.keys(params.ServerBoundScopeParams));
      }

      const shaped = ShapeActionReturnForChat(
         params.Action?.Name ?? 'Action',
         params.Action?.ID,
         simpleResult,
         policy,
         hiddenParamNames
      );
      return shaped.Result;
   }

   private resolveAudienceContract(
      params: RunActionParams,
      actionInstance: BaseAction | null
   ): SupportsAudienceContract | undefined {
      const instanceContract = actionInstance?.AudienceContract;
      const paramContract = params.AudienceContract;
      if (!instanceContract) {
         return paramContract;
      }
      if (!paramContract) {
         return instanceContract;
      }
      return {
         ...instanceContract,
         ...paramContract,
         HiddenScopeParams: [
            ...(instanceContract.HiddenScopeParams ?? []),
            ...(paramContract.HiddenScopeParams ?? []),
         ],
      };
   }

   private collectHiddenScopeDeclarations(
      params: RunActionParams,
      actionInstance: BaseAction | null
   ): ServerBoundHiddenScopeParamDeclaration[] {
      const contract = this.resolveAudienceContract(params, actionInstance);
      return [...(contract?.HiddenScopeParams ?? [])];
   }

   /**
    * Submits a host-granted workflow for `params`, failing closed unless the action's resolved
    * {@link SupportsAudienceContract.AllowsHostGrantedWorkflowSubmission} is explicitly `true`.
    */
   public async SubmitHostGrantedWorkflowForAction(
      params: RunActionParams,
      payload: HostGrantedWorkflowSubmissionPayload
   ): Promise<HostGrantedWorkflowSubmissionResult> {
      const actionInstance =
         params.Action && params.Action.Type !== 'Runtime'
            ? this.GetOrCreateActionInstance(params)
            : null;
      const contract = this.resolveAudienceContract(params, actionInstance);
      return SubmitContractGovernedWorkflow(contract, payload, params.Action?.Name);
   }

   /**
    * Dispatches a named-person agent request for `params`, failing closed unless the action's resolved
    * {@link SupportsAudienceContract.AllowsNamedPersonAgentRequests} is explicitly `true`.
    */
   public async CreateNamedPersonRequestForAction(
      params: RunActionParams,
      payload: NamedPersonAgentRequestPayload
   ): Promise<NamedPersonAgentRequestReceipt> {
      const actionInstance =
         params.Action && params.Action.Type !== 'Runtime'
            ? this.GetOrCreateActionInstance(params)
            : null;
      const contract = this.resolveAudienceContract(params, actionInstance);
      return CreateContractGovernedNamedPersonRequest(contract, payload, params.Action?.Name);
   }

   /**
    * Runs an `Action.Type='Runtime'` action by delegating to the sandboxed
    * RuntimeActionExecutor. Approval / Status / Code-presence checks are
    * enforced inside the executor; here we parse the RuntimeActionConfiguration,
    * build the permissioned bridge-handler map, and hand it off.
    *
    * The bridge handlers run in-process on the host (not inside the sandbox)
    * so they have full access to Metadata, RunView, ActionEngine, etc.
    * Permission enforcement against `RuntimeActionConfiguration.permissions`
    * happens inside each handler — see `RuntimeActionBridge.ts`.
    *
    * If the configuration is missing or malformed, we still let the action
    * run in pure-compute mode (no bridge). The action's Code can then only
    * use `input` + `libs`; any attempt to call `utilities.*` at runtime
    * rejects with a "handler not registered" error from the worker pool.
    */
   protected async RunRuntimeAction(params: RunActionParams): Promise<ActionResultSimple> {
      // Extract + validate the RuntimeActionConfiguration JSON blob. Uses
      // the strongly-typed accessor from @memberjunction/core-entities
      // (emitted by the JSONType codegen) rather than parsing the raw string.
      const actionEntity = params.Action as unknown as {
         RuntimeActionConfigurationObject?: unknown;
      };
      const rawConfig = actionEntity.RuntimeActionConfigurationObject;

      let bridgeHandlers: BridgeHandlerMap | undefined;
      let preamble = '';
      let maxBridgeCalls: number | undefined;
      let maxMemoryMB: number | undefined;
      let networkAccess: boolean | undefined;

      if (rawConfig) {
         const parsed = RuntimeActionConfigurationSchema.safeParse(rawConfig);
         if (!parsed.success) {
            return {
               Success: false,
               ResultCode: 'INVALID_CONFIG',
               Message:
                  `Runtime action '${params.Action.Name}' has a malformed ` +
                  `RuntimeActionConfiguration: ${parsed.error.message}`,
               Params: params.Params
            };
         }
         // Cast to the JSONType-emitted interface: the Zod-inferred type
         // has optional fields due to how `z.object()` composes with this
         // repo's non-strict TS config; the runtime validation above has
         // already proven the shape is valid, so the narrowing cast is safe.
         const config = parsed.data as unknown as MJActionEntity_IRuntimeActionConfiguration;

         // Resolve the concrete bridge builder via MJ's ClassFactory. The
         // implementation lives in `@memberjunction/action-runtime-host`
         // (top of the stack — can statically import AIEngine, AgentRunner,
         // ActionEngineServer, etc. without creating a cycle). If nothing
         // is registered (the host package wasn't imported), we fall through
         // to pure-compute mode: the user's Runtime action still runs, it
         // just can't call any `utilities.*` bridge namespaces.
         const builder = MJGlobal.Instance.ClassFactory.CreateInstance<RuntimeActionBridgeBuilder>(
            RuntimeActionBridgeBuilder
         );
         if (builder) {
            const isApprovedStoredRuntimeAction =
               params.Action.IsSaved === true &&
               params.Action.Type === 'Runtime' &&
               params.Action.Status === 'Active' &&
               params.Action.CodeApprovalStatus === 'Approved';
            bridgeHandlers = builder.BuildHandlers({
               action: params.Action,
               config,
               contextUser: params.ContextUser,
               abortSignal: params.AbortSignal,
               provider: params.Provider,
               runScope: params.RunScope,
               audience: params.Audience,
               trustAllowedActionsAsNested: isApprovedStoredRuntimeAction
            });
            preamble = builder.GetPreamble();
         }
         maxBridgeCalls = parsed.data.limits?.maxBridgeCalls;
         maxMemoryMB = parsed.data.limits?.maxMemoryMB;
         networkAccess = parsed.data.limits?.networkAccess;
      }

      // If we built a preamble, inject it BEFORE the user's code so
      // `globalThis.utilities` is available from the first line. The
      // executor wraps everything in an async IIFE — the preamble runs
      // inside that same IIFE.
      const codeToRun = preamble
         ? `${preamble}\n${params.Action.Code ?? ''}`
         : params.Action.Code ?? '';

      // We mutate a defensive copy of the action entity so the executor sees
      // the prepended preamble without modifying the live MJActionEntity
      // instance (which the rest of the ActionEngine may still reference).
      const actionForExecution = Object.create(
         Object.getPrototypeOf(params.Action),
         Object.getOwnPropertyDescriptors(params.Action)
      ) as typeof params.Action;
      // The executor checks `action.Code`; override just that getter.
      Object.defineProperty(actionForExecution, 'Code', {
         value: codeToRun,
         writable: false,
         enumerable: true,
         configurable: true
      });

      const execResult = await RuntimeActionExecutor.Instance.execute({
         action: actionForExecution,
         params: params.Params ?? [],
         contextUser: params.ContextUser,
         abortSignal: params.AbortSignal,
         bridgeHandlers,
         maxBridgeCalls,
         maxMemoryMB,
         networkAccess
      });

      return {
         Success: execResult.success,
         ResultCode: execResult.resultCode,
         Message: execResult.message,
         Params: execResult.params
      };
   }

   /**
    * The as-called input parameters, redacted and serialized, for `ActionExecutionLog.Params`.
    *
    * Taken **once, at the top of {@link RunAction}**, before the action can mutate its own parameter
    * array. Custom and Generated actions write outputs back into the very array they were handed, so a
    * snapshot taken any later — inside `StartActionLog`, or on the timeout path — is a post-hoc capture
    * of a mutated array masquerading as "what it was called with".
    *
    * Every value passes through {@link RedactParamsToJSON} first: this method is the only producer of
    * the `Params` column, so redaction here is what makes the column safe by construction. The values
    * are projected for the run's user before that (see {@link ProjectParamsForLog}).
    */
   protected SnapshotInputParams(params: RunActionParams): string {
      if (params.SkipActionLog || this.ResolveLoggingMode(params) === 'None' || !params.Params || params.Params.length === 0) {
         return '[]';
      }
      const projected = this.ProjectParamsForLog(params.Params, params);
      return RedactParamsToJSON(projected, this.ParamDefinitionsFor(params, projected), params.Provenance?.EntityActionParams);
   }

   /**
    * Parameter values as the execution log may store them: projected for the user the action RAN
    * FOR, with {@link ProjectActionParamValuesForUser}. An entity object becomes its field values
    * projected against its own entity (or `null` when that user cannot read the entity at all, rather
    * than its serialized internal state), and a plain object shaped like a row of a field-secured
    * entity loses the keys that user is denied.
    *
    * The log's later readers are not known when it is written, so the projection uses the one
    * principal the run belongs to: the log then holds no more than that user could read themselves,
    * however the action loaded its data (an engine cache or a system-user load returns full-width
    * rows). Without it a row's denied values would be persisted and reach anyone who can read the
    * log, a reach the field rules on the source entity never granted.
    */
   protected ProjectParamsForLog(values: ActionParam[] | null | undefined, params: RunActionParams): ActionParam[] | null | undefined {
      return ProjectActionParamValuesForUser(values, params.ContextUser ?? this.ContextUser, params.Provider);
   }

   /** Returns true when `this.base` (`ActionEngineBase.Instance`) is bound to `provider`. */
   private isBaseEngineBoundToProvider(provider: IMetadataProvider | undefined): boolean {
      if (!provider) return true;
      const bound = (this.base as { readonly ProviderToUse?: IMetadataProvider | null } | undefined)?.ProviderToUse ?? null;
      if (!bound) {
         return !provider.InstanceConnectionString?.trim();
      }
      return SameActionProvider(bound, provider);
   }

   /**
    * Resolves `MJ: Action Params` from `params.Provider` when logging on a secondary provider
    * whose redaction flags (`LogValue = false`) cannot safely be read from the primary singleton.
    * Marks `{ Resolved: false }` on query error so logging fails closed by redacting all values.
    */
   protected async ResolveProviderScopedParamDefinitions(params: RunActionParams): Promise<void> {
      if (!params.Action || params.SkipActionLog || this.ResolveLoggingMode(params) === 'None') {
         return;
      }
      if (!params.Provider || this.isBaseEngineBoundToProvider(params.Provider)) {
         return;
      }
      const rvParams: RunViewParams = {
         EntityName: 'MJ: Action Params',
         ExtraFilter: `ActionID = '${EscapeSQLString(params.Action.ID)}'`,
         ResultType: 'simple',
         IgnoreMaxRows: true,
         SkipTotalRowCount: true,
      };
      const contextUser = params.ContextUser ?? this.ContextUser;
      try {
         const providerRv = params.Provider as unknown as {
            RunView?: <T>(p: RunViewParams, u?: UserInfo) => Promise<{ Success: boolean; Results?: T[] }>;
         };
         const res =
            typeof RunView?.FromMetadataProvider === 'function'
               ? await RunView.FromMetadataProvider(params.Provider).RunView<MJActionParamEntity>(rvParams, contextUser)
               : typeof providerRv.RunView === 'function'
                 ? await providerRv.RunView<MJActionParamEntity>(rvParams, contextUser)
                 : null;
         if (res?.Success && Array.isArray(res.Results)) {
            this._resolvedParamDefsCache.set(params, { Resolved: true, Defs: res.Results });
            return;
         }
      } catch {
         // Fall through to fail-closed redaction below.
      }
      this._resolvedParamDefsCache.set(params, { Resolved: false, Defs: [] });
   }

   private buildFailClosedParamDefs(actionId: string, values: ActionParam[] | null | undefined): MJActionParamEntity[] {
      if (!values || values.length === 0) return [];
      return values.map(
         (v) => ({ ActionID: actionId, Name: v.Name, LogValue: false }) as MJActionParamEntity,
      );
   }

   /**
    * The `ActionParam` definition rows for the action being run — the source of each parameter's
    * `LogValue` flag. Uses provider-scoped definitions when executing on a secondary provider
    * (failing closed to redact all values if definitions could not be resolved) and otherwise reads
    * from the shared ActionEngineBase cache.
    */
   protected ParamDefinitionsFor(params: RunActionParams, runtimeValues?: ActionParam[] | null): MJActionParamEntity[] {
      if (!params.Action) return [];
      if (params.Provider && !this.isBaseEngineBoundToProvider(params.Provider)) {
         const cached = this._resolvedParamDefsCache.get(params);
         if (cached?.Resolved) {
            return cached.Defs;
         }
         return this.buildFailClosedParamDefs(params.Action.ID, runtimeValues ?? params.Params);
      }
      if (typeof this.base?.GetParamsByActionID === 'function' && this.ActionParams === this.base.ActionParams) {
         return this.base.GetParamsByActionID(params.Action.ID);
      }
      return this.ActionParams.filter(p => UUIDsEqual(p.ActionID, params.Action.ID));
   }

   /**
    * How much of this run to log, from the Entity Action binding that dispatched it. Direct
    * invocations have no binding and therefore always log — the pre-existing behaviour.
    */
   protected ResolveLoggingMode(params: RunActionParams): 'All' | 'FailuresOnly' | 'None' {
      return params.Provenance?.LoggingMode ?? 'All';
   }

   /**
    * Whether a completed run should leave a log row, honouring both the caller's `SkipActionLog` and
    * the binding's `LoggingMode`. `FailuresOnly` exists for high-frequency bindings whose successful
    * runs would otherwise dominate the log table; a failure is always written.
    */
   protected ShouldLogOutcome(params: RunActionParams, result: ActionResult): boolean {
      if (params.SkipActionLog) {
         return false;
      }
      const mode = this.ResolveLoggingMode(params);
      if (mode === 'None') {
         return false;
      }
      return mode !== 'FailuresOnly' || !result.Success;
   }

   protected async StartActionLog(params: RunActionParams, saveRecord: boolean = true, inputSnapshot?: string): Promise<MJActionExecutionLogEntity> {
      // this is where the log entry for the action run will be created
      const md = params.Provider ?? new Metadata();
      const logEntity = await md.GetEntityObject<MJActionExecutionLogEntity>('MJ: Action Execution Logs', this.ContextUser);
      logEntity.NewRecord();
      logEntity.ActionID = params.Action.ID;
      logEntity.StartedAt = new Date();
      // The user the action ran for, the same principal ProjectParamsForLog projects the values for.
      logEntity.UserID = (params.ContextUser ?? this.ContextUser).ID;
      // The as-called inputs. Written once and never overwritten — EndActionLog writes the final
      // merged set to ResultParams instead. `inputSnapshot` is supplied by RunAction; the fallback
      // covers callers that reach StartActionLog directly.
      logEntity.Params = inputSnapshot ?? this.SnapshotInputParams(params);
      // Stamped at write time, from the action's own policy, so the row is self-describing. Reading
      // Action.RetentionPeriod at purge time instead would make an edit to that column retroactive:
      // tightening retention would delete history that was written under the old policy, which is
      // not what someone changing a going-forward setting is asking for. NULL stays NULL — a purge
      // must never invent a lifetime nobody configured.
      logEntity.RetentionPeriod = params.Action.RetentionPeriod;

      this.StampProvenance(logEntity, params);

      if (saveRecord){
         // Fire-and-forget the 'started' INSERT (unless the caller opts out) — the action runs
         // immediately, off the DB round-trip critical path. The ID is already assigned by NewRecord(),
         // so the returned LogEntry.ID is valid right away. EndActionLog's 'ended' UPDATE chains after
         // this INSERT (same entity key), so it can never race it.
         this._logQueue.Insert(logEntity);
      }

      return logEntity;
   }

   protected async EndActionLog(logEntity: MJActionExecutionLogEntity, params: RunActionParams, result: ActionResult): Promise<void> {
      // Capture the 'ended' state NOW (accurate EndedAt + final merged params); the queued UPDATE applies
      // + persists it only AFTER the 'started' INSERT commits (see _logQueue). Caller awaits neither save.
      const endedAt = new Date();
      // Persist the final merged param set (inputs + outputs) — Runtime actions return a fresh array
      // from the sandbox executor that lives on `result.Params`, so logging `params.Params` would lose
      // every new output key. Custom/Generated actions mutate `params.Params` in place, and
      // `result.Params` falls back to that same reference, so they remain equivalent.
      //
      // This goes to ResultParams, NOT Params: Params holds the as-called inputs captured at the top of
      // RunAction and is deliberately never overwritten, so a run's inputs stay recoverable even though
      // the action mutated the array they arrived in.
      // Projected for the run's user first, so a full-width row an action returned is never persisted.
      const projectedFinal = this.ProjectParamsForLog(result.Params ?? params.Params, params);
      const finalParams = RedactParamsToJSON(
         projectedFinal,
         this.ParamDefinitionsFor(params, projectedFinal),
         params.Provenance?.EntityActionParams
      );
      // The action's own code when it matches none of its metadata result codes (`Result` is then undefined),
      // so the execution log keeps a custom code instead of recording none.
      const resultCode = result.Result?.ResultCode ?? result.ResultCode;
      const message = result.Message;
      // Fire-and-forget — the action's caller never blocks on the 'ended' UPDATE. The mutation runs
      // INSIDE the post-INSERT task (after the 'started' INSERT lands), so it can never be reverted by
      // the INSERT's reload. The queue is self-bounding, so no flush is needed on this long-lived singleton.
      this._logQueue.Update(logEntity, () => {
         logEntity.EndedAt = endedAt;
         logEntity.ResultParams = finalParams;
         logEntity.ResultCode = resultCode;
         logEntity.Message = message;
      });
      // The row lands later, but its ID is already out — a caller that inserts a row with a foreign key to
      // it (a Process Run Detail) waits on this. Set here, not at each return: every path that returns a
      // LogEntry ends through this method (the normal and catch paths of InternalRunAction, and
      // StartAndEndActionLog, whose force-persisted UPDATE is the write that creates the row), and the
      // FailuresOnly-success path that drops the LogEntry never reaches it.
      result.LogEntryPersisted = this._logQueue.Settled(logEntity);
   }

   protected async StartAndEndActionLog(params: RunActionParams, result: ActionResult, inputSnapshot?: string): Promise<MJActionExecutionLogEntity> {
      // No separate INSERT — the single 'ended' UPDATE (force-persist on a never-inserted NewRecord) inserts.
      const logEntity: MJActionExecutionLogEntity = await this.StartActionLog(params, false, inputSnapshot);
      await this.EndActionLog(logEntity, params, result);
      return logEntity;
   }

   /**
    * Writes the Entity Action provenance onto a log row: which binding fired, from which lifecycle
    * event, against which record. All four columns are NULL for a direct invocation, and that NULL is
    * meaningful — it is how "nobody configured this, some code called it" reads in the log.
    */
   protected StampProvenance(logEntity: MJActionExecutionLogEntity, params: RunActionParams): void {
      const provenance = params.Provenance;
      if (!provenance) {
         return;
      }
      logEntity.EntityActionID = provenance.EntityActionID ?? null;
      logEntity.EntityActionInvocationTypeID = provenance.EntityActionInvocationTypeID ?? null;
      logEntity.TargetEntityID = provenance.TargetEntityID ?? null;
      logEntity.TargetRecordID = provenance.TargetRecordID ?? null;
   }
}

