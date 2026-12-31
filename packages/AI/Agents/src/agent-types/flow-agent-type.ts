/**
 * @fileoverview Implementation of the Flow Agent Type for deterministic workflow execution.
 * 
 * The FlowAgentType enables agents to execute predefined workflows using a directed graph
 * of steps and conditional paths. Unlike LoopAgentType which makes decisions based on
 * LLM output, FlowAgentType follows a deterministic execution path based on boolean
 * expressions evaluated against the current payload and step results.
 * 
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 2.76.0
 */

import { RegisterClass, SafeExpressionEvaluator, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { SelectOutgoingEdges, type ConditionHold, type IConditionEvaluator } from '@memberjunction/graph';
import {
    CollectDecisionStepKeys,
    DecisionHoldReason,
    DecisionReferencesIn,
    NO_DECISIONS,
    ReadFlowDecisionStepConfiguration,
    ResolveDecisionState,
    ResolveDecisionStepAnswers,
    type AgentDecisionAnswerSummary,
    type DecisionStepAnswers,
    type FlowCompileResult,
    type FlowDecisionStepConfiguration,
    type GraphDecisions,
    type TaskGraphSpec,
} from '@memberjunction/ai-core-plus';
import { AIEngineGraphRepository, EnsureFlowStepCatalogForProvider, GetFlowStepActionsForProvider, GetFlowStepCatalogForProvider, SafeConditionEvaluator } from './flow-graph-adapters';
import {
    CompileAndValidateFlowAgent,
    FindDispatcherOnlyFlowSteps,
    FormatFlowCompileErrors,
    ResolveFlowExecutionMode,
    SeedStartingSteps,
} from './flow-graph-executor';
import { BaseAgentType, type AgentTypeExecutionRouting } from './base-agent-type';
import { AIPromptRunResult, BaseAgentNextStep, AIPromptParams, AgentPayloadChangeRequest, AgentAction, ExecuteAgentParams, AgentConfiguration, ForEachOperation, WhileOperation, ToPromptTemplateValue, type LoopBodyActionStep } from '@memberjunction/ai-core-plus';
import { SanitizeToolName } from '../native-tools/action-tool-builder';
import { LogError, LogStatus, LogStatusEx, IsVerboseLoggingEnabled, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJAIAgentStepEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import { MJAIPromptEntityExtended } from "@memberjunction/ai-core-plus";
import { ActionResult } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import { ActionEngineServer } from '@memberjunction/actions';
import { PayloadManager } from '../PayloadManager';
import { AgentStepTypeRegistry } from '../helpers/steps/AgentStepTypeRegistry';
import { ConversationMessageResolver } from '../utils/ConversationMessageResolver';

/**
 * Extended BaseAgentNextStep for Flow Agent Type with additional prompt step metadata
 */
interface FlowAgentNextStep<P = any> extends BaseAgentNextStep<P> {
    /** The ID of the prompt to execute for flow prompt steps */
    flowPromptStepId?: string;
}

/** The paths a step may take next, or why it may not choose among them yet. */
type FlowPathSelection = {
    /** The followable paths, highest priority first. */
    Paths: MJAIAgentStepPathEntity[];
    /**
     * Set when a path ranked at or above every followable one reads a decision that is not usable:
     * the answer it needed and why it is missing. The walker then stops rather than pick around it.
     */
    HoldReason: string | null;
};

/**
 * A Decision step's `stepResult`, in the shape a Prompt step's has.
 *
 * `result` is the payload the step handed on, which carries no answers — what the dispatched path
 * exposes as a Decision node's result, less the output copy of its answers that a condition may not
 * read anyway. A condition reads answers through the `decisions` root, where the hold applies; a
 * raw answer here would let `stepResult.result.intent.value` route on one below its `minConfidence`.
 */
type FlowDecisionStepResult<P> = {
    Success: boolean;
    step: 'Success' | 'Failed';
    result: P;
};

/** How a Decision step ended, as the shared answer rules read it. */
type FlowDecisionOutcome =
    | { Status: 'Complete'; Answers: Record<string, AgentDecisionAnswerSummary> }
    | { Status: 'Failed'; ErrorMessage: string }
    | { Status: 'Skipped' };

/** Whether a payload can be handed to a workflow's steps, which read their inputs by name. No payload counts. */
function isNamedValues(payload: unknown): payload is Record<string, unknown> | null | undefined {
    return payload == null || (typeof payload === 'object' && !Array.isArray(payload));
}

/**
 * Where a Flow agent's steps execute.
 *
 * - `'dispatch'`: the flow compiles to a task graph and the durable task-graph dispatcher runs it.
 *   The run submits the graph and returns before any step has run. This survives page reloads and
 *   server restarts, and is the default for a top-level run.
 * - `'inRun'`: this agent run walks the flow itself and returns the flow's final payload. Anything
 *   that needs the result as part of its own work uses it: a parent agent, or an API request that
 *   must answer its client. It is chosen automatically for a sub-agent run.
 *
 * Both modes choose outgoing paths with the same engine (`SelectOutgoingEdges`), so a flow takes
 * the same branches either way.
 *
 * @since 6.1.3
 */
export type FlowExecutionMode = 'dispatch' | 'inRun';

/**
 * Flow execution state that tracks the progress through the workflow.
 * This is maintained by the Flow Agent Type during execution.
 *
 * Note: Loop iteration tracking is now handled by BaseAgent._iterationContext.
 * FlowExecutionState only tracks flow-specific navigation state.
 */
export class FlowExecutionState {
    /** The agent ID for this flow execution */
    agentId: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    provider?: IMetadataProvider;  // case-violation-ok-legacy-back-compat: per-run provider binding for isolated Flow traversal (Astra R5-H3)
    contextUser?: UserInfo;  // case-violation-ok-legacy-back-compat: per-run principal for user-scoped secondary provider catalogs (Astra R10-H5)

    /** The current step being executed */
    currentStepId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /** Set of completed step IDs */
    completedStepIds: Set<string> = new Set();  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /** Map of step results by step ID */
    stepResults: Map<string, unknown> = new Map();  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /** Ordered list of step IDs in execution order */
    executionPath: string[] = [];  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /** Remaining starting step IDs queued for execution in inRun mode when a flow has multiple starting steps */
    pendingStartStepIds?: string[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Where this run's steps execute. Decided once by `DetermineInitialStep` and read by every
     * later hook, so a run never switches engines part-way through.
     */
    executionMode: FlowExecutionMode = 'dispatch';  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /** Why {@link executionMode} was chosen. Unset until `DetermineInitialStep` has decided. */
    executionModeReason?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /** Special fields from action output mappings (message, reasoning, confidence) */
    specialFields?: {  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
        message?: string;
        reasoning?: string;
        confidence?: number;
    };

    /**
     * What this run's Decision steps have answered, keyed by each step's `key` and then by question.
     *
     * `Answers` holds the answers a path condition may act on, and is what the `decisions` root
     * reads. `Unresolved` says why each of the rest is not usable (the call failed, the answer fell
     * below its question's `minConfidence`, or the step was skipped), and a condition that reads one
     * of them holds. Never written into the payload.
     */
    Decisions: GraphDecisions = NO_DECISIONS;

    /**
     * The keys of the Decision steps whose call failed in this run.
     *
     * A walker cannot retry, so such a decision never answers in this run, and a path reading it can
     * never be taken: it is passed over, and a recovery path ranked below it can be. An answer below
     * its `minConfidence` is different — the path might have been the one to take — and holds.
     */
    FailedDecisionKeys = new Set<string>();

    constructor(agentId: string) {
        this.agentId = agentId;
    }
}

/** A run's decisions with one Decision step's answers replacing whatever that step gave before. */
function withDecisionStep(
    decisions: GraphDecisions,
    config: FlowDecisionStepConfiguration,
    resolved: DecisionStepAnswers
): GraphDecisions {
    const answers = { ...decisions.Answers };
    const unresolved = { ...decisions.Unresolved };
    delete answers[config.key];
    delete unresolved[config.key];
    if (Object.keys(resolved.Answers).length > 0) answers[config.key] = resolved.Answers;
    if (Object.keys(resolved.Unresolved).length > 0) unresolved[config.key] = resolved.Unresolved;
    return { Answers: answers, Unresolved: unresolved };
}

/**
 * Action output mapping configuration
 */
interface ActionOutputMapping {
    [outputParam: string]: string; // Maps output param name to payload path
    '*'?: string; // Optional wildcard to capture entire result
}

/**
 * Flow Agent-specific execution parameters.
 *
 * These parameters allow callers to customize how a Flow Agent executes,
 * including starting at a specific step or skipping certain steps.
 * Use with ExecuteAgentParams.agentTypeParams for type-safe configuration.
 *
 * @example
 * ```typescript
 * import { FlowAgentExecuteParams } from '@memberjunction/ai-agents';
 *
 * // Get the step to start at
 * const approvalStep = AIEngine.Instance.GetAgentSteps(agentId)
 *   .find(s => s.Name === 'Approval Review');
 *
 * const params: ExecuteAgentParams<any, any, FlowAgentExecuteParams> = {
 *   agent: myFlowAgent,
 *   conversationMessages: messages,
 *   agentTypeParams: {
 *     startAtStep: approvalStep,  // Skip initial steps, start here
 *   }
 * };
 * ```
 *
 * @since 2.127.0
 */
export interface FlowAgentExecuteParams {
    /**
     * Start execution at a specific step instead of the flow's entry point.
     *
     * When provided, the flow agent will begin execution at this step,
     * skipping all steps that would normally precede it. This is useful for:
     * - Resuming a flow from a specific point
     * - Testing specific branches of a flow
     * - Re-running a portion of a flow after a failure
     *
     * The step must belong to the agent being executed; a step from another agent ends the run.
     * Honoured only in-run: a run on the task-graph dispatcher refuses it.
     * Use AIEngine.Instance.GetAgentSteps(agentId) to retrieve available steps.
     *
     * A Decision step's answers are held by the run, never written into the payload, so a run started
     * past a Decision step has none from it: every path that reads that decision stops the run with
     * the reason. Start at or before the Decision step to route on it.
     */
    startAtStep?: MJAIAgentStepEntity;

    /**
     * Steps to skip during execution.
     *
     * When the flow would normally execute one of these steps, it will instead
     * immediately evaluate the step's outgoing paths and continue to the next
     * valid step. This is useful for:
     * - Bypassing steps that have already been completed externally
     * - Testing flows without certain side effects
     * - Conditional step execution based on runtime state
     *
     * Skipped steps are still recorded in the execution path but marked as skipped.
     * The step's output mapping is not applied when skipped.
     *
     * Honoured only in-run. A run on the task-graph dispatcher executes the whole compiled graph,
     * so it refuses a non-empty `skipSteps`, as it refuses `startAtStep`; set
     * {@link executionMode} to `'inRun'` to use it.
     */
    skipSteps?: MJAIAgentStepEntity[];

    /**
     * Where the flow's steps execute. See {@link FlowExecutionMode}.
     *
     * Set `'inRun'` when the caller needs the flow's result in the same request, for example an API
     * handler that returns the final payload to its client. A dispatched run returns as soon as its
     * steps are scheduled, so such a caller would otherwise continue before any work had happened.
     *
     * When omitted, a sub-agent run (one with `parentRun`) executes `'inRun'`, because its parent
     * consumes the result, and a top-level run executes `'dispatch'`. Setting `'dispatch'` on a
     * sub-agent run is refused for the same reason.
     *
     * @since 6.1.3
     */
    executionMode?: FlowExecutionMode;
}

/**
 * Implementation of the Flow Agent Type pattern.
 * 
 * This agent type enables deterministic workflow execution where agents follow
 * predefined paths through a graph of steps. Key features:
 * - Graph-based workflow definition
 * - Conditional path evaluation using safe boolean expressions
 * - Support for Actions, Sub-Agents, and Prompts as step types
 * - Deterministic execution with optional AI-driven decision points
 *
 * **Two ways to run.** A top-level run compiles the flow to a task graph and hands it to the durable
 * task-graph dispatcher. A run whose caller needs the result (a sub-agent run, or a caller that sets
 * `agentTypeParams.executionMode = 'inRun'`) walks the flow in this process and returns the final
 * payload. See {@link FlowExecutionMode}.
 *
 * @class FlowAgentType
 * @extends BaseAgentType
 * 
 * @example
 * ```typescript
 * // Flow agents execute steps based on graph structure
 * const flowAgent = new FlowAgentType();
 * const nextStep = await flowAgent.DetermineNextStep(promptResult, payload);
 * 
 * // Steps are determined by evaluating path conditions
 * // Path: "payload.status == 'approved' && payload.amount < 1000"
 * // Leads to: "Auto-Approve" step
 * ```
 */
@RegisterClass(BaseAgentType, "FlowAgentType")
export class FlowAgentType extends BaseAgentType {
    private _evaluator = new SafeExpressionEvaluator();
    /** The engine-facing evaluator; wraps the same SafeExpressionEvaluator semantics. */
    private _conditionEvaluator: IConditionEvaluator = new SafeConditionEvaluator();
    private _payloadManager = new PayloadManager();
         
    /**
     * Handles the initialization of the flow agent state that is specialized, additional state information
     * specific to the Flow Agent Type
     * @param params 
     * @returns 
     */
    public async InitializeAgentTypeState<ATS = any, P = any>(params: ExecuteAgentParams<any, P>): Promise<ATS> {
        const flowState = new FlowExecutionState(params.agent.ID);
        flowState.provider = params.provider;
        flowState.contextUser = params.contextUser;
        await EnsureFlowStepCatalogForProvider(params.provider, params.contextUser);
        return flowState as ATS;
    }

    /**
     * Refuses to walk a flow step in this process unless the run chose in-run execution.
     *
     * **A safety net, not a switch.** `DetermineInitialStep` decides the mode once and records it on
     * the run's {@link FlowExecutionState}. A dispatched run ends on its `Tasks` step, so the walker
     * should never see it. If a routing mistake ever sends one here, running the walker would
     * produce a run that looks correct while the dispatcher also runs the same graph. Refusing keeps
     * "this dispatched workflow ran on the dispatcher" a fact rather than an assumption.
     *
     * Declared `void` rather than `never` on purpose. `never` would narrow everything after each
     * call site to unreachable, and TypeScript would stop type-checking the walker behind it.
     *
     * @throws when the run is not in `'inRun'` mode. The message names the step so the refusal is
     * diagnosable.
     * @private
     */
    private refuseUnlessInRun(flowState: FlowExecutionState, context: string): void {
        if (flowState.executionMode === 'inRun') return;
        throw new Error(
            `The in-run workflow executor was reached by a dispatched run: ${context}. ` +
            `This run's workflow was compiled to a task graph for the task-graph dispatcher, so it must ` +
            `not also be walked in-process. Reaching this code means DetermineInitialStep's routing was bypassed.`
        );
    }

    /**
     * Determines the next step based on the flow graph structure.
     * 
     * For Flow agents, the next step is determined by:
     * 1. Finding the current position in the graph
     * 2. Evaluating conditions on outgoing paths
     * 3. Following the highest priority valid path
     * 4. Using prompt results only when current step type is 'Prompt'
     * 
     * @param {AIPromptRunResult | null} promptResult - Result from prompt execution (null for non-prompt steps)
     * @param {ExecuteAgentParams} params - The full execution parameters
     * 
     * @returns {Promise<BaseAgentNextStep<P>>} The next step to execute
     */
    public async DetermineNextStep<P = any, ATS = any>(
        promptResult: AIPromptRunResult | null, 
        params: ExecuteAgentParams<any, P>,
        payload: P,
        agentTypeState: ATS
    ): Promise<BaseAgentNextStep<P>> {
        try {
            const flowState = agentTypeState as FlowExecutionState;

            // Only an in-run flow reaches this: a dispatched one ends on its Tasks step. Refusing
            // inside the try turns a routing mistake into a legible Failed step rather than an
            // escaped exception. See refuseUnlessInRun.
            this.refuseUnlessInRun(flowState, 'DetermineNextStep');

            // If no current step, this should have been handled by DetermineInitialStep
            if (!flowState.currentStepId) {
                const startingSteps = await this.getStartingSteps(params.agent.ID, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
                
                if (startingSteps.length === 0) {
                    return this.createNextStep('Failed', {
                        errorMessage: 'No starting steps defined for flow agent'
                    });
                }

                if (startingSteps.length > 1) {
                    flowState.pendingStartStepIds = startingSteps.slice(1).map((s) => s.ID);
                }
                
                return await this.createStepForFlowNode(params, startingSteps[0], payload, flowState);
            }
            
            // Get current step to check if it was a Prompt step
            const currentStep = await this.getStepById(flowState.currentStepId, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);

            // If current step was a Prompt, update payload with the prompt result
            if (currentStep?.StepType === 'Prompt' && promptResult) {

                // Parse the prompt result as JSON
                const promptResponse = this.parseJSONResponse<Record<string, unknown>>(promptResult);
                let stepResultValue: unknown = promptResponse;

                if (promptResponse && typeof promptResponse === 'object') {
                    const nextStepCandidate = promptResponse.nextStep as { type?: string } | undefined;
                    // Check if the prompt response contains a Chat step request
                    // This handles the case where a Prompt step wants to return a message to the user
                    if (nextStepCandidate?.type === 'Chat' ||
                        (promptResponse.taskComplete && typeof promptResponse.message === 'string')) {
                        // Return a Chat step to bubble the message back to the user
                        return this.createNextStep('Chat', {
                            message: (promptResponse.message as string) || 'Response from flow prompt step',
                            reasoning: promptResponse.reasoning as string | undefined,
                            confidence: promptResponse.confidence as number | undefined,
                            terminate: true, // Always terminate for chat responses
                            newPayload: payload,
                            previousPayload: payload
                        });
                    }

                    if (typeof promptResponse.message === 'string' && promptResponse.message.trim().length > 0) {
                        flowState.specialFields = {
                            ...flowState.specialFields,
                            message: promptResponse.message
                        };
                    }

                    // Deep merge the prompt response into the current payload
                    // This preserves existing nested properties while adding/updating from the prompt
                    // Example: If payload has {decision: {Y: 4, Z: 2}} and prompt returns {decision: {x: "string"}},
                    // the result will be {decision: {x: "string", Y: 4, Z: 2}} instead of losing Y and Z
                    const mergedPayload = this._payloadManager.deepMerge(payload, promptResponse as Partial<P>);
                    // Copy merged result back to payload reference (modifying in place for consistency)
                    Object.assign(payload as Record<string, unknown>, mergedPayload);
                } else if (promptResult.success) {
                    const textResult = typeof promptResult.result === 'string'
                        ? promptResult.result
                        : (typeof promptResult.rawResult === 'string' ? promptResult.rawResult : undefined);
                    if (textResult && textResult.trim().length > 0) {
                        stepResultValue = textResult;
                        flowState.specialFields = {
                            ...flowState.specialFields,
                            message: textResult
                        };
                    }
                }

                // Store the prompt step result so path conditions can access it
                // Create a result object with Success: true (prompt executed successfully)
                const promptStepResult = {
                    Success: true,
                    step: 'Success',
                    result: stepResultValue,
                    rawResult: promptResult
                };
                flowState.stepResults.set(flowState.currentStepId, promptStepResult);

                // Add to execution path if not already present
                if (!flowState.executionPath.includes(flowState.currentStepId)) {
                    flowState.executionPath.push(flowState.currentStepId);
                }

                // Mark step as completed
                flowState.completedStepIds.add(flowState.currentStepId);
            }

            // Find valid paths from current step
            // Pass params to enable data/context access in path conditions (Phase 1)
            const selection = await this.getValidPaths(flowState.currentStepId, payload, flowState, params);
            if (selection.HoldReason) {
                return this.stopOnHeldPath(flowState.currentStepId, selection.HoldReason, payload, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
            }
            const paths = selection.Paths;

            if (paths.length === 0) {
                // If this workflow has additional starting steps that have not run yet, advance to the next one
                const pendingStart = await this.popNextPendingStartStep(flowState);
                if (pendingStart) {
                    return await this.createStepForFlowNode(params, pendingStart, payload, flowState);
                }

                // No valid paths - flow is complete
                return this.createSuccessStep({
                    message: flowState.specialFields?.message || 'Flow completed - no more paths to follow',
                    reasoning: flowState.specialFields?.reasoning,
                    confidence: flowState.specialFields?.confidence,
                    newPayload: payload,
                    previousPayload: payload
                });
            }
            
            const stepProvider = flowState.provider ?? params.provider;
            const stepUser = flowState.contextUser ?? params.contextUser;
            // Get the destination step for the highest priority path
            const nextStep = await this.getStepById(paths[0].DestinationStepID, stepProvider, stepUser);
            
            if (!nextStep) {
                return this.createNextStep('Failed', {
                    errorMessage: `Destination step not found: ${paths[0].DestinationStepID}`
                });
            }

            const deferredStartStep = await this.deferJoinStepIfPendingStarts(nextStep, flowState, params, payload);
            if (deferredStartStep) {
                return deferredStartStep;
            }
            
            // Check if the step is active
            if (nextStep.Status !== 'Active') {
                // Step is disabled or pending - find next valid path
                for (let i = 1; i < paths.length; i++) {
                    const alternateStep = await this.getStepById(paths[i].DestinationStepID, stepProvider, stepUser);
                    if (alternateStep && alternateStep.Status === 'Active') {
                        return await this.createStepForFlowNode(params, alternateStep, payload, flowState);
                    }
                }
                
                // No active steps found in any path
                return this.createNextStep('Failed', {
                    errorMessage: `No active steps found. Step '${nextStep.Name}' has status: ${nextStep.Status}`
                });
            }
            
            return await this.createStepForFlowNode(params, nextStep, payload, flowState);
            
        } catch (error) {
            LogError(`Error in FlowAgentType.DetermineNextStep: ${error.message}`);
            return this.createNextStep('Failed', {
                errorMessage: `Flow execution error: ${error.message}`
            });
        }
    }
    
    /**
     * Injects flow-specific context into the prompt parameters.
     * 
     * @param {P} payload - The payload to inject
     * @param {AIPromptParams} prompt - The prompt parameters to update
     * @param {object} agentInfo - Agent identification info
     */
    public async InjectPayload<P = any, ATS = any>(
        payload: P, 
        agentState: ATS,
        prompt: AIPromptParams,
        agentInfo: { agentId: string; agentRunId?: string }
    ): Promise<void> {
        if (!prompt) {
            throw new Error('Prompt parameters are required for payload injection');
        }
        
        if (!prompt.data) {
            prompt.data = {};
        }
        
        // The same names and shape TaskGraphPromptRunner gives a dispatched step, so a template reads
        // its data the same way however the flow was started: by field, or whole as JSON.
        const templatePayload = ToPromptTemplateValue(payload || {});
        prompt.data[BaseAgentType.CURRENT_PAYLOAD_PLACEHOLDER] = templatePayload;
        if (prompt.data.payload === undefined) {
            prompt.data.payload = templatePayload;
        }
        // Only an in-run flow has a user message. A dispatched one is started with data, so a template
        // that must work both ways reads the payload.
        if (prompt.data.userMessage === undefined && Array.isArray(prompt.conversationMessages)) {
            const lastUserContent = ConversationMessageResolver.Resolve(
                'conversation.user.last.content',
                prompt.conversationMessages
            );
            if (lastUserContent !== undefined) {
                prompt.data.userMessage = lastUserContent;
            }
        }
        
        // Add flow-specific context from our state tracking
        if (agentInfo.agentRunId) {
            const flowState = agentState as FlowExecutionState;
            if (agentState) {
                prompt.data.flowContext = ToPromptTemplateValue({
                    currentStepId: flowState.currentStepId,
                    completedSteps: Array.from(flowState.completedStepIds),
                    executionPath: flowState.executionPath,
                    stepCount: flowState.completedStepIds.size
                });
            }
        }
    }
    
    private async getStartingSteps(agentId: string, provider?: IMetadataProvider, contextUser?: UserInfo): Promise<MJAIAgentStepEntity[]> {
        const steps = GetFlowStepCatalogForProvider(provider, contextUser).GetAgentSteps(agentId, 'Active');
        return steps.filter(step => step.StartingStep).sort((a, b) => a.Name.localeCompare(b.Name));
    }

    private async getStepById(stepId: string, provider?: IMetadataProvider, contextUser?: UserInfo): Promise<MJAIAgentStepEntity | null> {
        return GetFlowStepCatalogForProvider(provider, contextUser).GetAgentStepByID(stepId);
    }

    private async getStepByName(agentId: string, stepName: string, provider?: IMetadataProvider, contextUser?: UserInfo): Promise<MJAIAgentStepEntity | null> {
        const steps = GetFlowStepCatalogForProvider(provider, contextUser).GetAgentSteps(agentId);
        return steps.find(step => step.Name === stepName) || null;
    }
    
    /**
     * Gets all paths from a step and evaluates their conditions.
     *
     * The evaluation context includes:
     * - payload: The current agent payload (persistent state)
     * - stepResult: Result from the last executed step
     * - flowContext: Flow execution metadata (current step, completed steps, path)
     * - data: Transient template data from ExecuteAgentParams (NEW in Phase 1)
     * - context: Runtime context from ExecuteAgentParams (NEW in Phase 1)
     * - decisions: The usable answers of the run's Decision steps, by key (`decisions.<key>.<question>`)
     *
     * This allows path conditions to access runtime parameters like:
     * - `data.userApproval === true`
     * - `context.environment === 'production'`
     * - `data.retryCount < 3 && payload.status === 'pending'`
     *
     * @private
     */
    /**
     * Returns the followable outgoing paths from a step, highest priority first.
     *
     * The selection rules — priority ordering, unconditional edges, condition evaluation, and
     * skipping edges into missing or inactive destinations — now live in the shared
     * `GraphTraversalEngine`, so the durable dispatcher and this in-run executor cannot disagree
     * about which edge a graph follows. What stays here is the flow-specific *context* a condition
     * sees, and the translation back to path entities the rest of this class works with.
     *
     * Callers still receive an ordered list and (in `sequential` mode) take the first element, which
     * preserves existing behavior. The engine now also reports why each rejected edge was rejected;
     * that detail is logged rather than discarded, because a graph that stalls on a malformed
     * condition previously looked identical to one that finished normally.
     */
    private async getValidPaths<P>(
        stepId: string,
        payload: unknown,
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<unknown, P>
    ): Promise<FlowPathSelection> {
        const provider = flowState.provider ?? params.provider;
        const stepUser = flowState.contextUser ?? params.contextUser;
        const repo = new AIEngineGraphRepository(flowState.agentId, provider, stepUser);
        // The Decision hold runs BEFORE any condition is evaluated, on every step's paths: a later
        // step's condition can read an earlier Decision step's answer. A condition reading an answer
        // that is not usable is never evaluated, because `undefined === 'billing'` is a confident,
        // wrong `false`.
        const selection = SelectOutgoingEdges(
            stepId,
            repo,
            this._conditionEvaluator,
            this.buildConditionContext(payload, flowState, params),
            (condition) => this.decisionHold(condition, flowState)
        );

        for (const rejection of selection.Rejected) {
            // ConditionFalse is the normal case and stays quiet. The other three are all "this graph
            // is not shaped the way its author thinks", and each previously vanished: a broken
            // expression was logged as if it were a false one, and a dangling edge failed the run
            // with a message that named the missing ID but not the edge that pointed at it.
            // ConditionHeld is quiet too: one that outranks the choice stops the run with its reason,
            // and one ranked below the choice could not have won.
            if (rejection.Reason === 'ConditionFalse' || rejection.Reason === 'ConditionHeld') continue;
            LogError(
                `Flow path ${rejection.EdgeId} from step ${stepId} not followed (${rejection.Reason})` +
                `${rejection.Detail ? `: ${rejection.Detail}` : ''}`
            );
        }

        const byId = new Map(GetFlowStepCatalogForProvider(provider, stepUser).GetPathsFromStep(stepId).map(p => [p.ID, p]));
        return {
            Paths: selection.Edges
                .map(e => byId.get(e.id))
                .filter((p): p is MJAIAgentStepPathEntity => !!p),
            HoldReason: selection.Held?.Detail ?? null
        };
    }

    /**
     * Why a path condition must not be evaluated, because of a decision it reads, or `null`.
     *
     * A condition reading a decision whose call failed is UNANSWERABLE in this run: a walker has no
     * retry, so the path can never be taken, and a recovery path ranked below it is taken instead.
     * Any other unusable answer — below its `minConfidence`, or not given — holds, because the path
     * might have been the one to take.
     */
    private decisionHold(condition: string, flowState: FlowExecutionState): ConditionHold | null {
        const reason = DecisionHoldReason(condition, flowState.Decisions);
        if (!reason) return null;
        const failed = DecisionReferencesIn(condition).References.find(r => flowState.FailedDecisionKeys.has(r.NodeId));
        if (!failed) return { Detail: reason };
        const unresolved = flowState.Decisions.Unresolved[failed.NodeId];
        return { Detail: unresolved?.[failed.QuestionKey] ?? reason, Unanswerable: true };
    }

    /**
     * Stops the run because a step cannot choose its next step without guessing.
     *
     * A path ranked at or above every followable one reads a decision that is not usable, so it
     * might have been the one to take. The dispatcher holds such a fork; a walker cannot wait, so it
     * fails the run with the reason instead, and never takes a lower-ranked path in its place.
     */
    private stopOnHeldPath<P>(stepId: string, holdReason: string, payload: P, provider?: IMetadataProvider, contextUser?: UserInfo): BaseAgentNextStep<P> {
        const stepName = GetFlowStepCatalogForProvider(provider, contextUser).GetAgentStepByID(stepId)?.Name ?? stepId;
        return this.stopFlow(
            `Step "${stepName}" cannot choose its next step: a path from it that ranks at or above the ` +
            `others reads a decision that is not usable, because ${holdReason}. The flow stops rather than guess.`,
            payload
        );
    }

    /** A failed step that ends the run: no recovery path is taken after it. */
    private stopFlow<P>(errorMessage: string, payload: P): BaseAgentNextStep<P> {
        return this.createNextStep<P>('Failed', {
            errorMessage,
            terminate: true,
            newPayload: payload,
            previousPayload: payload
        });
    }

    /**
     * The variables a path condition can reference.
     *
     * `stepResult` is the result of the step that just ran, addressed by ID rather than by reading
     * the tail of the execution path. The positional lookup this replaces returned a *different*
     * step's result whenever the path had been deduped by a revisit — a condition on a loop-back
     * edge was reading the wrong step's output, silently.
     */
    private buildConditionContext<P>(
        payload: unknown,
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<unknown, P>
    ): Record<string, unknown> {
        return {
            payload,
            stepResult: flowState.currentStepId
                ? flowState.stepResults.get(flowState.currentStepId) ?? null
                : null,
            flowContext: {
                currentStepId: flowState.currentStepId,
                completedSteps: Array.from(flowState.completedStepIds),
                executionPath: flowState.executionPath,
                stepCount: flowState.completedStepIds.size
            },
            data: params.data || {},
            context: params.context || {},
            // Only the usable answers. A condition reading any other one holds before it is evaluated.
            decisions: flowState.Decisions.Answers
        };
    }

    /**
     * Gets the last step result from the flow context
     * 
     * @private
     */
    private getLastStepResult(flowState: FlowExecutionState): unknown {
        if (flowState.executionPath.length === 0) return null;
        
        const lastStepId = flowState.executionPath[flowState.executionPath.length - 1];
        return flowState.stepResults.get(lastStepId) || null;
    }
    
    /**
     * Helper to set a value on a target object, supporting array append syntax.
     * If key ends with '[]', the value is pushed to an array (auto-initialized if needed).
     *
     * @private
     */
    private setMappedValue(
        target: Record<string, unknown>,
        key: string,
        value: unknown
    ): void {
        const isArrayAppend = key.endsWith('[]');
        const actualKey = isArrayAppend ? key.slice(0, -2) : key;

        if (isArrayAppend) {
            // Initialize array if it doesn't exist
            if (!(actualKey in target)) {
                target[actualKey] = [];
            }

            // Validate it's actually an array
            if (!Array.isArray(target[actualKey])) {
                throw new Error(
                    `Cannot append to '${actualKey}': target is not an array. ` +
                    `Use '${actualKey}' without [] suffix for property update.`
                );
            }

            // Append the value
            (target[actualKey] as unknown[]).push(value);
        } else {
            // Standard property assignment
            target[actualKey] = value;
        }
    }

    /**
     * Applies action output mapping to update the payload and extract special fields.
     *
     * Special fields ($message, $reasoning, $confidence) are prefixed with $ and are not
     * added to the payload. Instead, they are stored separately in FlowExecutionState
     * for use in the final response.
     *
     * @private
     * @returns Object with payloadChange and specialFields
     */
    private applyActionOutputMapping<P>(
        actionResult: Record<string, unknown>,
        _payload: P,
        mappingConfig: string
    ): { payloadChange: AgentPayloadChangeRequest<P> | null; specialFields?: { message?: string; reasoning?: string; confidence?: number } } {
        try {
            const mapping: ActionOutputMapping = JSON.parse(mappingConfig);
            const updateObj: Record<string, unknown> = {};
            const specialFields: { message?: string; reasoning?: string; confidence?: number } = {};

            for (const [outputParam, payloadPath] of Object.entries(mapping)) {
                let value: unknown;

                if (outputParam === '*') {
                    value = actionResult;
                } else if (outputParam.includes('.')) {
                    // Support dot notation for nested property access (e.g., "AgentSpec.ID")
                    const parts = outputParam.split('.');
                    value = actionResult;

                    for (const part of parts) {
                        if (value && typeof value === 'object' && !Array.isArray(value)) {
                            // Case-insensitive lookup at each level
                            const actualKey = Object.keys(value as Record<string, unknown>).find(
                                key => key.toLowerCase() === part.toLowerCase()
                            );
                            value = actualKey ? (value as Record<string, unknown>)[actualKey] : undefined;
                        } else {
                            value = undefined;
                            break;
                        }
                    }
                } else {
                    // Simple case-insensitive lookup for non-dotted output parameters
                    const actualKey = Object.keys(actionResult).find(
                        key => key.toLowerCase() === outputParam.toLowerCase()
                    );
                    value = actualKey ? actionResult[actualKey] : undefined;
                }

                if (value !== undefined) {
                    // Check if this is a special field mapping (starts with $)
                    if (payloadPath.startsWith('$')) {
                        const fieldName = payloadPath.substring(1).toLowerCase();
                        // Store in special fields instead of payload
                        if (fieldName === 'message' && typeof value === 'string') {
                            specialFields.message = value;
                        } else if (fieldName === 'reasoning' && typeof value === 'string') {
                            specialFields.reasoning = value;
                        } else if (fieldName === 'confidence' && typeof value === 'number') {
                            specialFields.confidence = value;
                        }
                        // Ignore unknown special fields with warning
                        else {
                            LogError(`Unknown special field in ActionOutputMapping: ${payloadPath}. Valid special fields are: $message, $reasoning, $confidence`);
                        }
                    } else {
                        // Regular payload mapping
                        // Strip optional leading "payload." prefix so both "customerData" and "payload.customerData" map to payload.customerData
                        const normalizedPayloadPath = payloadPath.toLowerCase().startsWith('payload.')
                            ? payloadPath.slice('payload.'.length)
                            : payloadPath;
                        // Parse the path and build nested object
                        const pathParts = normalizedPayloadPath.split('.');
                        let current = updateObj;

                        for (let i = 0; i < pathParts.length - 1; i++) {
                            const part = pathParts[i];
                            // Remove [] suffix for intermediate path parts
                            const cleanPart = part.endsWith('[]') ? part.slice(0, -2) : part;
                            if (!(cleanPart in current)) {
                                current[cleanPart] = {};
                            }
                            current = current[cleanPart] as Record<string, unknown>;
                        }

                        // Use helper to support array append on final path part
                        this.setMappedValue(current, pathParts[pathParts.length - 1], value);
                    }
                }
            }

            const payloadChange = Object.keys(updateObj).length > 0
                ? { updateElements: updateObj as Partial<P> }
                : null;

            return {
                payloadChange,
                specialFields: Object.keys(specialFields).length > 0 ? specialFields : undefined
            };
        } catch (error) {
            LogError(`Failed to parse ActionOutputMapping: ${error.message}`);
            return { payloadChange: null };
        }
    }
    
    /**
     * Creates a BaseAgentNextStep for a flow node.
     *
     * If the node is in agentTypeParams.skipSteps, the step is marked as skipped
     * and we immediately evaluate paths to find the next step.
     *
     * @private
     */
    private async createStepForFlowNode<P>(
        params: ExecuteAgentParams<P>,
        node: MJAIAgentStepEntity,
        payload: P,
        flowState: FlowExecutionState
    ): Promise<BaseAgentNextStep<P>> {
        // THE CHOKE POINT. Every in-run traversal path (initial step, next step, and the
        // post-action/post-sub-agent re-evaluation) turns a flow node into an executable step
        // here, and nowhere else. Guarding here is what keeps a dispatched run off the walker.
        this.refuseUnlessInRun(flowState, `step '${node.Name}'`);

        // Check if this step should be skipped
        const flowParams = params.agentTypeParams as FlowAgentExecuteParams | undefined;
        if (flowParams?.skipSteps && flowParams.skipSteps.some(s => UUIDsEqual(s.ID, node.ID))) {
            LogStatus(`Flow Agent: Skipping step '${node.Name}' (via agentTypeParams.skipSteps)`);

            // Update flow state to mark this as current step (for path evaluation)
            flowState.currentStepId = node.ID;

            // Mark the step as completed (skipped)
            flowState.completedStepIds.add(node.ID);
            flowState.executionPath.push(node.ID);

            // Store a skip marker as the step result
            flowState.stepResults.set(node.ID, { skipped: true, stepName: node.Name });

            // A skipped Decision step answered nothing, so every condition that reads it holds.
            if (node.StepType === 'Decision') {
                this.recordDecisionOutcome(flowState, node, { Status: 'Skipped' });
            }

            // Find the next step by evaluating paths from this skipped step
            const selection = await this.getValidPaths(node.ID, payload, flowState, params);
            if (selection.HoldReason) {
                return this.stopOnHeldPath(node.ID, selection.HoldReason, payload, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
            }
            const paths = selection.Paths;

            if (paths.length === 0) {
                // No more paths - flow is complete
                return this.createSuccessStep({
                    message: `Flow completed after skipping step '${node.Name}' - no more paths to follow`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            // Get the destination step for the highest priority path
            const nextStep = await this.getStepById(paths[0].DestinationStepID, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);

            if (!nextStep) {
                return this.createNextStep('Failed', {
                    errorMessage: `Destination step not found after skipping '${node.Name}': ${paths[0].DestinationStepID}`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            // Recursively create the step for the next node (which may also be skipped)
            return await this.createStepForFlowNode(params, nextStep, payload, flowState);
        }

        // Update flow state to mark this as current step
        flowState.currentStepId = node.ID;

        switch (node.StepType) {
            case 'Action':
                if (!node.ActionID) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Action step '${node.Name}' has no ActionID`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }
                
                // Need to get the action name
                const actionName = await this.getActionName(node.ActionID, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
                
                
                if (!actionName) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Action not found for step '${node.Name}'`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }
                
                // Preserve the provider-scoped ActionID alongside the action name (Astra R9-H1)
                const baseStep = this.createNextStep<P>('Actions', {
                    actions: [{
                        name: actionName,
                        params: {}, // Future: support parameter mapping
                        actionId: node.ActionID,
                    } as AgentAction & { actionId?: string }],
                    terminate: false,
                    newPayload: payload,
                    previousPayload: payload
                });
                
                // Store the mapping config in a special property for later use
                // Always set stepId for action steps so PreProcessActionStep can access step entity
                (baseStep as Record<string, unknown>).stepId = node.ID;
                
                if (node.ActionOutputMapping) {
                    (baseStep as Record<string, unknown>).actionOutputMapping = node.ActionOutputMapping;
                }
                
                return baseStep;
                
            case 'Sub-Agent':
                if (!node.SubAgentID) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Sub-Agent step '${node.Name}' has no SubAgentID`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }

                // Need to get the sub-agent name
                const subAgentName = await this.getAgentName(node.SubAgentID, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
                if (!subAgentName) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Sub-Agent not found for step '${node.Name}'`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }

                // Use node description to define the sub-agent's task
                // The full conversation history is preserved in params.conversationMessages
                // and will be available to the sub-agent through BaseAgent.ExecuteSubAgent()
                // Propagate context to sub-agent so it has access to runtime configuration,
                // API keys, environment settings, etc. from the parent agent
                return this.createNextStep('Sub-Agent', {
                    subAgent: {
                        name: subAgentName,
                        message: node.Description || '',
                        terminateAfter: false,
                        context: params.context // Propagate runtime context to sub-agent
                    },
                    terminate: false,
                    newPayload: payload,
                    previousPayload: payload
                });
                
            case 'Prompt':
                // For prompt steps, we use Retry with a special marker
                // The base agent will need to handle this case
                if (!node.PromptID) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Prompt step '${node.Name}' has no PromptID`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }

                const retryStep: FlowAgentNextStep<P> = {
                    step: 'Retry',
                    message: node.Description || 'Executing prompt step for flow decision',
                    terminate: false,
                    // Special marker for flow prompt steps
                    flowPromptStepId: node.PromptID,
                    newPayload: payload,
                    previousPayload: payload
                };
                return retryStep;

            case 'ForEach':
                return await this.convertForEachStepToOperation(node, payload, flowState, params);

            case 'While':
                return await this.convertWhileStepToOperation(node, payload, flowState, params);

            case 'Decision':
                return this.createDecisionStep(node, payload, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);

            case 'Human':
                // A Human step waits for a person, which only the task-graph dispatcher can do: it
                // parks the task until someone answers. Workflows combining Custom steps with
                // dispatcher-only steps (Human, Wait, External, ForEach+enqueue) are refused up front
                // before step 1; non-Custom in-run runs (e.g. sub-agent runs) refuse lazily here only
                // if the run actually reaches the Human step (#4621).
                return this.stopFlow(
                    `Workflow '${params.agent.Name}' reached Human step '${node.Name}', which this run cannot ` +
                    `execute: Human steps wait for a person and run only on the task-graph dispatcher. Run the ` +
                    `workflow as a top-level run with executionMode 'dispatch' (the default for a top-level run).`,
                    payload
                );

            case 'Custom': {
                let parsedConfig: Record<string, unknown> | undefined;
                if (typeof node.Configuration === 'string' && node.Configuration.trim().length > 0) {
                    try {
                        const raw = JSON.parse(node.Configuration) as unknown;
                        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                            const safe: Record<string, unknown> = {};
                            for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
                                if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
                                safe[k] = v;
                            }
                            parsedConfig = safe;
                        }
                    } catch {
                        return this.createNextStep('Failed', {
                            errorMessage: `Custom flow step '${node.Name}' has invalid JSON in Configuration`,
                            newPayload: payload,
                            previousPayload: payload
                        });
                    }
                }
                const configuredKey = typeof parsedConfig?.['stepType'] === 'string'
                    ? (parsedConfig['stepType'] as string)
                    : null;
                const policy =
                    (node.StepTypeID
                        ? AgentStepTypeRegistry.Instance.ResolveEffectivePolicyByID(node.StepTypeID)
                        : null) ??
                    (configuredKey ? AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(configuredKey) : null);
                if (!policy || policy.IsBuiltIn || !AgentStepTypeRegistry.Instance.DoesStepApplyToAgentType(policy.AppliesTo, 'Flow')) {
                    return this.createNextStep('Failed', {
                        errorMessage: `Custom flow step '${node.Name}' could not resolve an active non-built-in Flow-compatible custom step type (StepTypeID=${node.StepTypeID ?? 'null'})`,
                        newPayload: payload,
                        previousPayload: payload
                    });
                }
                return this.createNextStep(policy.StepKey, {
                    ...(policy.StepTypeID ? { stepTypeID: policy.StepTypeID } : {}),
                    ...(parsedConfig ? { customStepData: parsedConfig } : {}),
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            default:
                return this.createNextStep('Failed', {
                    errorMessage: `Unknown step type: ${node.StepType}`,
                    newPayload: payload,
                    previousPayload: payload
                });
        }
    }
    
    
    /**
     * Gets action name by ID
     * 
     * @private
     */
    private async getActionName(actionId: string, provider?: IMetadataProvider, contextUser?: UserInfo): Promise<string | null> {
        const action = GetFlowStepActionsForProvider(provider, contextUser).find(a => UUIDsEqual(a.ID, actionId));
        return action?.Name || null;
    }

    /**
     * Gets agent name by ID
     *
     * @private
     */
    private async getAgentName(agentId: string, provider?: IMetadataProvider, contextUser?: UserInfo): Promise<string | null> {
        const agent = GetFlowStepCatalogForProvider(provider, contextUser).Agents.find(a => UUIDsEqual(a.ID, agentId));
        return agent?.Name || null;
    }

    /**
     * Turns a Decision step into the `'Decision'` next step BaseAgent runs.
     *
     * The same hand-off a Prompt step makes with its marker: the walker does not call a model
     * itself. BaseAgent runs the request through its own decision execution, so the call gets the
     * prompt default, state resolution and error handling every agent decision gets, and is logged
     * as a `Decision` run step. The answers come back to {@link completeDecisionStep}.
     *
     * A configuration that cannot be read, or a prompt that no longer exists, ends the run: the
     * dispatched path refuses the same flow before it starts.
     *
     * A state the dispatched path refuses — missing, or empty, `{}` and whitespace-only text
     * included — is refused here by the same rule (`ResolveDecisionState`), before any model is
     * asked. The step then fails as a failed call does, so its recovery path runs.
     */
    private createDecisionStep<P>(node: MJAIAgentStepEntity, payload: P, provider?: IMetadataProvider, contextUser?: UserInfo): BaseAgentNextStep<P> {
        const read = ReadFlowDecisionStepConfiguration(node.Configuration);
        if ('Error' in read) {
            return this.stopFlow(`Decision step "${node.Name}" cannot run: ${read.Error}.`, payload);
        }
        const promptName = this.decisionPromptName(node, provider, contextUser);
        if (promptName === null) {
            return this.stopFlow(
                `Decision step "${node.Name}" refers to a prompt that no longer exists (${node.PromptID}). ` +
                `Point it at an existing one, or clear it to use the Default Decision prompt.`,
                payload
            );
        }

        const { key, state, questions } = read.Config;
        const resolved = ResolveDecisionState(state, payload);
        if ('ErrorMessage' in resolved) {
            return this.decisionNotAsked(key, resolved.ErrorMessage, payload);
        }
        return this.createNextStep<P>('Decision', {
            decisions: [{ id: key, state: state ?? 'payload', questions }],
            ...(promptName ? { decisionPromptName: promptName } : {}),
            newPayload: payload,
            previousPayload: payload
        });
    }

    /**
     * A Decision step that is not asked, handed back the way BaseAgent hands back a failed call: a
     * `'Retry'` carrying one failed result. {@link completeDecisionStep} then fails the step, so a
     * condition reading its answers holds or is passed over, and its recovery path is taken, as
     * after any failed call. No model is asked and no Decision run step is logged; the dispatched
     * path logs none for a step it does not ask either.
     */
    private decisionNotAsked<P>(key: string, reason: string, payload: P): BaseAgentNextStep<P> {
        return this.createNextStep<P>('Retry', {
            decisionResults: [{ id: key, success: false, error: `it was not asked: ${reason}` }],
            newPayload: payload,
            previousPayload: payload
        });
    }

    /**
     * A Decision step's prompt by name: `undefined` when it has none (BaseAgent then uses
     * `Default Decision`), `null` when the prompt it names is gone.
     */
    private decisionPromptName(node: MJAIAgentStepEntity, provider?: IMetadataProvider, contextUser?: UserInfo): string | undefined | null {
        if (!node.PromptID) return undefined;
        return GetFlowStepCatalogForProvider(provider, contextUser).Prompts.find(p => UUIDsEqual(p.ID, node.PromptID))?.Name ?? null;
    }

    /**
     * Records what the current Decision step answered, and turns BaseAgent's `'Retry'` into the
     * step's outcome.
     *
     * A call that succeeded makes the step `'Success'`; one that failed makes it `'Failed'`, so a
     * failed decision takes the same recovery handling as any failed step: the paths that read its
     * answers are passed over, and a recovery path is taken whatever its rank.
     *
     * @param payload the payload the step hands on, which is its `stepResult.result`
     */
    private completeDecisionStep<P>(
        step: BaseAgentNextStep<P>,
        flowState: FlowExecutionState,
        payload: P
    ): { Next: BaseAgentNextStep<P>; StepResult: FlowDecisionStepResult<P> } {
        const node = flowState.currentStepId ? GetFlowStepCatalogForProvider(flowState.provider, flowState.contextUser).GetAgentStepByID(flowState.currentStepId) : null;
        const result = step.decisionResults?.[0];
        const answers = result?.success && result.answers && !Array.isArray(result.answers) ? result.answers : null;
        const outcome: FlowDecisionOutcome = answers
            ? { Status: 'Complete', Answers: answers }
            : { Status: 'Failed', ErrorMessage: result?.error || 'the decision returned no answers' };
        if (node) this.recordDecisionOutcome(flowState, node, outcome);

        if (outcome.Status === 'Complete') {
            return {
                Next: { ...step, step: 'Success' },
                StepResult: { Success: true, step: 'Success', result: payload }
            };
        }
        const errorMessage = `Decision step "${node?.Name ?? flowState.currentStepId}" failed: ${outcome.ErrorMessage}`;
        return {
            Next: { ...step, step: 'Failed', errorMessage },
            StepResult: { Success: false, step: 'Failed', result: payload }
        };
    }

    /**
     * Puts a Decision step's answers into the flow state under its key, replacing any it gave on an
     * earlier visit. The shared answer rules decide which are usable and say why the rest are not.
     */
    private recordDecisionOutcome(flowState: FlowExecutionState, node: MJAIAgentStepEntity, outcome: FlowDecisionOutcome): void {
        const read = ReadFlowDecisionStepConfiguration(node.Configuration);
        // A step whose settings cannot be read has no key, so nothing can name it: a condition that
        // tries still holds, on "no Decision step has answered".
        if ('Error' in read) return;

        const run = {
            Name: node.Name,
            Status: outcome.Status,
            ErrorMessage: outcome.Status === 'Failed' ? outcome.ErrorMessage : null
        };
        const given = outcome.Status === 'Complete' ? outcome.Answers : {};
        const resolved = ResolveDecisionStepAnswers(run, read.Config.questions, given);
        flowState.Decisions = withDecisionStep(flowState.Decisions, read.Config, resolved);
        if (outcome.Status === 'Failed') flowState.FailedDecisionKeys.add(read.Config.key);
        else flowState.FailedDecisionKeys.delete(read.Config.key);
    }
    
    /**
     * Processes action results and applies output mapping if configured
     * This should be called by BaseAgent after action execution
     * 
     * @public
     */
    public ProcessActionResult<P>(
        actionResult: Record<string, unknown>,
        _stepId: string,
        outputMapping?: string,
        currentPayload?: P
    ): AgentPayloadChangeRequest<P> | null {
        if (!outputMapping) {
            return null;
        }

        const result = this.applyActionOutputMapping(actionResult, currentPayload || {} as P, outputMapping);
        // Note: Special fields are ignored in this legacy method
        // Use PostProcessActionStep for full special field support
        return result.payloadChange;
    }

    /** @deprecated Use {@link ProcessActionResult}. */
    public processActionResult<P>(
        actionResult: Record<string, unknown>,
        _stepId: string,
        outputMapping?: string,
        currentPayload?: P
    ): AgentPayloadChangeRequest<P> | null {
        return this.ProcessActionResult(actionResult, _stepId, outputMapping, currentPayload);
    }
    
    /**
     * Override of BaseAgentType's PreProcessActionStep to handle Flow-specific input mapping.
     * 
     * This method checks if the current step has action input mapping configured
     * and applies it to map payload values or static values to action input parameters.
     * 
     * @override
     * @param {AgentAction[]} actions - The actions that will be executed (modified in place)
     * @param {P} currentPayload - The current payload
     * @param {BaseAgentNextStep<P>} currentStep - The current step being executed
     * 
     * @returns {Promise<void>} Actions are modified in place
     * 
     * @since 2.76.0
     */
    public async PreProcessActionStep<P = any, ATS = any>(
        actions: AgentAction[],
        currentPayload: P,
        agentTypeState: ATS,
        currentStep: BaseAgentNextStep<P>,
        params?: ExecuteAgentParams<P>
    ): Promise<void> {
        // Try to find the flow state and use its payload if available
        const stepMetadata = currentStep as Record<string, unknown>;
        const stepId = stepMetadata.stepId as string | undefined;
                
        if (!stepId || actions.length === 0) {
            // No step ID or no actions to process
            return;
        }
        
        // Get the AIAgentStep from cached metadata
        const fsState = agentTypeState as FlowExecutionState | undefined;
        const stepEntity = GetFlowStepCatalogForProvider(fsState?.provider ?? params?.provider, fsState?.contextUser ?? params?.contextUser).GetAgentStepByID(stepId);
        
        if (!stepEntity) {
            LogError(`Failed to find AIAgentStep for input mapping: ${stepId}`);
            return;
        }
        
        if (!stepEntity.ActionInputMapping) {
            // No input mapping configured
            return;
        }
        
        // For flow agents, we currently only support single action steps with input mapping
        // Future enhancement: support mapping to multiple actions
        if (actions.length > 1) {
            LogError('Flow agent action input mapping currently only supports single action steps');
            return;
        }
        
        try {
            // Parse the input mapping configuration
            // Expected format: { "paramName": "payload.path.to.value" | "static:value" | 123 | true }
            let inputMapping: Record<string, unknown>;
            
            if (typeof stepEntity.ActionInputMapping === 'string') {
                // ActionInputMapping is a JSON string - parse it
                inputMapping = JSON.parse(stepEntity.ActionInputMapping);
            } else if (typeof stepEntity.ActionInputMapping === 'object' && stepEntity.ActionInputMapping !== null) {
                // ActionInputMapping is already an object - use it directly
                inputMapping = stepEntity.ActionInputMapping as Record<string, unknown>;
            } else {
                // ActionInputMapping is null or invalid
                LogError(`Invalid ActionInputMapping format for step ${stepEntity.Name}: ${stepEntity.ActionInputMapping}`);
                return;
            }
            
            
            const action = actions[0];
            
            // Initialize params if not present
            if (!action.params) {
                action.params = {};
            }
            
            
            // Apply each mapping
            for (const [paramName, mappingValue] of Object.entries(inputMapping)) {
                // Use recursive resolution to handle nested objects, arrays, and primitive values
                const resolvedValue = this.resolveNestedValue(mappingValue, currentPayload, params);
                
                // Set the parameter value
                action.params[paramName] = resolvedValue;
            }
            
            if (IsVerboseLoggingEnabled()) {
                console.log(`Applied action input mapping for step ${stepEntity.Name}:`, action.params);
            }
        } catch (error) {
            LogError(`Failed to apply action input mapping: ${error.message}`);
        }
    }
    
    /**
     * Helper method to get a value from a nested object path
     * Supports both dot notation (obj.prop) and array indexing (arr[0])
     *
     * @private
     */
    private getValueFromPath(obj: any, path: string): unknown {
        const parts = path.split('.');
        let current = obj;

        for (const part of parts) {
            if (!part) continue;

            // Check if this part contains array indexing like "arrayName[0]"
            const arrayMatch = part.match(/^([^[]+)\[(\d+)\]$/);

            if (arrayMatch) {
                // Extract array name and index
                const arrayName = arrayMatch[1];
                const index = parseInt(arrayMatch[2], 10);

                // Navigate to the array
                if (current && typeof current === 'object' && arrayName in current) {
                    current = current[arrayName];

                    // Access the array element
                    if (Array.isArray(current) && index >= 0 && index < current.length) {
                        current = current[index];
                    } else {
                        return undefined;
                    }
                } else {
                    return undefined;
                }
            } else {
                // Regular property access
                if (current && typeof current === 'object' && part in current) {
                    current = current[part];
                } else {
                    return undefined;
                }
            }
        }

        return current;
    }
    
    /**
     * Recursively resolves payload, static, data, context, and conversation references in nested objects.
     *
     * Supported prefixes:
     * - `payload.path.to.value` - reads from persistent payload
     * - `static:value` - literal static value
     * - `data.path.to.value` - reads from params.data (template data)
     * - `context.path.to.value` - reads from params.context (runtime context, e.g., API keys, environment)
     * - `conversation[N].content` - reads from conversation messages
     *
     * @private
     */
    private resolveNestedValue(value: unknown, currentPayload: unknown, params?: ExecuteAgentParams): unknown {
        if (typeof value === 'string') {
            // Handle string values with payload/static/data/context/conversation resolution (case-insensitive)
            const trimmedValue = value.trim();

            // Check for conversation message references
            if (ConversationMessageResolver.isConversationReference(trimmedValue) && params?.conversationMessages) {
                return ConversationMessageResolver.resolve(trimmedValue, params.conversationMessages);
            } else if (trimmedValue.toLowerCase().startsWith('static:')) {
                return value.substring(value.indexOf(':') + 1);
            } else if (trimmedValue.toLowerCase().startsWith('payload.')) {
                const pathStart = value.indexOf('.') + 1;
                const path = value.substring(pathStart);
                return this.getValueFromPath(currentPayload, path);
            } else if (trimmedValue.toLowerCase().startsWith('data.') && params?.data) {
                const pathStart = value.indexOf('.') + 1;
                const path = value.substring(pathStart);
                return this.getValueFromPath(params.data, path);
            } else if (trimmedValue.toLowerCase().startsWith('context.') && params?.context) {
                // NEW: Support context. prefix for accessing runtime context
                // This allows action input mappings to reference API keys, environment settings, etc.
                const pathStart = value.indexOf('.') + 1;
                const path = value.substring(pathStart);
                return this.getValueFromPath(params.context, path);
            } else {
                return value;
            }
        } else if (Array.isArray(value)) {
            // Handle arrays - recursively resolve each element
            return value.map(item => this.resolveNestedValue(item, currentPayload, params));
        } else if (value && typeof value === 'object') {
            // Handle objects - recursively resolve each property
            const resolvedObj: Record<string, unknown> = {};
            for (const [key, val] of Object.entries(value)) {
                resolvedObj[key] = this.resolveNestedValue(val, currentPayload, params);
            }
            return resolvedObj;
        } else {
            // Handle primitives (numbers, booleans, null, undefined)
            return value;
        }
    }
    
    /**
     * Override of BaseAgentType's PostProcessActionStep to handle Flow-specific logic.
     * 
     * This method checks if the current step has action output mapping configured
     * and applies it to update the payload accordingly.
     * 
     * @override
     * @param {ActionResult[]} actionResults - The results from action execution
     * @param {AgentAction[]} actions - The actions that were executed
     * @param {P} currentPayload - The current payload
     * @param {BaseAgentNextStep<P>} currentStep - The current step being executed
     * 
     * @returns {Promise<AgentPayloadChangeRequest<P> | null>} Payload changes from output mapping
     */
    public async PostProcessActionStep<P = any, ATS = any>(
        actionResults: ActionResult[],
        actions: AgentAction[],
        currentPayload: P,
        agentTypeState: ATS,
        currentStep: BaseAgentNextStep<P>
    ): Promise<AgentPayloadChangeRequest<P> | null> {
        // Check if this step has action output mapping configured
        const stepMetadata = currentStep as Record<string, unknown>;
        const outputMapping = stepMetadata.actionOutputMapping as string | undefined;
        const stepId = stepMetadata.stepId as string | undefined;
        
        if (!outputMapping || !stepId || actionResults.length === 0) {
            // No mapping configured or no results to process
            return null;
        }
        
        // For flow agents, we currently only support single action steps with output mapping
        // Future enhancement: support mapping from multiple actions
        if (actionResults.length > 1) {
            LogError('Flow agent action output mapping currently only supports single action steps');
            return null;
        }
        
        // Extract output parameters from the action result
        const actionResult = actionResults[0];
        const outputParams: Record<string, unknown> = {};

        // Seed with properties from actionResult.Result (e.g., Message, ResultCode, Success)
        if (actionResult.Result && typeof actionResult.Result === 'object') {
            for (const [key, val] of Object.entries(actionResult.Result)) {
                outputParams[key] = val;
            }
        }
        
        // Filter for output parameters (Type === 'Output' or 'Both'), overriding Result fields when present
        if (actionResult.Params) {
            for (const param of actionResult.Params) {
                if (param.Type === 'Output' || param.Type === 'Both') {
                    outputParams[param.Name] = param.Value;
                }
            }
        }
        
        // Apply the mapping using our existing method
        const result = this.applyActionOutputMapping(outputParams, currentPayload, outputMapping);
        const payloadChange = result.payloadChange;

        // Store special fields in flow state for later use
        const flowState = agentTypeState as FlowExecutionState;
        if (result.specialFields) {
            if (!flowState.specialFields) {
                flowState.specialFields = {};
            }
            // Merge special fields (later values override earlier ones)
            Object.assign(flowState.specialFields, result.specialFields);
        }

        // Update flow state with the modified payload
        // This ensures the payload persists when DetermineNextStep is called again
        if (payloadChange && payloadChange.updateElements) {
            const existingPayload = currentPayload || {};

            // Apply the payload change using PayloadManager's merge capabilities
            const mergeResult = this._payloadManager.applyAgentChangeRequest(
                existingPayload,
                payloadChange,
                {
                    logChanges: false,
                    verbose: IsVerboseLoggingEnabled()
                }
            );

            // Log any warnings if present
            if (mergeResult.warnings && mergeResult.warnings.length > 0) {
                LogError(`Warnings during payload merge in flow state: ${mergeResult.warnings.join(', ')}`);
            }
        }

        return payloadChange;
    }

    /**
     * Decides where this flow runs, records the decision, and returns its first step.
     *
     * **The rule: a run that needs the flow's result runs in-process; everything else is
     * dispatched.** A dispatched flow submits a task graph and returns before any step has run.
     * That is right for a person starting a workflow, and wrong for anything that consumes the
     * result: a parent agent, or an API handler answering its client. Those callers get the in-run
     * walker, which returns the flow's final payload. See {@link FlowExecutionMode}.
     *
     * The decision is made once, here, and stored on the run's {@link FlowExecutionState}. Every
     * later hook reads it, and BaseAgent records it on the run through
     * {@link DescribeExecutionRouting}.
     *
     * @param {ExecuteAgentParams} params - The full execution parameters
     * @returns The first in-run step, or the `Tasks` step carrying the compiled graph
     *
     * @override
     * @since 2.76.0
     */
    public async DetermineInitialStep<P = any, ATS = any>(params: ExecuteAgentParams<P>, payload: P, agentTypeState: ATS): Promise<BaseAgentNextStep<P> | null> {
        const flowState = agentTypeState as FlowExecutionState;
        const flowParams = params.agentTypeParams as FlowAgentExecuteParams | undefined;

        // A sub-agent that asks to be dispatched would return to its parent before doing any work,
        // and the parent would carry on as though it had. Refused rather than silently run in-run,
        // because the caller asked for something specific.
        if (params.parentRun && flowParams?.executionMode === 'dispatch') {
            return this.createNextStep('Failed', {
                errorMessage:
                    `'${params.agent.Name}' was started as a sub-agent with executionMode 'dispatch'. A dispatched ` +
                    `workflow returns as soon as its steps are scheduled, so the calling agent would continue before ` +
                    `any of the work had happened. Omit executionMode, or set it to 'inRun'.`
            });
        }

        this.applyExecutionMode(flowState, params, flowParams);
        LogStatus(`Flow Agent '${params.agent.Name}': executionMode '${flowState.executionMode}' (${flowState.executionModeReason})`);

        return flowState.executionMode === 'inRun'
            ? this.determineInitialStepInRun(params, payload, flowState)
            : this.determineInitialStepForDispatch(params, payload, flowParams);
    }

    /**
     * Stores the run's execution mode and the reason for it on the flow state.
     *
     * An explicit `'inRun'` wins. Otherwise a sub-agent run is in-run, because its parent consumes
     * the result. That covers Sub-Agent tasks inside a dispatched graph too: the task-graph agent
     * runner passes the submitting run as `parentRun`, so a flow nested in a flow returns its result
     * to the task that started it.
     *
     * @private
     */
    private applyExecutionMode<P>(
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<P>,
        flowParams: FlowAgentExecuteParams | undefined
    ): void {
        const resolved = ResolveFlowExecutionMode(
            flowState.agentId,
            Boolean(params.parentRun),
            flowParams?.executionMode,
            flowState.provider ?? params.provider,
            flowState.contextUser ?? params.contextUser,
        );
        flowState.executionMode = resolved.Mode;
        flowState.executionModeReason = resolved.Reason;
    }

    /**
     * Records which engine ran this flow and why, as a `Decision` step on the run.
     *
     * @override
     * @since 6.1.3
     */
    public override DescribeExecutionRouting<ATS>(agentTypeState: ATS): AgentTypeExecutionRouting | null {
        const flowState = agentTypeState as FlowExecutionState;
        if (!flowState?.executionModeReason) return null;

        const label = flowState.executionMode === 'inRun' ? 'in this run' : 'on the task-graph dispatcher';
        return {
            StepName: `Workflow runs ${label}`,
            Reason: flowState.executionModeReason,
            Detail: { executionMode: flowState.executionMode }
        };
    }

    /**
     * Compiles the flow and hands it to the task-graph dispatcher (C1.3).
     *
     * The agent does not walk its own graph in this mode. It compiles its persisted steps and paths
     * into a `TaskGraphSpec` and returns a `Tasks` step, which `BaseAgent.executeTasksStep` submits
     * and detaches from. Claiming, conditions, exclusive choice, skip cascade, retry and failure
     * semantics all belong to the dispatcher from there.
     *
     * **Compile failures are authoring failures, and are reported as such.** A flow with no
     * starting step or a loop in it is something the user can fix in the editor, so the message
     * names the step and the problem rather than reporting an internal error.
     *
     * **The run's payload is the starting steps' input** ({@link SeedStartingSteps}). The dispatcher
     * runs from the Task rows alone, so a payload left on this run would reach no step: the workflow
     * would complete having worked on nothing, which is what a scheduled workflow's starting payload
     * used to do.
     *
     * @private
     */
    private determineInitialStepForDispatch<P>(
        params: ExecuteAgentParams<P>,
        payload: P,
        flowParams: FlowAgentExecuteParams | undefined
    ): BaseAgentNextStep<P> {
        // Starting part-way through a flow means compiling a subgraph, which the dispatched model
        // does not do yet. Refusing loudly beats silently starting from the top, which would run
        // steps the caller explicitly asked to skip. In-run execution supports it.
        if (flowParams?.startAtStep) {
            return this.createNextStep('Failed', {
                errorMessage:
                    `Starting at a specific step ('${flowParams.startAtStep.Name}') is not supported when a workflow ` +
                    `runs on the task-graph dispatcher. Set agentTypeParams.executionMode to 'inRun', run the ` +
                    `workflow from its starting step, or split it so the portion you want is its own workflow.`
            });
        }

        // Skipping steps is the same kind of request: the dispatcher runs the whole compiled graph,
        // so ignoring the list would run the steps the caller asked to skip (#4625).
        if (flowParams?.skipSteps && flowParams.skipSteps.length > 0) {
            const names = flowParams.skipSteps.map(s => `'${s.Name}'`).join(', ');
            return this.createNextStep('Failed', {
                errorMessage:
                    `Skipping steps (${names}) is not supported when a workflow runs on the task-graph ` +
                    `dispatcher. Set agentTypeParams.executionMode to 'inRun', or remove the steps from the ` +
                    `workflow (or make them inactive) for this use.`
            });
        }

        const prepared = this.compileAndValidateFlow(params);
        if ('ErrorMessage' in prepared) {
            return this.createNextStep('Failed', { errorMessage: prepared.ErrorMessage });
        }

        if (!isNamedValues(payload)) {
            return this.createNextStep('Failed', {
                errorMessage:
                    `Workflow '${params.agent.Name}' was started with a payload that is ` +
                    `${Array.isArray(payload) ? 'an array' : `a ${typeof payload}`}. Its steps read their inputs by ` +
                    `name, so the payload must be an object, such as { "items": [...] }.`
            });
        }

        this.logCompiledGraph(params.agent.Name, prepared.Spec.tasks.length, prepared.Excluded);

        // 'Tasks' is not in the BaseAgentNextStep step union — it is non-terminal in the same sense
        // as 'ClientTools'/'Plan' (see that type's doc comment), and BaseAgent routes it to
        // executeTasksStep, whose terminal step is 'Success'.
        return {
            step: 'Tasks' as BaseAgentNextStep<P>['step'],
            terminate: false,
            taskGraph: { spec: SeedStartingSteps(prepared.Spec, { ...payload }), folded: false },
            previousPayload: payload,
            newPayload: payload
        };
    }

    /**
     * Compiles the flow and holds it to the checks `Submit` makes, or says why it cannot run.
     *
     * The dispatched path runs this before it submits, and the in-run walker before its first step
     * when the flow has a Decision step, so a flow one mode accepts the other cannot refuse — an
     * incomplete Choice fork, a decision read before it can answer, or one read through the payload
     * is refused in both. The refusal names the author's steps: a compiled graph's tempIds are step
     * IDs, and an incomplete fork, for one, is reported by its group, which is its origin's ID.
     */
    private compileAndValidateFlow<P>(
        params: ExecuteAgentParams<P>,
        allowCustomStepPlaceholders: boolean = false
    ): { Spec: TaskGraphSpec; Excluded: FlowCompileResult['Excluded'] } | { ErrorMessage: string } {
        return CompileAndValidateFlowAgent(
            params.agent.ID,
            params.agent.Name,
            params.agent.Description ?? undefined,
            params.agent.Isolation,
            { AllowCustomStepPlaceholders: allowCustomStepPlaceholders, Provider: params.provider, ContextUser: params.contextUser }
        );
    }

    /**
     * Logs what the compile produced.
     *
     * Excluded steps are reported, never dropped in silence: a user who disabled a step or left one
     * unconnected should be able to read that off the run rather than wonder why it did nothing.
     *
     * @private
     */
    private logCompiledGraph(
        agentName: string,
        taskCount: number,
        excluded: ReadonlyArray<{ StepID: string; Reason: string }>
    ): void {
        if (excluded.length > 0) {
            LogStatus(
                `Flow Agent '${agentName}': ${excluded.length} step(s) excluded from the run — ` +
                excluded.map((e) => `${e.StepID} (${e.Reason})`).join(', ')
            );
        }

        LogStatusEx({
            message: `Flow Agent '${agentName}': compiled ${taskCount} step(s) for dispatch`,
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled
        });
    }

    /**
     * The in-run walker's entry point, used when the run's mode is `'inRun'`.
     *
     * Honours `startAtStep`, which the dispatched path cannot. Apart from path selection, which now
     * goes through the shared `SelectOutgoingEdges` engine, the walker is the one MJ 5.x shipped.
     *
     * @private
     */
    private async determineInitialStepInRun<P = any, ATS = any>(params: ExecuteAgentParams<P>, payload: P, agentTypeState: ATS): Promise<BaseAgentNextStep<P> | null> {
        const flowState = agentTypeState as FlowExecutionState;
        const payloadToUse = payload || {} as P;

        // The compiler's own key check, over every active step: the walker can start anywhere
        // (startAtStep), so it cannot limit itself to what the entry reaches. A shared key would
        // leave a condition's `decisions.<key>` naming two steps, and the dispatched path refuses
        // the same flow before it starts.
        const activeSteps = GetFlowStepCatalogForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).GetAgentSteps(flowState.agentId, 'Active') ?? [];
        const duplicateKeys = CollectDecisionStepKeys(activeSteps).Errors;
        if (duplicateKeys.length > 0) {
            return this.stopFlow(
                `Workflow '${params.agent.Name}' cannot run:\n${FormatFlowCompileErrors({ Success: false, Errors: duplicateKeys, Excluded: [] })}`,
                payloadToUse
            );
        }

        // R5 Follow-up #3: refuse workflows combining in-process Custom steps with dispatcher-only
        // steps (Human / ForEach+Enqueue) up front rather than failing mid-flow with contradictory advice.
        const activeCustomSteps = activeSteps.filter(s => s.StepType === 'Custom');
        if (activeCustomSteps.length > 0) {
            const dispatcherOnly = FindDispatcherOnlyFlowSteps(activeSteps);
            if (dispatcherOnly.length > 0) {
                const customNames = activeCustomSteps.map(s => `'${s.Name}'`).join(', ');
                const dispNames = dispatcherOnly.map(s => `'${s.Name}'`).join(', ');
                return this.stopFlow(
                    `Workflow '${params.agent.Name}' combines in-process Custom step(s) (${customNames}) with ` +
                    `dispatcher-only step(s) (${dispNames}). Custom steps require executionMode 'inRun' while ` +
                    `${dispNames} require the task-graph dispatcher; split these into separate workflows.`,
                    payloadToUse
                );
            }
        }

        // A flow with a Decision step gets the dispatched path's whole check, once, before its first
        // step: an incomplete Choice fork ends the flow "successfully" on the option nobody drew a
        // path for, and in-run is the default mode for every sub-agent flow. So such a flow must be
        // one the dispatcher would accept — which also rules out a loop drawn with a path back. A
        // flow without a Decision step is walked as it always was.
        if (activeSteps.some(s => s.StepType === 'Decision')) {
            const prepared = this.compileAndValidateFlow(params, true);
            if ('ErrorMessage' in prepared) return this.stopFlow(prepared.ErrorMessage, payloadToUse);
        }

        // Check for startAtStep in agentTypeParams (FlowAgentExecuteParams)
        const flowParams = params.agentTypeParams as FlowAgentExecuteParams | undefined;
        if (flowParams?.startAtStep) {
            // Validate the step belongs to this agent
            const agentSteps = GetFlowStepCatalogForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).GetAgentSteps(flowState.agentId);
            const validStep = agentSteps.find(s => UUIDsEqual(s.ID, flowParams.startAtStep!.ID));

            if (!validStep) {
                return this.stopFlow(
                    `startAtStep '${flowParams.startAtStep.Name}' (ID: ${flowParams.startAtStep.ID}) does not belong to agent '${params.agent.Name}'`,
                    payloadToUse
                );
            }

            LogStatus(`Flow Agent: Starting at step '${validStep.Name}' (override via agentTypeParams.startAtStep)`);
            return await this.createStepForFlowNode(params, validStep, payloadToUse, flowState);
        }

        // Default behavior: start at the configured entry point(s)
        const startingSteps = await this.getStartingSteps(flowState.agentId, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);

        if (startingSteps.length === 0) {
            return this.stopFlow('No starting steps defined for flow agent', payloadToUse);
        }

        if (startingSteps.length > 1) {
            flowState.pendingStartStepIds = startingSteps.slice(1).map((s) => s.ID);
        }

        return await this.createStepForFlowNode(params, startingSteps[0], payloadToUse, flowState);
    }

    /**
     * Dequeues the next active uncompleted starting step when a workflow has multiple starting steps.
     *
     * @private
     */
    private async popNextPendingStartStep(flowState: FlowExecutionState): Promise<MJAIAgentStepEntity | null> {
        // Built once: nothing in this loop completes a step. A UUIDSet matches IDs case-insensitively.
        const completedStepIds = new UUIDSet(flowState.completedStepIds);
        while (flowState.pendingStartStepIds && flowState.pendingStartStepIds.length > 0) {
            const nextStartId = flowState.pendingStartStepIds.shift()!;
            if (completedStepIds.Has(nextStartId)) {
                continue;
            }
            const nextStartStep = await this.getStepById(nextStartId, flowState.provider, flowState.contextUser);
            if (nextStartStep && nextStartStep.Status === 'Active') {
                return nextStartStep;
            }
        }
        return null;
    }

    /**
     * When `nextStep` is a join step with uncompleted incoming prerequisites and additional
     * starting steps are still queued in `flowState.pendingStartStepIds`, defers `nextStep`
     * by re-queuing its ID after the remaining starting steps and advancing to the next
     * pending start step first.
     */
    private async deferJoinStepIfPendingStarts<P = unknown>(
        nextStep: MJAIAgentStepEntity,
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<P>,
        payload: P
    ): Promise<BaseAgentNextStep<P> | null> {
        if (!flowState.pendingStartStepIds || flowState.pendingStartStepIds.length === 0) {
            return null;
        }
        const completedStepIds = new UUIDSet(flowState.completedStepIds);
        const hasOtherPendingStep = flowState.pendingStartStepIds.some(
            (id) => !UUIDsEqual(id, nextStep.ID) && !completedStepIds.Has(id)
        );
        if (!hasOtherPendingStep) {
            return null;
        }

        const repo = new AIEngineGraphRepository(flowState.agentId, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
        const incomingOrigins = repo.GetIncomingEdges(nextStep.ID).map((e) => e.originNodeId);
        if (incomingOrigins.length <= 1) {
            return null;
        }
        const hasIncompleteJoinOrigin = incomingOrigins.some((originId) => !completedStepIds.Has(originId));
        if (!hasIncompleteJoinOrigin) {
            return null;
        }

        const pendingStart = await this.popNextPendingStartStep(flowState);
        if (!pendingStart) {
            return null;
        }

        if (!flowState.pendingStartStepIds.some((id) => UUIDsEqual(id, nextStep.ID))) {
            flowState.pendingStartStepIds.push(nextStep.ID);
        }
        return await this.createStepForFlowNode(params, pendingStart, payload, flowState);
    }

    /**
     * Pre-processes steps for flow agent types.
     * 
     * For Flow agents, 'Retry' after actions means evaluate paths from the current step
     * and continue the flow based on the updated payload. The only exception is when
     * executing a Prompt step within the flow, which should execute normally.
     * 
     * Also, 'Success' steps after sub-agents need to be evaluated in the same way as Retry after actions
     * 
     * @param {ExecuteAgentParams} params - The full execution parameters
     * @param {BaseAgentNextStep} step - The retry step that was returned
     * @param {P} payload - The current payload
     * @param {ATS} agentTypeState - The current agent type state
     * @returns {Promise<BaseAgentNextStep<P> | null>} The next flow step, or null for prompt execution
     * 
     * @override
     * @since 2.76.0
     */
    public async PreProcessNextStep<P = any, ATS = any>(
        params: ExecuteAgentParams<P>,
        step: BaseAgentNextStep<P>,
        payload: P,
        agentTypeState: ATS
    ): Promise<BaseAgentNextStep<P> | null> {
        // In-run: this is what advances the walker after an action, sub-agent or prompt returns.
        // Without it BaseAgent falls through to HandleStepFallback, which ends the run with Success
        // after the first step.
        if ((agentTypeState as FlowExecutionState).executionMode === 'inRun') {
            return this.preProcessNextStepInRun(params, step, payload, agentTypeState);
        }

        // Dispatched: null means "no custom handling". This method IS reached on the dispatched path
        // (the terminal Success after submission), so it must let that through rather than refuse.
        return null;
    }

    /**
     * The in-run walker's post-step hook, used when the run's mode is `'inRun'`.
     *
     * @private
     */
    private async preProcessNextStepInRun<P = any, ATS = any>(
        params: ExecuteAgentParams<P>,
        step: BaseAgentNextStep<P>,
        payload: P,
        agentTypeState: ATS
    ): Promise<BaseAgentNextStep<P> | null> {
        // we only want to do special processing for retry, success, or failed steps
        // Failed steps need to be evaluated for conditional failure paths
        if (step.step !== 'Retry' && step.step !== 'Success' && step.step !== 'Failed') {
            // Not a retry, success, or failed step - use default processing
            return null;
        }

        // Check if this is a special flow prompt step marker
        const flowStep = step as FlowAgentNextStep<P>;
        if (flowStep.flowPromptStepId) {
            // This is a prompt step in the flow, let it execute normally
            return null;
        }

        // Get the updated payload (after action execution)
        const payloadFromStep = payload || step.newPayload || params.payload || {} as P;
        const flowState = agentTypeState as FlowExecutionState;
        
        // CRITICAL FIX: Don't overwrite the flow state's payload if it already has accumulated data
        // The retry step only contains the action's output mapping result, not the full payload
        // If flow state already has a payload with more data, keep it
        let currentPayload = payloadFromStep;
        
        // We should have a current step ID from the flow state
        if (!flowState.currentStepId) {
            // A refusal before the first step ran (for example a startAtStep from another agent)
            // reaches here with no step to advance from. Ending the run on it keeps its message;
            // a new failure would replace it and be retried until the consecutive-failure cap (#4624).
            if (step.step === 'Failed') {
                return { ...step, terminate: true };
            }
            return this.createNextStep('Failed', {
                errorMessage: 'No current step in flow state after action execution',
                newPayload: currentPayload,
                previousPayload: currentPayload
            });
        }

        // A Decision step's answers come back on the 'Retry' BaseAgent returns after running it. They
        // are recorded first, so this step's paths, and every later step's, can read them. From here
        // on the step is its outcome: Success, or Failed when the call failed.
        const decision = step.decisionResults ? this.completeDecisionStep(step, flowState, currentPayload) : null;
        const finished = decision?.Next ?? step;

        // Store the step result so path conditions can access it via stepResult
        // The step parameter contains the result from the just-completed step (Sub-Agent, Action, or Prompt)
        flowState.stepResults.set(flowState.currentStepId, decision ? decision.StepResult : step);

        // Add to execution path if not already present
        if (!flowState.executionPath.includes(flowState.currentStepId)) {
            flowState.executionPath.push(flowState.currentStepId);
        }

        // Mark step as completed
        flowState.completedStepIds.add(flowState.currentStepId);

        // Find valid paths from current step using updated payload
        // Pass params to enable data/context access in path conditions (Phase 1)
        const selection = await this.getValidPaths(flowState.currentStepId, currentPayload, flowState, params);
        if (selection.HoldReason) {
            return this.stopOnHeldPath(flowState.currentStepId, selection.HoldReason, currentPayload, flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
        }
        const paths = selection.Paths;

        if (paths.length === 0) {
            // No valid paths found
            // If the previous step failed, propagate the failure with its error message
            if (finished.step === 'Failed') {
                LogStatusEx({
                    message: `⚠️ Flow Agent: Step failed with no recovery path. Error: ${finished.errorMessage || 'No error message'}`,
                    verboseOnly: false
                });
                return this.createNextStep('Failed', {
                    errorMessage: finished.errorMessage || 'Flow step failed with no recovery path',
                    newPayload: currentPayload,
                    previousPayload: currentPayload,
                    terminate: true
                });
            }

            // If this workflow has additional starting steps that have not run yet, advance to the next one
            const pendingStart = await this.popNextPendingStartStep(flowState);
            if (pendingStart) {
                return await this.createStepForFlowNode(params, pendingStart, currentPayload, flowState);
            }

            // Otherwise, flow completed successfully
            LogStatusEx({
                message: '✅ Flow Agent: Flow completed successfully - no more paths to follow',
                verboseOnly: true
            });

            // Include special fields from action output mappings if available
            const successStep = this.createSuccessStep({
                message: flowState.specialFields?.message || 'Flow completed - no more paths to follow',
                reasoning: flowState.specialFields?.reasoning,
                confidence: flowState.specialFields?.confidence,
                newPayload: currentPayload,
                previousPayload: currentPayload
            });

            return successStep;
        }
        
        const stepProvider = flowState.provider ?? params.provider;
        const stepUser = flowState.contextUser ?? params.contextUser;
        // Get the destination step for the highest priority path
        const nextStep = await this.getStepById(paths[0].DestinationStepID, stepProvider, stepUser);

        if (!nextStep) {
            return this.createNextStep('Failed', {
                errorMessage: `Destination step not found: ${paths[0].DestinationStepID}`
            });
        }

        const deferredStartStep = await this.deferJoinStepIfPendingStarts(nextStep, flowState, params, currentPayload);
        if (deferredStartStep) {
            return deferredStartStep;
        }

        // Log when we're navigating to a recovery path after a failure
        if (finished.step === 'Failed') {
            LogStatusEx({
                message: `🔄 Flow Agent: Failure detected, navigating to recovery path: '${nextStep.Name}'`,
                verboseOnly: false
            });
        }

        // Check if the step is active
        if (nextStep.Status !== 'Active') {
            // Try alternate paths
            for (let i = 1; i < paths.length; i++) {
                const alternateStep = await this.getStepById(paths[i].DestinationStepID, stepProvider, stepUser);
                if (alternateStep && alternateStep.Status === 'Active') {
                    if (finished.step === 'Failed') {
                        LogStatusEx({
                            message: `🔄 Flow Agent: Using alternate recovery path: '${alternateStep.Name}'`,
                            verboseOnly: false
                        });
                    }
                    return await this.createStepForFlowNode(params, alternateStep, currentPayload, flowState);
                }
            }

            return this.createNextStep('Failed', {
                errorMessage: `No active steps found. Step '${nextStep.Name}' has status: ${nextStep.Status}`,
                newPayload: currentPayload,
                previousPayload: currentPayload
            });
        }

        // Create the next step based on the flow node
        return await this.createStepForFlowNode(params, nextStep, currentPayload, flowState);
    }

    /**
     * Gets the prompt to use for a specific step.
     * Flow agents may use different prompts for different steps in the flow.
     * 
     * @param {ExecuteAgentParams} params - The execution parameters
     * @param {AgentConfiguration} config - The loaded agent configuration
     * @param {BaseAgentNextStep | null} previousDecision - The previous step decision that may contain flow prompt info
     * @returns {Promise<MJAIPromptEntityExtended | null>} Custom prompt for flow steps, or default config.childPrompt
     * 
     * @override
     * @since 2.76.0
     */
    public async GetPromptForStep<P = any, ATS = any>(
        params: ExecuteAgentParams,
        config: AgentConfiguration,
        payload: P,
        agentTypeState: ATS,
        previousDecision?: BaseAgentNextStep<P> | null
    ): Promise<MJAIPromptEntityExtended | null> {
        // Check if this is a flow prompt step with a specific prompt ID
        const flowDecision = previousDecision as FlowAgentNextStep<P> | null;
        if (flowDecision?.flowPromptStepId) {
            const promptId = flowDecision.flowPromptStepId;
            const flowState = agentTypeState as FlowExecutionState | undefined;
            const stepProvider = flowState?.provider ?? params.provider;

            // Get the specific prompt from the provider-scoped AI catalog (avoids cross-provider bleed)
            const promptEntity = GetFlowStepCatalogForProvider(stepProvider, flowState?.contextUser ?? params.contextUser).Prompts.find(p => UUIDsEqual(p.ID, promptId));
            if (promptEntity) {
                return promptEntity;
            } else {
                LogError(`Failed to find flow prompt with ID: ${promptId} in provider-scoped AI catalog`);
                // Fall back to default
                return config.childPrompt || null;
            }
        }
        
        // For non-flow-prompt steps, use the default prompt
        return config.childPrompt || null;
    }

    /**
     * Converts a Flow Agent ForEach step into universal ForEachOperation format
     * that BaseAgent can execute
     */
    private async convertForEachStepToOperation<P>(
        node: MJAIAgentStepEntity,
        payload: P,
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<P>
    ): Promise<BaseAgentNextStep<P>> {
        if (!node.Configuration) {
            return this.createNextStep('Failed', {
                errorMessage: `ForEach step '${node.Name}' has no Configuration`,
                newPayload: payload,
                previousPayload: payload
            });
        }

        // Parse base configuration from AIAgentStep
        const baseConfig = JSON.parse(node.Configuration);

        // Parse universal ForEachOperation (including optional enqueue fan-out configuration)
        const forEach: ForEachOperation = {
            collectionPath: baseConfig.collectionPath,
            itemVariable: baseConfig.itemVariable || 'item',
            indexVariable: baseConfig.indexVariable,
            maxIterations: baseConfig.maxIterations,
            continueOnError: baseConfig.continueOnError,
            delayBetweenIterationsMs: baseConfig.delayBetweenIterationsMs,
            executionMode: baseConfig.executionMode,
            maxConcurrency: baseConfig.maxConcurrency
        };

        if (baseConfig.enqueue && typeof baseConfig.enqueue === 'object') {
            return this.stopFlow(
                `Workflow '${params.agent.Name}' reached ForEach + Enqueue step '${node.Name}', which queues work asynchronously ` +
                `and runs on the TaskGraph dispatcher. Run the workflow as a top-level run with executionMode 'dispatch'.`,
                payload
            );
        }

        // Multi-step loop bodies (`steps[]`, e.g. from graduated TaskGraphSpec workflows) take precedence
        // over single-action `node.ActionID` (which only holds steps[0]'s ID on AIAgentStep).
        if (Array.isArray(baseConfig.steps) && baseConfig.steps.length > 0) {
            const resolvedSteps = this.resolveFlowLoopBodySteps(baseConfig.steps as LoopBodyActionStep[], flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
            if (resolvedSteps.errorMessage || !resolvedSteps.steps) {
                return this.createNextStep('Failed', {
                    errorMessage: resolvedSteps.errorMessage ?? `Failed to resolve steps[] for ForEach step '${node.Name}'`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }
            forEach.steps = resolvedSteps.steps;
        } else if (node.LoopBodyType === 'Action') {
            const action = GetFlowStepActionsForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).find(a => UUIDsEqual(a.ID, node.ActionID));
            if (!action) {
                return this.createNextStep('Failed', {
                    errorMessage: `Action not found for loop body: ${node.ActionID}`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            forEach.action = {
                name: action.Name,
                params: JSON.parse(node.ActionInputMapping || '{}'),
                outputMapping: node.ActionOutputMapping || undefined
            };
        } else if (node.LoopBodyType === 'Sub-Agent') {
            const subAgent = GetFlowStepCatalogForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).Agents.find(a => UUIDsEqual(a.ID, node.SubAgentID));
            if (!subAgent) {
                return this.createNextStep('Failed', {
                    errorMessage: `Sub-Agent not found for loop body: ${node.SubAgentID}`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            forEach.subAgent = {
                name: subAgent.Name,
                message: node.Description || `Execute sub-agent: ${subAgent.Name}`,
                templateParameters: {},
                context: params.context // Propagate runtime context to sub-agent in loop
            };
        } else if (node.LoopBodyType === 'Prompt') {
            return this.createNextStep('Failed', {
                errorMessage: 'Prompt loop bodies not yet fully supported',
                newPayload: payload,
                previousPayload: payload
            });
        }

        // Store stepId in flow state for later (when loop completes, we need to navigate paths)
        flowState.currentStepId = node.ID;

        // Return ForEach decision for BaseAgent to execute
        return {
            step: 'ForEach',
            forEach,
            terminate: false,
            newPayload: payload,
            previousPayload: payload,
            agentTypeData: { stepId: node.ID }  // Flow needs to remember which step this is
        } as BaseAgentNextStep<P> & { agentTypeData?: any };
    }

    /**
     * Converts a Flow Agent While step into universal WhileOperation format
     * that BaseAgent can execute
     */
    private async convertWhileStepToOperation<P>(
        node: MJAIAgentStepEntity,
        payload: P,
        flowState: FlowExecutionState,
        params: ExecuteAgentParams<P>
    ): Promise<BaseAgentNextStep<P>> {
        if (!node.Configuration) {
            return this.createNextStep('Failed', {
                errorMessage: `While step '${node.Name}' has no Configuration`,
                newPayload: payload,
                previousPayload: payload
            });
        }

        // Parse base configuration
        const baseConfig = JSON.parse(node.Configuration);

        // Build universal WhileOperation
        const whileOp: WhileOperation = {
            condition: baseConfig.condition,
            itemVariable: baseConfig.itemVariable || 'attempt',
            maxIterations: baseConfig.maxIterations,
            continueOnError: baseConfig.continueOnError,
            delayBetweenIterationsMs: baseConfig.delayBetweenIterationsMs
        };

        // Multi-step loop bodies (`steps[]`, e.g. from graduated TaskGraphSpec workflows) take precedence
        // over single-action `node.ActionID` (which only holds steps[0]'s ID on AIAgentStep).
        if (Array.isArray(baseConfig.steps) && baseConfig.steps.length > 0) {
            const resolvedSteps = this.resolveFlowLoopBodySteps(baseConfig.steps as LoopBodyActionStep[], flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser);
            if (resolvedSteps.errorMessage || !resolvedSteps.steps) {
                return this.createNextStep('Failed', {
                    errorMessage: resolvedSteps.errorMessage ?? `Failed to resolve steps[] for While step '${node.Name}'`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }
            whileOp.steps = resolvedSteps.steps;
        } else if (node.LoopBodyType === 'Action') {
            const action = GetFlowStepActionsForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).find(a => UUIDsEqual(a.ID, node.ActionID));
            if (!action) {
                return this.createNextStep('Failed', {
                    errorMessage: `Action not found for loop body: ${node.ActionID}`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            whileOp.action = {
                name: action.Name,
                params: JSON.parse(node.ActionInputMapping || '{}'),
                outputMapping: node.ActionOutputMapping || undefined
            };
        } else if (node.LoopBodyType === 'Sub-Agent') {
            const subAgent = GetFlowStepCatalogForProvider(flowState.provider ?? params.provider, flowState.contextUser ?? params.contextUser).Agents.find(a => UUIDsEqual(a.ID, node.SubAgentID));
            if (!subAgent) {
                return this.createNextStep('Failed', {
                    errorMessage: `Sub-Agent not found for loop body: ${node.SubAgentID}`,
                    newPayload: payload,
                    previousPayload: payload
                });
            }

            whileOp.subAgent = {
                name: subAgent.Name,
                message: node.Description || `Execute sub-agent: ${subAgent.Name}`,
                templateParameters: {},
                context: params.context // Propagate runtime context to sub-agent in loop
            };
        } else if (node.LoopBodyType === 'Prompt') {
            return this.createNextStep('Failed', {
                errorMessage: 'Prompt loop bodies not yet fully supported',
                newPayload: payload,
                previousPayload: payload
            });
        }

        // Store stepId for later path navigation
        flowState.currentStepId = node.ID;

        // Return While decision for BaseAgent to execute
        return {
            step: 'While',
            while: whileOp,
            terminate: false,
            newPayload: payload,
            previousPayload: payload,
            agentTypeData: { stepId: node.ID }
        } as BaseAgentNextStep<P> & { agentTypeData?: any };
    }

    /**
     * Resolves and canonicalizes a `LoopBodyActionStep[]` from a Flow step's `Configuration.steps`,
     * verifying that every step's action exists in `ActionEngineServer.Instance.Actions` (matching
     * either canonical `Name` case-insensitively or unambiguous `SanitizeToolName`).
     */
    private resolveFlowLoopBodySteps(
        rawSteps: readonly LoopBodyActionStep[],
        provider?: IMetadataProvider,
        contextUser?: UserInfo
    ): { steps?: LoopBodyActionStep[]; errorMessage?: string } {
        const actions = GetFlowStepActionsForProvider(provider, contextUser);
        const resolvedSteps: LoopBodyActionStep[] = [];
        for (const step of rawSteps) {
            const rawName = step?.name?.trim() ?? '';
            if (!rawName) {
                return { errorMessage: 'Loop body step in steps[] is missing an action name' };
            }
            const lower = rawName.toLowerCase();
            let action = actions.find((a) => a.Name.trim().toLowerCase() === lower);
            if (!action) {
                const targetSanitized = SanitizeToolName(rawName);
                if (targetSanitized) {
                    const matches = actions.filter((a) => SanitizeToolName(a.Name) === targetSanitized);
                    if (matches.length === 1) {
                        action = matches[0];
                    } else if (matches.length > 1) {
                        return {
                            errorMessage: `Ambiguous action tool name '${step.name}' in loop steps[]: matches ${matches.map((m) => m.Name).join(', ')}`,
                        };
                    }
                }
            }
            if (!action) {
                return { errorMessage: `Action not found for loop body step '${step.id || step.name}': ${step.name}` };
            }
            resolvedSteps.push({
                ...step,
                name: action.Name,
            });
        }
        return { steps: resolvedSteps };
    }

    /**
     * Flow agents don't need loop results injected as messages - they navigate paths
     * @override
     */
    public get InjectLoopResultsAsMessage(): boolean {
        return false;
    }

    /**
     * Flow agents don't require agent-level prompts - they use step-level prompts exclusively
     * @override
     */
    public get RequiresAgentLevelPrompts(): boolean {
        return false;
    }

    /**
     * Flow action nodes are chosen by the graph, not by a model: failure paths may re-run a node
     * with the same mapped inputs, and no model reads a failure directive. The breaker's rules
     * would only block those retries, so Flow opts out (see BaseAgentType.UsesActionCircuitBreaker).
     * @override
     */
    public get UsesActionCircuitBreaker(): boolean {
        return false;
    }

    /**
     * Provides Flow-specific guidance for prompt configuration
     * @override
     */
    public GetPromptConfigurationGuidance(): string {
        return `   - Flow agents use step-level prompts (StepType="Prompt" with PromptID)\n` +
               `   - Decision steps (StepType="Decision") use PromptID for their decision prompt; empty means "Default Decision"\n` +
               `   - Prompts should be configured in agent steps, not AI Agent Prompts relationship\n` +
               `   - Verify that prompts exist in AI Prompts table and are active`;
    }

    /**
     * Flow agents should NEVER fall back to prompt execution for Success/Failed steps.
     * Flow agents are deterministic and driven by their graph structure (steps and paths).
     * When a step completes (Success or Failed), the agent should terminate rather than
     * retry with prompts.
     *
     * @override
     * @since 2.113.0
     */
    public async HandleStepFallback<P = any, ATS = any>(
        step: BaseAgentNextStep<P>,
        config: AgentConfiguration,
        params: ExecuteAgentParams<P>,
        payload: P,
        agentTypeState: ATS
    ): Promise<BaseAgentNextStep<P> | null> {
        // Flow agents NEVER fall back to prompt execution
        // They are driven entirely by their graph structure (steps and paths)
        // Success/Failed steps should terminate, not retry prompts

        if (step.step === 'Success' || step.step === 'Failed') {
            // Use spread to preserve all properties and just override terminate
            return {
                ...step,
                terminate: true
            };
        }

        // For other step types, use default behavior (should not reach here)
        return null;
    }

    /**
     * Flow agents apply ActionOutputMapping after each iteration
     * @override
     */
    public AfterLoopIteration<P>(
        iterationResult: {
            actionResults?: ActionResult[];
            subAgentResult?: any;
            currentPayload: P;
            itemVariable: string;
            item: any;
            index: number;
            loopContext: any;
        } 
    ): P | null {
        const loopContext = iterationResult.loopContext;

        // Only apply for actions with output mapping
        if (!iterationResult.actionResults || !loopContext.actionOutputMapping) {
            return null;
        }

        // Extract output parameters
        const outputParams: Record<string, unknown> = {};
        if (iterationResult.actionResults[0]?.Params) {
            for (const param of iterationResult.actionResults[0].Params) {
                if (param.Type === 'Output' || param.Type === 'Both') {
                    outputParams[param.Name] = param.Value;
                }
            }
        }

        // Replace iteration variables in output mapping paths before applying
        let resolvedOutputMapping = loopContext.actionOutputMapping;
        const indexVar = loopContext.indexVariable || 'index';
        const itemVar = loopContext.itemVariable || 'item';

        // Replace [index] with [0], [1], etc.
        resolvedOutputMapping = resolvedOutputMapping.replace(
            new RegExp(`\\[${indexVar}\\]`, 'g'),
            // Function replacement — see issue #3171. The index is numeric today, but
            // the string form is the shape that silently corrupted data elsewhere.
            () => `[${iterationResult.index}]`
        );

        // Apply output mapping with resolved paths
        const result = this.applyActionOutputMapping(
            outputParams,
            iterationResult.currentPayload,
            resolvedOutputMapping
        );

        // Note: Special fields are not supported in loop iterations
        // They only apply to final flow steps

        if (result.payloadChange?.updateElements) {
            // Deep merge to preserve existing payload structure
            return this._payloadManager.deepMerge(
                iterationResult.currentPayload,
                result.payloadChange.updateElements
            );
        }

        return null;
    }
 
}

