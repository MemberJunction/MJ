import { ReportMilestone } from './ActionProgress';
import {
   ActionResultSimple,
   CreateContractGovernedNamedPersonRequest,
   RunActionParams,
   SubmitContractGovernedWorkflow,
   type HostGrantedWorkflowSubmissionPayload,
   type HostGrantedWorkflowSubmissionResult,
   type NamedPersonAgentRequestPayload,
   type NamedPersonAgentRequestReceipt,
   type SupportsAudienceContract
} from "@memberjunction/actions-base";
 
/**
 * Base class for all actions. All actions will derive from this class and be instantiated by the ClassFactory within the @memberjunctin/global package.
 * 
 * @example
 * ```typescript
 * // Define a typed context
 * interface MyActionContext {
 *   apiEndpoint: string;
 *   authToken: string;
 * }
 * 
 * // Create an action with typed params
 * export class MyAction extends BaseAction {
 *   protected async InternalRunAction(params: RunActionParams<MyActionContext>): Promise<ActionResultSimple> {
 *     // Access typed context
 *     const endpoint = params.Context?.apiEndpoint;
 *     const token = params.Context?.authToken;
 *     
 *     // Implement action logic
 *     return {
 *       Success: true,
 *       ResultCode: 'SUCCESS',
 *       Message: 'Action completed'
 *     };
 *   }
 * }
 * ```
 */
const actionLaunchBoundaryCallbacks = new WeakMap<RunActionParams, () => void>();

/**
 * Registers the engine's one-way launch-boundary transition callback for a `RunActionParams`
 * instance belonging to a `BaseAction` that declares `DeclaresExplicitLaunchBoundary = true`
 * (Astra R15-M24). Internal engine helper.
 */
export function BindActionLaunchBoundary(params: RunActionParams, onLaunchStarted: () => void): void {
   actionLaunchBoundaryCallbacks.set(params, onLaunchStarted);
}

/** Clears any registered launch-boundary callback once the action invocation settles. */
export function ClearActionLaunchBoundary(params: RunActionParams): void {
   actionLaunchBoundaryCallbacks.delete(params);
}

export abstract class BaseAction {
   /**
    * When `true`, `ActionEngineServer` keeps `PreDispatchAborted = true` across pre-launch async
    * preparation (such as resolving metadata) until this action explicitly invokes
    * {@link MarkLaunchStarted} immediately before starting any external effect or nested run
    * (Astra R15-M24). Leave `false` (default) for ordinary actions.
    */
   public get DeclaresExplicitLaunchBoundary(): boolean {
      return false;
   }

   /**
    * Transitions an explicit-launch-boundary action from pre-launch preparation into active
    * dispatch so any subsequent abort/timeout conservatively reports `PreDispatchAborted = false`.
    */
   protected MarkLaunchStarted(params: RunActionParams): void {
      const cb = actionLaunchBoundaryCallbacks.get(params);
      if (cb) {
         actionLaunchBoundaryCallbacks.delete(params);
         cb();
      }
   }
   /**
    * Renew the inherited inactivity window only after this class action verifies a distinct
    * durable milestone, e.g. a newly completed work item. Use its stable receipt key, never
    * caller input, timestamps, retries, model output or heartbeats. A repeated key, an
    * explicit MaxExecutionTimeMS, or an inactive invocation returns false.
    */
   protected ReportObjectiveProgress(params: RunActionParams, milestoneKey: string): boolean {
      return ReportMilestone(this, params, milestoneKey);
   }

   /**
    * Whether this action can bound what it returns to an audience (`RunActionParams.Audience`): everyone
    * besides the caller who will see its output, such as the other participants of a shared conversation.
    *
    * `false` by default, and the engine enforces it: when a run's audience adds a reader beyond the caller,
    * `ActionEngineServer.RunAction` refuses the action with result code `AUDIENCE_UNSUPPORTED`, without running
    * it. Override to return `true` only when the action honours the audience in full — every record, snippet
    * and count it returns is something every reader may see (pass the audience to the search engine, check each
    * reader's entitlement to anything it scopes by, and leave out aggregates computed before that filtering).
    */
   public get SupportsAudience(): boolean {
      return false;
   }

   /**
    * Optional formalized SupportsAudience contract declaring supported audience modes,
    * server-bound hidden scope parameters, receipt-only chat return shaping, and host-granted
    * workflow / named-person request capabilities.
    */
   public get AudienceContract(): SupportsAudienceContract | undefined {
      return undefined;
   }

   /**
    * True when the action authorizes its caller itself, so a public entry point such as the
    * `RunAction` mutation may run it for an authenticated user without an `MJ: Action
    * Authorizations` link. Set it only on an action that either checks an authorization the caller
    * must hold, or reads and writes only with the caller's own permissions. Leave it false for an
    * action that acts with more authority than its caller, or that reaches data or sends messages
    * the caller chooses but could not otherwise reach.
    *
    * The engine reads the marker only from the class that runs, never from its parent classes. A
    * subclass that overrides a marked action must declare the marker again.
    */
   public static readonly AuthorizesCaller: boolean = false;

   /**
    * Executes the action with the provided parameters.
    * 
    * @param params - The action execution parameters including context
    * @returns Promise resolving to the action result
    */
   public async Run(params: RunActionParams): Promise<ActionResultSimple> {
      return await this.InternalRunAction(params);
   }

   /**
    * Dispatches a host-granted workflow after verifying this action's effective
    * {@link SupportsAudienceContract.AllowsHostGrantedWorkflowSubmission} capability flag.
    */
   protected async SubmitHostGrantedWorkflow(
      params: RunActionParams,
      payload: HostGrantedWorkflowSubmissionPayload
   ): Promise<HostGrantedWorkflowSubmissionResult> {
      const contract = this.effectiveAudienceContract(params);
      return SubmitContractGovernedWorkflow(contract, payload, params.Action?.Name);
   }

   /**
    * Dispatches a named-person agent request after verifying this action's effective
    * {@link SupportsAudienceContract.AllowsNamedPersonAgentRequests} capability flag.
    */
   protected async CreateNamedPersonAgentRequest(
      params: RunActionParams,
      payload: NamedPersonAgentRequestPayload
   ): Promise<NamedPersonAgentRequestReceipt> {
      const contract = this.effectiveAudienceContract(params);
      return CreateContractGovernedNamedPersonRequest(contract, payload, params.Action?.Name);
   }

   private effectiveAudienceContract(params: RunActionParams): SupportsAudienceContract | undefined {
      const instanceContract = this.AudienceContract;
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
 
   /**
    * Internal method that must be implemented by derived action classes.
    * This is where the actual action logic should be implemented.
    * 
    * @param params - The action execution parameters including typed context
    * @returns Promise resolving to the action result
    */
   protected abstract InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> 
}