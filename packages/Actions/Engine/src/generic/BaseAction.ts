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
export abstract class BaseAction {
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
   // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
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
   // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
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
   // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
   protected abstract InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> 
}