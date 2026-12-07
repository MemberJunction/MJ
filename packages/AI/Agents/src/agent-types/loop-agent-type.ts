/**
 * @fileoverview Implementation of the Loop Agent Type for iterative task execution.
 * 
 * The LoopAgentType enables agents to operate in a continuous loop, making decisions
 * about task completion and next steps based on the current state. It parses structured
 * JSON responses from the AI model and translates them into BaseAgentNextStep directives.
 * 
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 2.49.0
 */

import { CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL } from '@memberjunction/ai';
import { RegisterClass, SafeExpressionEvaluator } from '@memberjunction/global';
import { BaseAgentType } from './base-agent-type';
import { COMPLETE_TASK_TOOL, PAYLOAD_CHANGE_TOOL, type NativeToolBinding } from '../native-tools/control-tools';
import { CoerceActionArguments } from '../native-tools/action-tool-builder';
import { DecodeJSONArgument } from '../native-tools/json-argument';
import { ResolveNativeControlConfig } from '../native-tools/native-control-config';
import { TurnToolCallingMode } from '../native-tools/turn-mode';
import { FRAMEWORK_TOOL_NAMES } from '../native-tools/framework-tools';
import type { ChatToolCall } from '@memberjunction/ai';
import { GetToolCallingDecision } from '@memberjunction/ai-prompts';

import { AIPromptRunResult, BaseAgentNextStep, AIPromptParams, ExecuteAgentParams, AgentConfiguration, AgentAction, AgentClientToolInvocation, AgentPayloadChangeRequest,
         FormatValidationErrors, GetMaxTasksPerAgentGraph, ValidateTaskGraphSpec, type TaskGraphSpec,
    ConfigOf, AgentResponseForm, SanitizeUntrustedResponseForm, AgentFinishIf, type AgentHandoffRequest, type ArtifactDirective, type ArtifactJsonValue } from '@memberjunction/ai-core-plus';
import { LimitsConfigResolver, LogError, LogStatusEx } from '@memberjunction/core';
import { MJAIPromptEntityExtended, type AgentToolCallRequest } from '@memberjunction/ai-core-plus';
import { LoopAgentResponse, LOOP_NEXT_STEP_TYPES } from './loop-agent-response-type';
import { IsValidFinishIf } from '../finish-if-state';
import { AgentStepTypeRegistry } from '../helpers/steps/AgentStepTypeRegistry';
import { ConversationMessageResolver } from '../utils/ConversationMessageResolver'; 
/** A native tool call paired with the binding it resolved to. */
interface ResolvedNativeCall<B extends NativeToolBinding = NativeToolBinding> {
    call: ChatToolCall;
    binding: B;
}

/** A resolved turn's calls, by what they ask the loop to do. */
interface GroupedNativeCalls {
    askUser: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>[];
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>[];
    subAgents: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'subAgent' }>>[];
    actions: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'action' }>>[];
    payloads: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'payloadChange' }>>[];
    /** Agent-tool and payload calls, in call order. */
    writes: ResolvedNativeCall[];
}

/**
 * Implementation of the Loop Agent Type pattern.
 * 
 * This agent type enables iterative execution where the agent continues
 * processing until a task is marked complete. It supports:
 * - Task completion detection
 * - Sub-agent delegation
 * - Action execution
 * - Progress tracking
 * - Error handling
 * - Result accumulation across iterations
 * 
 * @class LoopAgentType
 * @extends BaseAgentType
 * 
 * @example
 * ```typescript
 * // The agent will execute in a loop until taskComplete is true
 * const loopAgent = new LoopAgentType();
 * const nextStep = await loopAgent.DetermineNextStep(promptResult);
 * 
 * switch (nextStep.step) {
 *   case 'success':
 *     console.log('Task completed:', nextStep.payload);
 *     break;
 *   case 'sub-agent':
 *     console.log('Delegating to:', nextStep.subAgentName);
 *     break;
 *   case 'action':
 *     console.log('Executing action:', nextStep.actionName);
 *     break;
 * }
 * ```
 */
@RegisterClass(BaseAgentType, "LoopAgentType")
export class LoopAgentType extends BaseAgentType {
    /** The Loop type reads tool calls back as Actions steps (§8.1), so its Actions may be declared as tools. */
    public override get SupportsNativeToolCalls(): boolean {
        return true;
    }

    private _evaluator = new SafeExpressionEvaluator();

    /**
     * Consecutive inline-read-tool pre-emptions forced so far. Per-run safe: a fresh
     * LoopAgentType instance is created for each agent run (ClassFactory.CreateInstance
     * in BaseAgentType.GetAgentTypeInstance). Reset whenever a response arrives without
     * the terminal-step-plus-read-tools combination.
     */
    private consecutiveReadToolPreemptions = 0;

    /**
     * Handles the terminal-step-plus-inline-read-tools combination. Inline READ tools
     * (artifact/conversation) are yield/await: results arrive on the NEXT turn, so a
     * terminal step in the same response would orphan them — the tools execute and inject
     * their results, but the run ends and the user gets "one moment…" and silence. Mirrors
     * the Pipeline/client-tools pre-emption: force one more (non-terminal) turn so the LLM
     * responds after reading the results. taskComplete + clientTools is excluded — the
     * ClientTools path already re-enters the loop and consumes the injected results.
     * memoryWrites/scratchpad are fire-and-forget writes and never trigger pre-emption.
     *
     * @returns The forced Retry step, or null when no pre-emption applies — including when
     * the consecutive cap is reached (the caller then honors the terminal step; pre-emption
     * retries are exempt from the unproductive-retry limit, so without the ceiling the
     * combination could extend a run indefinitely).
     */
    private inlineFields(response: LoopAgentResponse): Pick<
        BaseAgentNextStep,
        'decisions' | 'scratchpad' | 'artifactToolCalls' | 'conversationToolCalls' | 'memoryToolCalls' | 'memoryWrites'
    > {
        return {
            decisions: response.decisions,
            scratchpad: response.scratchpad,
            artifactToolCalls: response.artifactToolCalls,
            conversationToolCalls: response.conversationToolCalls,
            memoryToolCalls: response.memoryToolCalls,
            memoryWrites: response.memoryWrites,
        };
    }

    private buildReadToolPreemptionStep<P>(response: LoopAgentResponse, hasClientTools: boolean): BaseAgentNextStep<P> | null {
        const hasInlineReadTools = (response.artifactToolCalls?.length || 0) + (response.conversationToolCalls?.length || 0) + (response.memoryToolCalls?.length || 0) + (response.decisions?.length || 0) > 0;
        const wantsTerminalStep = response.nextStep?.type === 'Chat' || (response.taskComplete === true && !hasClientTools);

        if (!(hasInlineReadTools && wantsTerminalStep)) {
            this.consecutiveReadToolPreemptions = 0;
            return null;
        }
        const maxPreemptions = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxConsecutiveReadToolPreemptions;
        if (this.consecutiveReadToolPreemptions >= maxPreemptions) {
            LogStatusEx({
                message: `⚠️ Loop Agent: terminal step + inline read tools recurred ${maxPreemptions} consecutive turns — honoring the terminal step instead of forcing another turn`
            });
            return null;
        }

        this.consecutiveReadToolPreemptions++;
        LogStatusEx({
            message: '🔁 Loop Agent: inline tool call(s) combined with a terminal step — forcing one more turn so the results can be read',
            verboseOnly: true
        });
        return this.createNextStep('Retry', {
            terminate: false,
            ...this.inlineFields(response),
            payloadChangeRequest: response.payloadChangeRequest,
            reasoning: response.reasoning,
            confidence: response.confidence
        });
    }

    /**
     * Resolves whether this agent may emit durable task graphs.
     *
     * Read from `params.data.__agentTypePromptParams`, which `BaseAgent.determineNextStep`
     * populates on a shallow copy of `params` from `this._agentTypePromptParams` (the merged
     * three-level params bag: schema defaults → agent config → runtime override, with
     * `withoutTaskGraphs` applied when the run withholds them), or which a direct unit caller
     * supplies in `params.data`. Absent means NO: this is the one Loop flag whose default is
     * off, because the capability creates durable rows that outlive the run rather than merely
     * adding prompt text (D3).
     */
    private taskGraphsEnabled(params: ExecuteAgentParams<any, any>): boolean {
        const promptParams = params?.data?.__agentTypePromptParams as Record<string, unknown> | undefined;
        return promptParams?.enableTaskGraphs === true;
    }

    /**
     * Applies a `'Tasks'` emission to the next step: capability gate, validation, then either
     * single-node constant folding (D9) or a durable submission.
     *
     * Mutates `retVal` rather than returning a step so the switch arm stays symmetric with its
     * siblings, all of which have already populated the shared payload/scratchpad/command fields.
     */
    private applyTasksStep<P>(
        retVal: Partial<BaseAgentNextStep<P>>,
        spec: TaskGraphSpec | undefined,
        params: ExecuteAgentParams<any, P>,
    ): void {
        // The gate is enforced, not merely documented. Omitting `'Tasks'` from the prompt is the
        // first line of defense; this is the second, because prompt drift, a cached prompt, or a
        // model that has seen the type elsewhere can all produce an emission the prompt never
        // invited. Failing closed with a corrective keeps the agent productive without silently
        // handing it durable reach it was never configured for.
        if (!this.taskGraphsEnabled(params)) {
            retVal.step = 'Retry';
            retVal.message =
                'You are not enabled to emit task graphs, so nextStep.type must never be "Tasks". ' +
                'Use nextStep.type "Sub-Agent" (with subAgents[] for parallel work) or "Actions" instead, ' +
                'and continue with the task.';
            retVal.errorMessage = 'Task graphs are not enabled for this agent';
            return;
        }

        if (!spec) {
            retVal.step = 'Retry';
            retVal.message = 'When nextStep.type == "Tasks", nextStep.tasks must contain the task graph';
            retVal.errorMessage = 'Task graph not specified for Tasks type';
            return;
        }

        // Backward-compatibility normalization: if a prompt or model emits the legacy v1 flat
        // `"agentName": "..."` field on a task node without `kind` / `configuration`, normalize it
        // in place to the v2 `kind: "Agent"` + `configuration: { agentName }` shape before running
        // ValidateTaskGraphSpec so single-agent and multi-agent delegations do not needlessly fail.
        this.normalizeLegacyTaskNodes(spec);

        // The same validator the server runs at submission (D16), so a graph that passes here
        // cannot fail a different check later. Every failure is reported at once — a model fixing a
        // malformed graph should not discover the problems one round-trip at a time. The model-output
        // cap applies here, and only here: it bounds what a model may emit, not what a workflow may be.
        const validation = ValidateTaskGraphSpec(spec, { MaxTasks: GetMaxTasksPerAgentGraph() });
        if (!validation.Valid) {
            retVal.step = 'Retry';
            retVal.message =
                'Your task graph is invalid and was not submitted. Fix every problem below and re-emit ' +
                `the complete graph:\n${FormatValidationErrors(validation.Errors)}`;
            retVal.errorMessage = `Invalid task graph: ${validation.Errors.map(e => e.Code).join(', ')}`;
            return;
        }

        retVal.step = 'Tasks';
        retVal.taskGraph = { spec, folded: false };

        // Single-node constant folding (D9) — the compiler-flattening analogy: don't spin up loop
        // machinery for a loop of one. A lone agent task with no edges and default continuation is
        // observationally identical to a sub-agent call, minus a dispatcher hop and a Task row.
        const fold = this.describeFold(spec);
        if (fold.folded) {
            const node = spec.tasks[0];
            // describeFold() has already established this is an Agent node — folding is only offered
            // for one. The `?? ''` is unreachable and exists so this cannot become a silent `undefined`
            // if that precondition is ever loosened.
            const agentCfg = ConfigOf(node, 'Agent');
            const presetName = typeof agentCfg?.presetName === 'string' && agentCfg.presetName.trim().length > 0
                ? agentCfg.presetName.trim()
                : undefined;
            retVal.step = 'Sub-Agent';
            retVal.subAgent = {
                name: agentCfg?.agentName ?? '',
                message: node.description,
                terminateAfter: false,
                ...(presetName ? { presetName } : {}),
                templateParameters: {},
            };
            // Recorded, never silent: the TaskGraph run step is written for folded graphs too, so
            // run forensics show why a graph did not reach the dispatcher, and Save as Workflow
            // (D17) can attach to the single-node case — the shape a user is most likely to promote.
            retVal.taskGraph = { spec, folded: true, foldReason: fold.reason };
        }
    }

    /**
     * Normalizes legacy v1 flat `agentName` task nodes into the v2 `{ kind: 'Agent', configuration: { agentName } }`
     * shape in place before validation.
     */
    private normalizeLegacyTaskNodes(spec: TaskGraphSpec): void {
        if (!spec || !Array.isArray(spec.tasks)) {
            return;
        }
        for (const rawNode of spec.tasks) {
            if (!rawNode || typeof rawNode !== 'object') {
                continue;
            }
            const record = rawNode as unknown as Record<string, unknown>;
            const legacyAgentName = typeof record.agentName === 'string' ? record.agentName.trim() : '';
            if (!record.kind && legacyAgentName.length > 0) {
                record.kind = 'Agent';
                if (!record.configuration || typeof record.configuration !== 'object') {
                    record.configuration = { agentName: legacyAgentName };
                } else {
                    const configRecord = record.configuration as Record<string, unknown>;
                    if (typeof configRecord.agentName !== 'string' || configRecord.agentName.trim().length === 0) {
                        configRecord.agentName = legacyAgentName;
                    }
                }
            }
        }
    }

    /**
     * Decides whether a graph folds to an in-run sub-agent call, and says why when it does not.
     *
     * The reason is carried onto the run step rather than discarded: a user who edits a two-node
     * graph down to one changes its durability and observability, and should be able to read that
     * off the run record instead of inferring it.
     *
     * Note: `LoopAgentType` only checks structural eligibility here because it has no view of the
     * run's effective sub-agent set (`ParentID` children, active relationships, and runtime skill /
     * `subAgentChanges` grants). If the folded target is not resolvable via
     * `BaseAgent.resolveSubAgentByName`, `BaseAgent.validateNextStep` unfolds the step back to
     * `'Tasks'` (`folded: false`) so it submits durably instead of failing sub-agent validation.
     */
    private describeFold(spec: TaskGraphSpec): { folded: boolean; reason: string } {
        if (spec.tasks.length !== 1) return { folded: false, reason: `graph has ${spec.tasks.length} nodes` };

        const node = spec.tasks[0];
        if (node.dependsOn?.length) return { folded: false, reason: 'the single node declares dependencies' };
        // Only an Agent node folds to an in-run sub-agent call. Every other kind — a person's step, an
        // action, a prompt, a loop — has no in-run equivalent and must reach the dispatcher.
        if (node.kind !== 'Agent') return { folded: false, reason: `the single node is a ${node.kind} step, which has no in-run equivalent` };
        if (spec.durable === true) return { folded: false, reason: 'the graph requested durable execution' };
        if (spec.continuation && spec.continuation !== 'message' && spec.continuation !== 'reinvoke') {
            return { folded: false, reason: `continuation is '${spec.continuation}', not foldable in-run` };
        }
        return { folded: true, reason: 'single agent node, no dependencies, foldable continuation' };
    }

    /**
     * Resolves whether this agent may emit a conversation handoff (`nextStep.type === 'Handoff'`).
     *
     * Read from `params.data.__agentTypePromptParams`, which `BaseAgent.determineNextStep`
     * populates on a shallow copy of `params` from `this._agentTypePromptParams` (with
     * `withoutHandoff` applied when the run withholds handoff), or which a direct unit caller
     * supplies in `params.data`. Absent means NO (D14).
     */
    private handoffEnabled(params: ExecuteAgentParams<any, any>): boolean {
        const promptParams = params?.data?.__agentTypePromptParams as Record<string, unknown> | undefined;
        return promptParams?.enableHandoff === true;
    }

    /**
     * Applies a `'Handoff'` emission to the next step: capability gate and shape validation.
     * Never folds into a Sub-Agent step — a handoff transfers ownership of the conversation turn.
     */
    private applyHandoffStep<P>(
        retVal: Partial<BaseAgentNextStep<P>>,
        handoff: AgentHandoffRequest | undefined,
        topLevelMessage: string | undefined,
        params: ExecuteAgentParams<any, P>,
    ): void {
        retVal.terminate = false;
        if (!this.handoffEnabled(params)) {
            retVal.step = 'Retry';
            retVal.message =
                'Handoff is not available here, so nextStep.type must never be "Handoff". ' +
                'Answer directly, or use nextStep.type "Sub-Agent" or "Actions" instead.';
            retVal.errorMessage = 'Handoff is not enabled for this agent';
            return;
        }

        const agentName = typeof handoff?.agentName === 'string' ? handoff.agentName.trim() : '';
        const brief = typeof handoff?.brief === 'string' ? handoff.brief.trim() : '';
        if (!handoff || agentName.length === 0 || brief.length === 0) {
            retVal.step = 'Retry';
            retVal.message =
                'When nextStep.type == "Handoff", nextStep.handoff must specify non-empty "agentName" and "brief" strings';
            retVal.errorMessage = !handoff
                ? 'Handoff details not specified for Handoff type'
                : agentName.length === 0
                    ? 'Handoff agentName not specified for Handoff type'
                    : 'Handoff brief not specified for Handoff type';
            return;
        }

        const reason = typeof handoff.reason === 'string' ? handoff.reason.trim() : '';
        retVal.step = 'Handoff';
        retVal.handoff = {
            agentName,
            brief,
            reason,
        };
        if (topLevelMessage !== undefined) {
            retVal.message = topLevelMessage;
        }
    }


    public async InitializeAgentTypeState<ATS = any, P = any>(params: ExecuteAgentParams<any, P>): Promise<ATS> {
        // Loop agents do not require agent-type specific state initialization
        // but can be extended in the future if needed
        return {} as ATS; // Return an empty object for now
    }

    /**
     * Determines the next step based on the structured response from the AI model.
     * 
     * This method parses the JSON response from the loop agent prompt and translates
     * it into appropriate BaseAgentNextStep directives. It handles task completion,
     * sub-agent delegation, action execution, and error conditions.
     * 
     * @param {AIPromptRunResult} promptResult - The result from executing the agent's prompt
     * @returns {Promise<BaseAgentNextStep>} The next step to take in the agent execution
     * 
     * @throws {Error} Implicitly through failed parsing, but returns failed step instead
     */
    /**
     * Turns native tool calls on the turn into an `Actions` step, or returns null when there were
     * none (the envelope path).
     *
     * Resolution is by the reverse map rather than by re-sanitizing names, because sanitization is
     * lossy: two Action names can collapse to one tool name, which {@link buildActionToolSet}
     * rejects at build time precisely so this lookup can be exact.
     *
     * A call naming a tool that was never declared is a Retry, not a silent drop. Cerebras is
     * documented to do this, measured at roughly one forced call in six, so the loop
     * has to be able to say "that tool does not exist" rather than appear to hang.
     */
    protected nextStepFromNativeToolCalls(
        promptResult: AIPromptRunResult,
        bindings?: ReadonlyMap<string, NativeToolBinding>,
        relaxedTurnShapes: boolean = false
    ): BaseAgentNextStep | null {
        const calls = promptResult.chatResult?.data?.choices?.[0]?.message?.toolCalls;
        if (!calls?.length) {
            return null;
        }
        if (!bindings) {
            // Tools came back on a turn that declared none — nothing can be dispatched, and
            // pretending otherwise would invent an Action name.
            return this.createRetryStep(
                'You returned a tool call, but no tools are available on this turn. Respond with the JSON envelope instead.'
            );
        }
        // Control tools are dispatchable ONLY on a turn the runner recorded as NativeImplicit
        // under the hybrid they are stripped from the request, so a call to one
        // is a call to an undeclared tool, whatever the binding map says.
        const implicit = TurnToolCallingMode(promptResult) === 'NativeImplicit';
        // The model's own turn travels on the step so the loop can replay it into history and
        // answer each call natively when the runner's decision says so.
        const message = promptResult.chatResult?.data?.choices?.[0]?.message;
        const nativeTurn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: typeof message?.content === 'string' ? message.content : '',
            toolCalls: calls,
            sendResultsNatively: GetToolCallingDecision(promptResult.chatResult)?.toolResults === true,
            ...(message?.reasoning?.length ? { reasoning: message.reasoning } : {})
        };
        const { resolved, unknown } = this.resolveNativeCalls(calls, bindings, implicit);
        if (unknown.length > 0) {
            return this.createRetryStep(
                `You called ${unknown.map((c) => `'${c.name}'`).join(', ')}, which ${unknown.length === 1 ? 'is not a tool' : 'are not tools'} `
                + `available to you. ${this.unknownToolAdvice(implicit, bindings)}`,
                { nativeTurn }
            );
        }
        const completeTaskDeclared = bindings.has(COMPLETE_TASK_TOOL);
        const step = relaxedTurnShapes ? this.routeRelaxed(resolved, completeTaskDeclared) : this.routeStrict(resolved, completeTaskDeclared);
        return { ...step, nativeTurn };
    }

    /**
     * Whether a binding runs on a hybrid turn. Actions and the agent's own tools run in every native
     * mode; control tools — and the framework tools, which are declared as control tools — are
     * stripped from a hybrid request, so a call to one there is a call to an undeclared tool.
     */
    private dispatchableOnHybrid(binding: NativeToolBinding): boolean {
        return binding.kind === 'action' || (binding.kind === 'agentTool' && !FRAMEWORK_TOOL_NAMES.includes(binding.toolName));
    }

    /** What to do instead, after a call to a tool that does not exist on this turn. */
    private unknownToolAdvice(implicit: boolean, bindings: ReadonlyMap<string, NativeToolBinding>): string {
        if (!implicit) {
            return 'Call one of the declared tools, or respond with the JSON envelope if no tool applies.';
        }
        return bindings.has(COMPLETE_TASK_TOOL)
            ? 'Call one of the declared tools, or call complete_task when the task is done.'
            : 'Call one of the declared tools, or reply in plain text when the task is done.';
    }

    /** Pairs each call with its binding; a control-tool binding counts only under implicit control flow. */
    private resolveNativeCalls(
        calls: readonly ChatToolCall[],
        bindings: ReadonlyMap<string, NativeToolBinding>,
        implicit: boolean
    ): { resolved: ResolvedNativeCall[]; unknown: ChatToolCall[] } {
        const resolved: ResolvedNativeCall[] = [];
        const unknown: ChatToolCall[] = [];
        for (const call of calls) {
            const binding = bindings.get(call.name);
            if (binding && (implicit || this.dispatchableOnHybrid(binding))) {
                resolved.push({ call, binding });
            } else {
                unknown.push(call);
            }
        }
        return { resolved, unknown };
    }

    /**
     * The turn-reading table of spec §2.1, with each control call alone on its turn — the default.
     *
     * `ask_user` and `complete_task` must be the only call on their turn, at most one
     * `payload_change_request` is allowed, and acting and delegating cannot share a turn; each of
     * these is a Retry that runs nothing. The agent's own tools ride along with Actions or a
     * delegation, and alone are a turn of their own.
     *
     * @param completeTaskDeclared Whether the agent declares `complete_task`; a text-terminal agent
     *   does not, and is told to finish in plain text instead.
     */
    private routeStrict(resolved: ResolvedNativeCall[], completeTaskDeclared: boolean): BaseAgentNextStep {
        const calls = this.groupResolvedCalls(resolved);
        if (calls.askUser.length > 0) {
            return resolved.length > 1
                ? this.createRetryStep('ask_user must be the only call on its turn: either ask the user, or do the work — not both at once.')
                : this.askUserStep(calls.askUser[0]);
        }
        if (calls.complete.length > 0) {
            return resolved.length > 1
                ? this.createRetryStep('complete_task must be the only call on its turn. Finish any other tool calls first, then call complete_task on its own.')
                : this.completeTaskStep(calls.complete[0]);
        }
        if (calls.payloads.length > 1) {
            return this.createRetryStep('Call payload_change_request at most once per turn; combine your changes into one call.');
        }
        if (calls.subAgents.length > 0 && calls.actions.length > 0) {
            return this.createRetryStep('Delegate or act — not both in one turn. Call the sub-agent tool(s) on their own, or the action tool(s) on their own.');
        }
        return this.workStep(calls, false, completeTaskDeclared) ?? this.payloadOnlyStep(undefined, undefined, completeTaskDeclared);
    }

    /**
     * The turn-reading table with relaxed turn shapes (`NativeControl.RelaxedTurnShapes`): every
     * call on the turn is honoured where the loop can do so without skipping a check.
     * - Writes — the agent's own tools and `payload_change_request` — run inline, in call order,
     *   and are answered one by one. A single payload change keeps the step's own payload channel.
     * - `ask_user` or `complete_task` after writes: the writes run, then the turn asks or completes
     *   through the normal Chat or Success validation. A failed write declines it (see BaseAgent).
     * - Actions with a delegation, `ask_user` or `complete_task`: the Actions run, and the other
     *   calls are answered as not run — they were made before the Actions' results existed, and
     *   running them afterwards would skip the validation a turn's own decision gets.
     *
     * @param completeTaskDeclared Whether the agent declares `complete_task`; a text-terminal agent
     *   does not, and is told to finish in plain text instead.
     */
    private routeRelaxed(resolved: ResolvedNativeCall[], completeTaskDeclared: boolean): BaseAgentNextStep {
        const calls = this.groupResolvedCalls(resolved);
        if (calls.askUser.length > 1 || calls.complete.length > 1) {
            return this.createRetryStep('Call ask_user or complete_task at most once per turn.');
        }
        const terminal = calls.askUser.length > 0 || calls.complete.length > 0;
        const work = this.workStep(calls, terminal, completeTaskDeclared);
        if (calls.askUser.length > 0) {
            return this.withAskUser(calls.askUser[0], work);
        }
        if (calls.complete.length > 0) {
            return this.withCompleteTask(calls.complete[0], work);
        }
        // A resolved turn always holds at least one call, so a non-terminal turn always has work.
        return work ?? this.payloadOnlyStep(undefined, undefined, completeTaskDeclared);
    }

    /** The turn's calls by kind; `writes` holds agent-tool and payload calls in the order the model made them. */
    private groupResolvedCalls(resolved: ResolvedNativeCall[]): GroupedNativeCalls {
        const ofKind = <K extends NativeToolBinding['kind']>(kind: K) =>
            resolved.filter((r): r is ResolvedNativeCall<Extract<NativeToolBinding, { kind: K }>> => r.binding.kind === kind);
        return {
            askUser: ofKind('askUser'),
            complete: ofKind('complete'),
            subAgents: ofKind('subAgent'),
            actions: ofKind('action'),
            payloads: ofKind('payloadChange'),
            writes: resolved.filter((r) => r.binding.kind === 'agentTool' || r.binding.kind === 'payloadChange')
        };
    }

    /**
     * The step for every non-terminal call on the turn, or undefined when there are none.
     *
     * One `payload_change_request` on a turn with no terminal call rides on the step's own payload
     * channel, as it always has. Several — or one beside `ask_user` / `complete_task`, whose step
     * cannot answer it — run with the agent's tools as ordered writes, each answered by its result.
     */
    private workStep(calls: GroupedNativeCalls, terminal: boolean, completeTaskDeclared: boolean): BaseAgentNextStep | undefined {
        const ordered = calls.payloads.length > 1 || terminal;
        const payloadChangeRequest = ordered ? undefined : calls.payloads[0]?.call.arguments as AgentPayloadChangeRequest | undefined;
        // Whichever branch applies the change also answers its call, so the id travels with the step.
        const payloadToolCallId = ordered ? undefined : calls.payloads[0]?.call.id;
        const writes = this.agentToolCallRequests(ordered ? calls.writes : calls.writes.filter((w) => w.binding.kind === 'agentTool'));
        if (calls.actions.length > 0) {
            // Strict routing never reaches here with both; relaxed routing runs the Actions and
            // declines the delegations, which are made again once the Actions' results are read.
            const declined = calls.subAgents.map(({ call }) => ({
                toolCallId: call.id, toolName: call.name,
                reason: 'Delegations are not run on a turn that also calls Actions. The Actions ran; read their results, then delegate on a turn of its own.'
            }));
            return { ...this.actionsStep(calls.actions, payloadChangeRequest, payloadToolCallId), ...writes, ...(declined.length ? { declinedToolCalls: declined } : {}) };
        }
        if (calls.subAgents.length > 0) {
            return { ...this.subAgentStep(calls.subAgents, payloadChangeRequest, payloadToolCallId), ...writes };
        }
        if (writes.agentToolCalls) {
            return this.agentToolsStep(writes.agentToolCalls, payloadChangeRequest, payloadToolCallId);
        }
        return payloadChangeRequest ? this.payloadOnlyStep(payloadChangeRequest, payloadToolCallId, completeTaskDeclared) : undefined;
    }

    /** Whether a step only writes — runs inline in the prompt step, with nothing executed after it. */
    private isWritesOnly(step: BaseAgentNextStep): boolean {
        return step.step === 'Retry' && !step.actions?.length && !step.subAgent && !step.subAgents?.length;
    }

    /** `ask_user` with the turn's other calls: after writes it asks; beside Actions or delegations it is declined. */
    private withAskUser(ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>, work: BaseAgentNextStep | undefined): BaseAgentNextStep {
        const chat = this.askUserStep(ask);
        if (!work || chat.step !== 'Chat') {
            return chat;
        }
        if (this.isWritesOnly(work)) {
            return { ...chat, agentToolCalls: work.agentToolCalls };
        }
        const reason = 'ask_user was called with other tools on the same turn. They ran first; read their results, then ask on a turn of its own if you still need to.';
        return this.withDeclined(work, { toolCallId: ask.call.id, toolName: ask.call.name, reason });
    }

    /** Adds one declined call to a step's list. */
    private withDeclined(step: BaseAgentNextStep, declined: NonNullable<BaseAgentNextStep['declinedToolCalls']>[number]): BaseAgentNextStep {
        return { ...step, declinedToolCalls: [...(step.declinedToolCalls ?? []), declined] };
    }

    /** `complete_task` with the turn's other calls — see {@link routeRelaxed} for when it runs. */
    private withCompleteTask(complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>, work: BaseAgentNextStep | undefined): BaseAgentNextStep {
        const success = this.completeTaskStep(complete);
        if (!work || success.step !== 'Success') {
            return success;
        }
        // Its own payload change would land ahead of writes the model made before it, so it waits.
        if (this.isWritesOnly(work) && !success.payloadChangeRequest) {
            return { ...success, agentToolCalls: work.agentToolCalls };
        }
        const reason = this.isWritesOnly(work)
            ? 'complete_task was called with other writes on the same turn. They ran; call complete_task again, on its own, with its final payload change.'
            : 'complete_task was called with other tools on the same turn. They ran first; read their results, then call complete_task on its own if the task is done.';
        return this.withDeclined(work, { toolCallId: complete.call.id, toolName: complete.call.name, reason });
    }

    /** The turn's write calls, in call order, as the step carries them — or nothing when there are none. */
    private agentToolCallRequests(calls: ResolvedNativeCall[]): { agentToolCalls?: AgentToolCallRequest[] } {
        if (calls.length === 0) {
            return {};
        }
        return { agentToolCalls: calls.map(({ call }) => ({ toolCallId: call.id, toolName: call.name, arguments: call.arguments ?? {} })) };
    }

    /**
     * Agent-tool calls with no Action or delegation: the loop runs them, answers each call with its
     * result, and goes again. A Retry with no instructions, so nothing but the results is added —
     * the same non-terminal "go again" the payload-only turn uses.
     */
    private agentToolsStep(
        agentToolCalls: AgentToolCallRequest[],
        payloadChangeRequest: AgentPayloadChangeRequest | undefined,
        payloadToolCallId: string | undefined
    ): BaseAgentNextStep {
        return this.createNextStep('Retry', {
            terminate: false,
            agentToolCalls,
            payloadChangeRequest,
            payloadToolCallId,
            retryReason: 'Agent tools ran'
        });
    }

    /** `ask_user` ends the run as Chat / AwaitingFeedback; it must carry a message. */
    private askUserStep(ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>): BaseAgentNextStep {
        const message = typeof ask.call.arguments?.message === 'string' ? ask.call.arguments.message.trim() : '';
        if (!message) {
            return this.createRetryStep('ask_user requires a message — the question or request for the user.');
        }
        // An optional structured form rides along exactly as `responseForm` does on the envelope's Chat.
        const form = ask.call.arguments?.responseForm;
        if (form !== undefined && form !== null) {
            if (typeof form !== 'object' || Array.isArray(form)) {
                return this.createRetryStep('ask_user.responseForm must be an object (see the Response Forms section), or be omitted.');
            }
            const candidate = form as Partial<AgentResponseForm>;
            const isApproval = candidate.variant === 'approval';
            if (candidate.questions !== undefined && !Array.isArray(candidate.questions)) {
                return this.createRetryStep('ask_user.responseForm.questions must be an array of FormQuestion objects (see the Response Forms section).');
            }
            if (!isApproval && (!Array.isArray(candidate.questions) || candidate.questions.length === 0)) {
                return this.createRetryStep('ask_user.responseForm must be an object with a non-empty questions array (see the Response Forms section), or be omitted.');
            }
            const sanitizedForm = SanitizeUntrustedResponseForm({
                ...(candidate as AgentResponseForm),
                questions: Array.isArray(candidate.questions) ? candidate.questions : []
            });
            return this.createNextStep('Chat', { message, terminate: true, responseForm: sanitizedForm });
        }
        return this.createNextStep('Chat', { message, terminate: true });
    }

    /**
     * `complete_task` → Success, carrying its payload change — the native twin of the envelope's
     * `taskComplete: true` + `payloadChangeRequest`, so finishing costs one turn, not two.
     *
     * The call id rides on `payloadToolCallId`: if Success validation turns the step into a Retry,
     * the loop answers this call with the validation feedback, exactly as it answers a
     * payload-only turn.
     */
    private completeTaskStep(complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>): BaseAgentNextStep {
        const message = typeof complete.call.arguments?.message === 'string' ? complete.call.arguments.message.trim() : '';
        const decoded = this.decodePayloadChangeArgument(complete.call.arguments?.payloadChangeRequest);
        if ('error' in decoded) {
            return this.createRetryStep('complete_task.payloadChangeRequest must be an object (newElements / updateElements / replaceElements / removeElements), or be omitted.'
                + ` Problem: ${decoded.error}`);
        }
        const directiveDecoded = this.decodeArtifactDirectiveArgument(
            complete.call.arguments?.artifactDirective as ArtifactJsonValue | ArtifactDirective | undefined
        );
        if ('error' in directiveDecoded) {
            return this.createRetryStep('complete_task.artifactDirective must be an object ({ behavior, targetArtifactId?, name?, description? }), or be omitted.'
                + ` Problem: ${directiveDecoded.error}`);
        }
        const payloadChangeRequest = decoded.payloadChangeRequest;
        return this.createSuccessStep({
            ...(message ? { message } : {}),
            payloadChangeRequest,
            ...(directiveDecoded.artifactDirective ? { artifactDirective: directiveDecoded.artifactDirective } : {}),
            payloadToolCallId: complete.call.id
        });
    }

    /**
     * Reads `complete_task.artifactDirective`: undefined when absent, or validated `ArtifactDirective`.
     */
    private decodeArtifactDirectiveArgument(
        value: ArtifactJsonValue | ArtifactDirective | undefined
    ): { artifactDirective?: ArtifactDirective } | { error: string } {
        if (value === undefined || value === null) {
            return {};
        }
        if (typeof value === 'string' && (value.trim() === '' || value.trim() === 'null')) {
            return {};
        }
        let candidate: ArtifactJsonValue | ArtifactDirective | undefined = value;
        if (typeof value === 'string') {
            const decoded = DecodeJSONArgument(value);
            if ('Error' in decoded) {
                return { error: decoded.Error };
            }
            candidate = decoded.Value as ArtifactJsonValue;
        }
        if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
            return { error: 'the value is not a JSON object' };
        }
        return { artifactDirective: candidate as ArtifactDirective };
    }

    /**
     * Text that opens a JSON object with a quoted key, bare or in a json fence — an attempted
     * structured answer, not prose. A code block or a sentence that merely starts with a brace
     * is prose and still completes the task.
     */
    private looksLikeEnvelopeAttempt(text: string): boolean {
        return /^(?:```(?:json)?\s*)?\{\s*(?:"|$)/i.test(text);
    }

    /**
     * Reads `complete_task.payloadChangeRequest`: no change when absent, an error when unusable. The
     * argument is declared as a JSON string (see `BuildCompleteTaskTool`); an object is accepted too,
     * since some providers send one anyway. A string whose layout the model wrote as escape sequences
     * is repaired rather than rejected — see `DecodeJSONArgument`.
     */
    private decodePayloadChangeArgument(value: unknown): { payloadChangeRequest?: AgentPayloadChangeRequest } | { error: string } {
        if (value === undefined || value === null) {
            return {};
        }
        // An empty or "null" string is the argument left out, not a malformed one.
        if (typeof value === 'string' && (value.trim() === '' || value.trim() === 'null')) {
            return {};
        }
        let candidate: unknown = value;
        if (typeof value === 'string') {
            const decoded = DecodeJSONArgument(value);
            if ('Error' in decoded) {
                return { error: decoded.Error };
            }
            if (decoded.Repaired) {
                LogStatusEx({ message: '🩹 Loop Agent: complete_task.payloadChangeRequest had layout escapes outside its strings — repaired' });
            }
            candidate = decoded.Value;
        }
        return candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)
            ? { payloadChangeRequest: candidate as AgentPayloadChangeRequest }
            : { error: 'the value is not a JSON object' };
    }

    /** One sub-agent tool → `subAgent`; several → the parallel `subAgents[]` form. */
    private subAgentStep(
        subAgents: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'subAgent' }>>[],
        payloadChangeRequest: AgentPayloadChangeRequest | undefined,
        payloadToolCallId?: string
    ): BaseAgentNextStep {
        const requests = subAgents.map(({ call, binding }) => {
            const rawResumeRunId = call.arguments?.resumeRunId;
            const resumeRunId = typeof rawResumeRunId === 'string' && rawResumeRunId.trim().length > 0
                ? rawResumeRunId.trim()
                : undefined;
            const rawPresetName = call.arguments?.presetName;
            const presetName = typeof rawPresetName === 'string' && rawPresetName.trim().length > 0
                ? rawPresetName.trim()
                : undefined;
            return {
                name: binding.agent.Name,
                message: typeof call.arguments?.message === 'string' ? call.arguments.message : '',
                terminateAfter: call.arguments?.terminateAfter === true,
                ...(resumeRunId ? { resumeRunId } : {}),
                ...(presetName ? { presetName } : {}),
                toolCallId: call.id
            };
        });
        return this.createNextStep('Sub-Agent', {
            terminate: false,
            ...(requests.length === 1 ? { subAgent: requests[0] } : { subAgents: requests }),
            payloadChangeRequest,
            payloadToolCallId
        });
    }

    /** Action calls → the Actions step, with any same-turn payload change attached. */
    private actionsStep(
        actions: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'action' }>>[],
        payloadChangeRequest: AgentPayloadChangeRequest | undefined,
        payloadToolCallId?: string
    ): BaseAgentNextStep {
        return {
            terminate: false,
            step: 'Actions',
            actions: actions.map(({ call, binding }) => ({
                // Downstream dispatch resolves Actions by NAME, so hand back the Action's real
                // name rather than the sanitized tool name the model used.
                name: binding.action.Name,
                // Object params the model sent JSON-encoded are decoded here, so the Action sees
                // the same shape the envelope path would have given it.
                params: CoerceActionArguments(binding.params, call.arguments),
                toolCallId: call.id
            })),
            payloadChangeRequest,
            payloadToolCallId
        };
    }

    /**
     * `payload_change_request` alone: apply and continue. Retry is the non-terminal "go again" step
     * (Pipeline uses it the same way); the instructions are what the loop shows the model.
     */
    private payloadOnlyStep(payloadChangeRequest: AgentPayloadChangeRequest | undefined, payloadToolCallId: string | undefined, completeTaskDeclared: boolean): BaseAgentNextStep {
        const finish = completeTaskDeclared ? 'call complete_task' : 'reply in plain text';
        return this.createNextStep('Retry', {
            terminate: false,
            payloadChangeRequest,
            payloadToolCallId,
            retryReason: 'Payload change applied',
            retryInstructions: `Your payload change was applied. Continue: call another tool if there is more to do, or ${finish} when the task is complete.`
        });
    }

    /**
     * What the model is told after a tool call the provider rejected — one it could not read, or one
     * to a tool this turn did not offer — with the provider's description of the call, when it gave
     * one, so the model can see what it sent.
     */
    private rejectedToolCallInstructions(
        reason: string,
        finishMessage: string | undefined,
        bindings: ReadonlyMap<string, NativeToolBinding> | undefined,
        implicit: boolean
    ): string {
        const sent = finishMessage ? ` What the provider received: ${finishMessage.length > 400 ? `${finishMessage.slice(0, 400)}…` : finishMessage}` : '';
        if (reason === CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL) {
            // Only the tools this turn's request carried: a hybrid request has the control and
            // framework tools stripped, and naming one would send the model straight back to it.
            const declared = bindings ? [...bindings.values()].filter((b) => implicit || this.dispatchableOnHybrid(b)).map((b) => b.toolName) : [];
            const offered = declared.length ? ` The tools available on this turn are: ${declared.join(', ')}.` : ' No tools are available on this turn.';
            const otherwise = implicit ? 'reply in plain text' : 'respond with the JSON envelope';
            return `You called a tool that was not available on this turn.${offered} Call one of those, or ${otherwise}.${sent}`;
        }
        // An agent with no payload tool writes through its own tools, so the advice names no tool.
        const split = bindings?.has(PAYLOAD_CHANGE_TOOL) === false
            ? 'split a large result into several smaller tool calls rather than one enormous call.'
            : 'write a large result to the payload in pieces across several payload_change_request calls rather than one enormous call.';
        return 'Your tool call could not be read by the provider (malformed function call). Call the tool again '
            + `with valid JSON arguments, and keep them compact — ${split}${sent}`;
    }

    /**
     * What a model on implicit control flow is told after writing JSON that could not be read. It
     * names `complete_task` only when the agent declares it, and the envelope's step types only
     * when the agent still has an envelope.
     */
    private envelopeAttemptInstructions(completeTaskDeclared: boolean, nativeOnly: boolean): string {
        const finish = completeTaskDeclared
            ? 'To finish, call complete_task with your answer in message and any payload writes in payloadChangeRequest.'
            : 'To finish, reply with your answer in plain text, with no JSON around it.';
        const json = nativeOnly
            ? 'Act only through your tools; do not write JSON.'
            : 'Write JSON only for the nextStep types listed in the response format.';
        return `Your reply looks like a JSON response, but it could not be read and plain text ends the task. ${finish} ${json}`;
    }

    public async DetermineNextStep<P = any, ATS = any>(
        promptResult: AIPromptRunResult | null, 
        params: ExecuteAgentParams<any, P>,
        payload: P,
        agentTypeState: ATS,
        nativeToolBindings?: ReadonlyMap<string, NativeToolBinding>
    ): Promise<BaseAgentNextStep<P>> {
        try {
            // A tool call the provider could not read (Gemini's MALFORMED_FUNCTION_CALL — usually an oversized
            // or broken argument object) comes back with NO toolCalls and only the narration that preceded
            // the call. Left alone, under implicit control flow that narration reads as a completion and
            // under the envelope as unparseable JSON; neither tells the model what went wrong. Say so.
            const choice = promptResult?.chatResult?.data?.choices?.[0];
            if (choice?.finish_reason === CHAT_FINISH_REASON_MALFORMED_TOOL_CALL || choice?.finish_reason === CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL) {
                const implicit = TurnToolCallingMode(promptResult) === 'NativeImplicit';
                return this.createRetryStep(this.rejectedToolCallInstructions(choice.finish_reason, choice.finishMessage, nativeToolBindings, implicit)) as BaseAgentNextStep<P>;
            }

            // Ensure we have a successful result
            if (!promptResult.success || !promptResult.result) {
                return this.createNextStep('Failed', {
                    errorMessage: promptResult.errorMessage || 'Prompt execution failed'
                });
            }

            // Native tool calls are checked BEFORE the envelope, because under native mode there
            // is no envelope on an action turn. Measurement showed why the two cannot be
            // asked for together: declaring tools drops envelope output sharply, and on GPT 4.1-mini
            // it reaches zero — the model answers through whichever channel it was given. So the
            // loop adopts the industry convention: a tool call means "continue", and anything else
            // means the model owes us an envelope.
            const control = ResolveNativeControlConfig(params.agent?.TypeConfiguration).Config;
            const nativeStep = this.nextStepFromNativeToolCalls(promptResult, nativeToolBindings, control.RelaxedTurnShapes);
            if (nativeStep) {
                return nativeStep as BaseAgentNextStep<P>;
            }

            // Parse the response using the base class utility
            const response = this.parseJSONResponse<LoopAgentResponse>(promptResult);
            if (!response) {
                // Implicit control flow: plain text with no tool call IS the terminal
                // form. Only a turn the runner recorded as NativeImplicit reads this way — under the
                // hybrid and the envelope, prose is still the JSON-only Retry below.
                if (TurnToolCallingMode(promptResult) === 'NativeImplicit') {
                    const text = typeof promptResult.result === 'string' ? promptResult.result.trim()
                        : typeof promptResult.rawResult === 'string' ? promptResult.rawResult.trim() : '';
                    if (this.looksLikeEnvelopeAttempt(text)) {
                        // JSON the envelope parser could not read is an attempted structured answer, not
                        // prose. Accepting it as the final answer would end the run with any payload it
                        // carried silently dropped.
                        return this.createRetryStep(this.envelopeAttemptInstructions(nativeToolBindings?.has(COMPLETE_TASK_TOOL) === true, control.NativeOnly));
                    }
                    if (text.length > 0) {
                        LogStatusEx({ message: '✅ Loop Agent (implicit): plain-text completion. ' + text.slice(0, 120), verboseOnly: true });
                        return this.createSuccessStep({ message: text });
                    }
                }
                // Strong, specific corrective directive. The common failure mode here is the model
                // drifting into conversational prose (e.g. "I'm executing the X action with
                // parameters: ...") instead of emitting the JSON envelope. A terse "couldn't parse"
                // message gives the model nothing to correct against, so we spell out exactly what
                // to do and what NOT to do. This is the retry-feedback half of the prose-drift fix;
                // the other half re-roles framework action records so they stop reading as prose
                // assistant exemplars.
                return this.createRetryStep(
                    'Your previous message was not valid JSON and could not be parsed. Respond with ONLY a ' +
                    'single raw JSON object conforming to the LoopAgentResponse interface — no prose, no ' +
                    'markdown code fences, and no natural-language narration such as "I\'m executing the ... ' +
                    'action". Do not describe your action in text; express it inside the JSON (e.g. via ' +
                    'nextStep). Output the JSON object and nothing else.'
                );
            }
            
            // Validate the response structure
            const validationResult = this.isValidLoopResponse(response);
            if (!validationResult.success) {
                return this.createRetryStep(validationResult.message);
            }

            // A tool pipeline is a yield/await action (like client tools): the agent can't know
            // its result until it runs. Handle it BEFORE Chat/taskComplete/nextStep-switch checks —
            // the loop executes the pipeline inline, injects the final output, and we force one
            // more turn (Retry, non-terminal) so the LLM can use the result. Pipeline is a singular
            // `nextStep.type`, so the model cannot also request Actions/Chat/etc. this turn; checking
            // it here preserves yield/await semantics (it pre-empts taskComplete, like client tools).
            if (response.nextStep?.type === 'Pipeline' && response.nextStep.pipeline?.steps?.length) {
                return this.createNextStep('Retry', {
                    pipeline: response.nextStep.pipeline,
                    terminate: false,
                    ...this.inlineFields(response),
                    payloadChangeRequest: response.payloadChangeRequest,
                    reasoning: response.reasoning,
                    confidence: response.confidence
                });
            }

            // Computed once here — consumed by the read-tool pre-emption AND the
            // taskComplete gate below (client tools are yield/await, see both sites).
            const hasClientTools = (response.nextStep?.clientTools?.length || 0) > 0;
            // An Actions or Sub-Agent step with a valid finishIf runs even when taskComplete is set,
            // so the gate decides whether the run ends.
            const hasFinishIfStep = this.isGatedStep(response);
            const preemptionStep = this.buildReadToolPreemptionStep<P>(response, hasClientTools);
            if (preemptionStep) {
                return preemptionStep;
            }

            // Check for Chat nextStep BEFORE checking taskComplete
            // This allows agents to ask for user clarification even when taskComplete=true
            if (response.nextStep?.type === 'Chat') {
                if (!response.message) {
                    return this.createRetryStep('Chat type specified but no user message provided');
                }
                LogStatusEx({
                    message: '💬 Loop Agent: Requesting user interaction. Message: ' + response.message,
                    verboseOnly: true
                });
                return this.createNextStep('Chat', {
                    message: response.message,
                    terminate: true, // Chat always terminates to return to user
                    ...this.inlineFields(response),
                    payloadChangeRequest: response.payloadChangeRequest,
                    artifactDirective: response.artifactDirective,
                    responseForm: SanitizeUntrustedResponseForm(response.responseForm),
                    actionableCommands: response.actionableCommands,
                    automaticCommands: response.automaticCommands,
                    reasoning: response.reasoning,
                    confidence: response.confidence
                });
            }

            // Check if task is complete — but if client tools are declared, execute them first.
            // Client tools are yield/await: the LLM can't know the result until they execute.
            // After tools run, executeClientToolsStep calls executePromptStep which re-enters
            // the LLM loop. If taskComplete was true, the LLM will naturally complete on the
            // next iteration after seeing tool results. (hasClientTools is computed above,
            // where the inline read-tool pre-emption also consults it.)
            // Similarly, if a valid finishIf completion gate is attached to an Actions or
            // Sub-Agent step, let the step execute and evaluate the gate instead of
            // short-circuiting to immediate success.
            if (response.taskComplete && !hasClientTools && !hasFinishIfStep && response.nextStep?.type !== 'Handoff') {
                LogStatusEx({
                    message: '✅ Loop Agent: Task completed successfully. Message: ' + response.message,
                    verboseOnly: true
                });
                return this.createSuccessStep({
                    message: response.message,
                    reasoning: response.reasoning,
                    confidence: response.confidence,
                    ...this.inlineFields(response),
                    payloadChangeRequest: response.payloadChangeRequest,
                    artifactDirective: response.artifactDirective,
                    responseForm: SanitizeUntrustedResponseForm(response.responseForm),
                    actionableCommands: response.actionableCommands,
                    automaticCommands: response.automaticCommands
                });
            }

            // Handle when nextStep is not provided but task is not complete
            if (!response.nextStep) {
                return this.createRetryStep('Task not complete but no next step provided');
            }

            // Determine next step based on type
            const retVal: Partial<BaseAgentNextStep<P>> = {
                ...this.inlineFields(response),
                payloadChangeRequest: response.payloadChangeRequest,
                artifactDirective: response.artifactDirective,
                terminate: hasFinishIfStep ? false : response.taskComplete,
                responseForm: SanitizeUntrustedResponseForm(response.responseForm),
                actionableCommands: response.actionableCommands,
                automaticCommands: response.automaticCommands
            }
            switch (response.nextStep.type) {
                case 'Sub-Agent':
                    if (!response.nextStep.subAgent && (!response.nextStep.subAgents || response.nextStep.subAgents.length === 0)) {
                        retVal.step = 'Retry';
                        retVal.message = 'When nextStep.type == "Sub-Agent", subAgent or subAgents details must be specified';
                        retVal.errorMessage = 'Sub-agent details not specified';
                    }
                    else {
                        retVal.step = 'Sub-Agent';
                        if (response.nextStep.subAgents && response.nextStep.subAgents.length > 0) {
                            retVal.subAgents = response.nextStep.subAgents.map(sa => {
                                const resumeRunId = typeof sa.resumeRunId === 'string' && sa.resumeRunId.trim().length > 0
                                    ? sa.resumeRunId.trim()
                                    : undefined;
                                const presetName = typeof sa.presetName === 'string' && sa.presetName.trim().length > 0
                                    ? sa.presetName.trim()
                                    : undefined;
                                return {
                                    name: sa.name,
                                    message: sa.message,
                                    terminateAfter: sa.terminateAfter,
                                    ...(resumeRunId ? { resumeRunId } : {}),
                                    ...(presetName ? { presetName } : {}),
                                    templateParameters: sa.templateParameters || {}
                                };
                            });
                        } else if (response.nextStep.subAgent) {
                            const rawResumeRunId = response.nextStep.subAgent.resumeRunId;
                            const resumeRunId = typeof rawResumeRunId === 'string' && rawResumeRunId.trim().length > 0
                                ? rawResumeRunId.trim()
                                : undefined;
                            const rawPresetName = response.nextStep.subAgent.presetName;
                            const presetName = typeof rawPresetName === 'string' && rawPresetName.trim().length > 0
                                ? rawPresetName.trim()
                                : undefined;
                            retVal.subAgent = {
                                name: response.nextStep.subAgent.name,
                                message: response.nextStep.subAgent.message,
                                terminateAfter: response.nextStep.subAgent.terminateAfter,
                                ...(resumeRunId ? { resumeRunId } : {}),
                                ...(presetName ? { presetName } : {}),
                                templateParameters: response.nextStep.subAgent.templateParameters || {}
                            };
                        }
                        retVal.finishIf = this.carryFinishIf(response.nextStep.finishIf, 'Sub-Agent');
                    }
                    break;
                case 'Actions':
                    if (!response.nextStep.actions || response.nextStep.actions.length === 0) {
                        retVal.step = 'Retry';
                        retVal.message = 'When nextStep.type == "Actions", 1 or more actions must be specified in the nextStep.actions array';
                        retVal.errorMessage = 'Actions not specified for action type';
                    }
                    else {
                        retVal.step = 'Actions',
                        retVal.actions = response.nextStep.actions.map(action => ({
                            name: action.name,
                            params: action.params
                        }));
                        retVal.finishIf = this.carryFinishIf(response.nextStep.finishIf, 'Actions');
                    }
                    break;
                case 'ClientTools':
                    if (!response.nextStep.clientTools || response.nextStep.clientTools.length === 0) {
                        retVal.step = 'Retry';
                        retVal.message = 'When nextStep.type == "ClientTools", 1 or more client tools must be specified in nextStep.clientTools array';
                        retVal.errorMessage = 'Client tools not specified for ClientTools type';
                    }
                    else {
                        retVal.step = 'ClientTools';
                        retVal.clientTools = response.nextStep.clientTools.map(tool => ({
                            Name: tool.name ?? tool.Name,
                            Params: tool.params ?? tool.Params ?? {},
                            TimeoutMs: tool.timeoutMs ?? tool.TimeoutMs,
                            Description: tool.description ?? tool.Description
                        }));
                    }
                    break;
                case 'Skill':
                    if (!response.nextStep.skills || response.nextStep.skills.length === 0) {
                        retVal.step = 'Retry';
                        retVal.message = 'When nextStep.type == "Skill", 1 or more skills must be specified in nextStep.skills array';
                        retVal.errorMessage = 'Skills not specified for Skill type';
                    }
                    else {
                        retVal.step = 'Skill';
                        retVal.skillActivations = response.nextStep.skills.map(skill => ({
                            name: skill.name,
                            ...(skill.reason ? { reason: skill.reason } : {})
                        }));
                    }
                    break;
                case 'Plan':
                    if (!response.nextStep.plan || response.nextStep.plan.trim().length === 0) {
                        retVal.step = 'Retry';
                        retVal.message = 'When nextStep.type == "Plan", nextStep.plan must contain the proposed plan text';
                        retVal.errorMessage = 'Plan text not specified for Plan type';
                    }
                    else {
                        retVal.step = 'Plan';
                        retVal.planDetails = { plan: response.nextStep.plan };
                    }
                    break;
                case 'ForEach':
                    if (!response.nextStep.forEach) {
                        retVal.step = 'Retry';
                        retVal.errorMessage = 'ForEach type specified but forEach details missing';
                    }
                    else {
                        // Return ForEach decision for BaseAgent to execute in next iteration
                        retVal.step = 'ForEach';
                        retVal.forEach = response.nextStep.forEach;
                    }
                    break;
                case 'While':
                    if (!response.nextStep.while) {
                        retVal.step = 'Retry';
                        retVal.errorMessage = 'While type specified but while details missing';
                    }
                    else {
                        // Return While decision for BaseAgent to execute in next iteration
                        retVal.step = 'While';
                        retVal.while = response.nextStep.while;
                    }
                    break;
                case 'Retry':
                    // Message expansion: agent wants to see full content of a compacted message
                    retVal.step = 'Retry';
                    retVal.messageIndex = response.nextStep.messageIndex;
                    retVal.expandReason = response.nextStep.reason;
                    break;
                case 'Pipeline':
                    // A well-formed pipeline is handled by the early return above; reaching the
                    // switch means type='Pipeline' was set with no (or empty) nextStep.pipeline.steps.
                    retVal.step = 'Retry';
                    retVal.message = 'When nextStep.type == "Pipeline", nextStep.pipeline.steps must contain 1 or more stages';
                    retVal.errorMessage = 'Pipeline steps not specified for Pipeline type';
                    break;
                case 'Tasks':
                    this.applyTasksStep(retVal, response.nextStep.tasks, params);
                    break;
                case 'Handoff':
                    this.applyHandoffStep(retVal, response.nextStep.handoff, response.message, params);
                    break;
                default: {
                    const customPolicy = AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(response.nextStep.type);
                    if (
                        customPolicy &&
                        !customPolicy.IsBuiltIn &&
                        customPolicy.DefaultEnabledInPrompt &&
                        (customPolicy.AppliesTo === 'Loop' || customPolicy.AppliesTo === 'Both' || customPolicy.AppliesTo === 'All')
                    ) {
                        retVal.step = customPolicy.StepKey;
                        if (customPolicy.StepTypeID) {
                            retVal.stepTypeID = customPolicy.StepTypeID;
                        }
                        const rawNextStep = response.nextStep as unknown as Record<string, unknown>;
                        const explicitData = rawNextStep['customStepData'];
                        const sanitizeCustomData = (obj: Record<string, unknown>): Record<string, unknown> => {
                            const safe: Record<string, unknown> = {};
                            for (const [k, v] of Object.entries(obj)) {
                                if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
                                safe[k] = v;
                            }
                            return safe;
                        };
                        if (explicitData && typeof explicitData === 'object' && !Array.isArray(explicitData)) {
                            retVal.customStepData = sanitizeCustomData(explicitData as Record<string, unknown>);
                        } else {
                            const { type: _ignoredType, ...restFields } = rawNextStep;
                            const sanitized = sanitizeCustomData(restFields);
                            if (Object.keys(sanitized).length > 0) {
                                retVal.customStepData = sanitized;
                            }
                        }
                    } else {
                        retVal.step = 'Retry';
                        retVal.errorMessage = `Unknown next step type: ${response.nextStep.type}`;
                    }
                    break;
                }
            }
            return retVal as BaseAgentNextStep<P>;
        } catch (error) {
            LogError(`Error in LoopAgentType.DetermineNextStep: ${error.message}`);
            return this.createRetryStep(`Failed to parse loop agent response: ${error.message}`);
        }
    }

    /** Whether the response requests an Actions or Sub-Agent step that carries a valid finishIf. */
    private isGatedStep(response: LoopAgentResponse): boolean {
        const nextStep = response.nextStep;
        const isGateable = (nextStep?.type === 'Actions' && (nextStep.actions?.length ?? 0) > 0)
            || (nextStep?.type === 'Sub-Agent' && Boolean(nextStep.subAgent));
        return isGateable && this.isValidFinishIf(nextStep?.finishIf);
    }

    /** Returns a valid finishIf to carry onto the step, or drops an invalid one with a log line. */
    private carryFinishIf(candidate: unknown, stepType: 'Actions' | 'Sub-Agent'): AgentFinishIf | undefined {
        if (candidate === undefined) {
            return undefined;
        }
        if (this.isValidFinishIf(candidate)) {
            return candidate;
        }
        LogStatusEx({
            message: `⚠️ Loop Agent: dropped an invalid finishIf on a ${stepType} step (it needs one to three non-empty questions and a non-empty message)`,
            verboseOnly: true
        });
        return undefined;
    }

    /** A valid finishIf has one to three non-empty string questions and a non-empty string message. */
    private isValidFinishIf(candidate: unknown): candidate is AgentFinishIf {
        return IsValidFinishIf(candidate);
    }

    /**
     * Validates that the response conforms to the expected LoopAgentResponse structure.
     * 
     * @param {any} response - The response to validate
     * @returns {boolean} True if the response is valid, false otherwise
     * 
     * @protected
     */
    protected isValidLoopResponse(simpleResponse: unknown): {success: boolean, message?: string} {
        // Check required fields, first cast the simpleResponse to LoopAgentResponse
        // so we get the benefit of TypeScript's type checking below in this method
        const response = simpleResponse as LoopAgentResponse;

        if (typeof response !== 'object' || response === null) {
            return {success: false, message: 'Invalid response format'};
        }

        if (!response.taskComplete) {
            // if not provided, default to false to make processing work
            response.taskComplete = false;
        }

        if (typeof response.taskComplete !== 'boolean') {
            LogError('LoopAgentResponse missing required field: taskComplete');
            return {success: false, message: 'Missing required field: taskComplete'};
        }

        // nextStep is optional when taskComplete is true
        if (!response.taskComplete && !response.nextStep) {
            if (response.message?.trim().length > 0 || 
                (
                    typeof response.reasoning === 'string' && 
                    response.reasoning?.trim().length > 0
                )) {
                // in this situation we have a message or reasoning coming back but a malformed response
                // so we can consider it a chat response becuase it is trying to communicate
                // something back, better to provide that back than discarding it entirely
                // possibly we will make this configurable in the future
                response.nextStep = {
                    type: 'Chat'
                };

                if (response.message?.trim().length === 0) {
                    // this means reasoning was provided but no message, copy reasoning to message 
                    // as you shouldn't ever have that but we can handle it gracefully
                    response.message = response.reasoning;
                }
            }
            else if (response.payloadChangeRequest?.newElements ||
                    response.payloadChangeRequest?.updateElements ||
                    response.payloadChangeRequest?.replaceElements ||
                    response.payloadChangeRequest?.removeElements) {
                // the AI forgot to mark taskComplete as true but provided a payloadChangeRequest
                // with changes to the elements, so we can consider this a valid response
                // and we can consider it attempting to have a taskComplete = true
                // and validation will catch if it didn't actually complete and drive a retry
                response.message = 'taskComplete set to true automatically due to payloadChangeRequest and no nextStep provided by AI';
                response.taskComplete = true;
            }
            else {
                LogError('LoopAgentResponse requires nextStep when taskComplete is false');
                return {
                        success: false,
                        message: `Missing nextStep is a required field when taskComplete is false
                                  Per the LoopAgentResponse structure, nextStep is an object with a key called type that can be: 
                                  - "Actions", 
                                  - "Sub-Agent"
                                  - "Chat"
                                  If taskComplete is true, nextStep is optional.
                                  If taskComplete is false, nextStep is required and fill in type with the appropriate value!`};
            }
        }

        // Validate nextStep structure if present
        if (response.nextStep) {
            // Derived from LOOP_NEXT_STEP_TYPES so this accept-list can never drift from the union.
            const validStepTypes = LOOP_NEXT_STEP_TYPES.map(t => t.toLowerCase());
            let lcaseType = response.nextStep.type?.toLowerCase().trim();
            // allow the AI to mess up the case, but we need to validate it

            // be smart/lenient about missing types. if type is missing but we have a nextStep.subAgent/subAgents, default to sub-agent and if type is missing and we have nextStep.actions, default to actions
            if (!lcaseType && (response.nextStep.subAgent || (response.nextStep.subAgents && response.nextStep.subAgents.length > 0))) {
                response.nextStep.type = 'Sub-Agent'; // update the data structure to have the correct type
                lcaseType = 'sub-agent';
            } else if (!lcaseType && response.nextStep.actions && response.nextStep.actions.length > 0) {
                response.nextStep.type = 'Actions'; // update the data structure to have the correct type
                lcaseType = 'actions';
            } else if (!lcaseType && response.nextStep.clientTools && response.nextStep.clientTools.length > 0) {
                response.nextStep.type = 'ClientTools';
                lcaseType = 'clienttools';
            } else if (!lcaseType && response.nextStep.forEach) {
                response.nextStep.type = 'ForEach'; // update the data structure to have the correct type
                lcaseType = 'foreach';
            } else if (!lcaseType && response.nextStep.while) {
                response.nextStep.type = 'While'; // update the data structure to have the correct type
                lcaseType = 'while';
            } else if (!lcaseType && response.nextStep.pipeline?.steps?.length) {
                response.nextStep.type = 'Pipeline'; // update the data structure to have the correct type
                lcaseType = 'pipeline';
            } else if (!lcaseType && response.nextStep.skills && response.nextStep.skills.length > 0) {
                response.nextStep.type = 'Skill'; // update the data structure to have the correct type
                lcaseType = 'skill';
            } else if (!lcaseType && response.nextStep.plan) {
                response.nextStep.type = 'Plan'; // update the data structure to have the correct type
                lcaseType = 'plan';
            } else if (!lcaseType && response.nextStep.tasks) {
                response.nextStep.type = 'Tasks'; // update the data structure to have the correct type
                lcaseType = 'tasks';
            } else if (!lcaseType && response.nextStep.handoff) {
                response.nextStep.type = 'Handoff'; // update the data structure to have the correct type
                lcaseType = 'handoff';
            }

            if (!validStepTypes.includes(lcaseType)) {
                const customPolicy = lcaseType
                    ? AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(response.nextStep.type)
                    : null;
                const isRegisteredCustomLoopStep = Boolean(
                    customPolicy &&
                    !customPolicy.IsBuiltIn &&
                    customPolicy.DefaultEnabledInPrompt &&
                    (customPolicy.AppliesTo === 'Loop' || customPolicy.AppliesTo === 'Both' || customPolicy.AppliesTo === 'All')
                );
                if (!isRegisteredCustomLoopStep) {
                    const message = `LoopAgentResponse has invalid nextStep.type: ${response.nextStep.type}`;
                    LogError(message);
                    return {success: false, message};
                }
            }

            // Validate specific fields based on type
            if (lcaseType === 'actions' && !response.nextStep.actions) {
                const message = 'LoopAgentResponse requires actions array for action type';
                LogError(message);
                return {success: false, message};
            }

            if (lcaseType === 'sub-agent' && !response.nextStep.subAgent && (!response.nextStep.subAgents || response.nextStep.subAgents.length === 0)) {
                const message = 'LoopAgentResponse requires subAgent or subAgents for sub-agent type';
                LogError(message);
                return {success: false, message};
            }

            if (lcaseType === 'chat' && !response.message) {
                // check to see if we have reasoning, if so, use that, otherwise we have to fail
                if (!response.reasoning || response.reasoning.trim().length === 0) {
                    const message = 'LoopAgentResponse requires message for chat type';
                    LogError(message);
                    return {success: false, message};
                } else {
                    // if we have reasoning, use that as the message
                    response.message = response.reasoning;
                }
            }

            if (lcaseType === 'foreach' && !response.nextStep.forEach) {
                const message = 'LoopAgentResponse requires forEach object for ForEach type';
                LogError(message);
                return {success: false, message};
            }

            if (lcaseType === 'while' && !response.nextStep.while) {
                const message = 'LoopAgentResponse requires while object for While type';
                LogError(message);
                return {success: false, message};
            }
        }

        return {success: true};
    }
    /**
     * Injects a payload into the prompt parameters.
     * For LoopAgentType, this could be used to inject previous loop results or context.
     * 
     * @param {T} payload - The payload to inject
     * @param {AIPromptParams} prompt - The prompt parameters to update
     * @param {object} agentInfo - Agent identification info (unused by LoopAgentType)
     */
    public async InjectPayload<T = any, ATS = any>(
        payload: T, 
        agentTypeState: ATS,
        prompt: AIPromptParams,
        agentInfo: { agentId: string; agentRunId?: string }
    ): Promise<void> {
        if (!prompt)
            throw new Error('Prompt parameters are required for payload injection');
        if (!prompt.data )
            prompt.data = {};

        prompt.data[BaseAgentType.CURRENT_PAYLOAD_PLACEHOLDER] = payload || {};
    }

    /**
     * Determines the initial step for loop agent types.
     * 
     * Loop agents always start with a prompt execution to determine the initial actions.
     * 
     * @param {ExecuteAgentParams} params - The full execution parameters
     * @returns {Promise<BaseAgentNextStep<P> | null>} Always returns null to use default behavior
     * 
     * @override
     * @since 2.76.0
     */
    public async DetermineInitialStep<P = any>(params: ExecuteAgentParams<P>): Promise<BaseAgentNextStep<P> | null> {
        // Loop agents always start with a prompt execution
        return null;
    }

    /**
     * Pre-processes steps for loop agent types.
     * 
     * Loop agents use the default next step behavior which executes the prompt again.
     * 
     * @param {ExecuteAgentParams} params - The full execution parameters
     * @param {BaseAgentNextStep} step - The step that needs to be preprocessed
     * @returns {Promise<BaseAgentNextStep<P> | null>} Always returns null to use default behavior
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
        // Loop agents use default next step behavior (execute prompt)
        return null;
    }

    /**
     * Gets the prompt to use for a specific step.
     * Loop agents always use the default prompt from configuration.
     *
     * @param {ExecuteAgentParams} params - The execution parameters (unused)
     * @param {AgentConfiguration} config - The loaded agent configuration
     * @param {BaseAgentNextStep | null} previousDecision - The previous step decision (unused)
     * @returns {Promise<MJAIPromptEntityExtended | null>} Returns config.childPrompt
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
        // Loop agents always use the default prompt from configuration
        return config.childPrompt || null;
    }

    /**
     * Pre-processes action parameters to resolve conversation references.
     *
     * Loop agents get action parameters directly from the LLM's JSON response.
     * This method resolves any "conversation.*" references in those parameters
     * before the actions are executed.
     *
     * @param {AgentAction[]} actions - The actions that will be executed (modified in place)
     * @param {P} currentPayload - The current payload
     * @param {ATS} agentTypeState - The agent type state
     * @param {BaseAgentNextStep<P>} currentStep - The current step being executed
     * @param {ExecuteAgentParams<P>} params - The execution parameters with conversation messages
     *
     * @returns {Promise<void>} Actions are modified in place
     *
     * @override
     * @since 2.120.0
     */
    public async PreProcessActionStep<P = any, ATS = any>(
        actions: AgentAction[],
        currentPayload: P,
        agentTypeState: ATS,
        currentStep: BaseAgentNextStep<P>,
        params?: ExecuteAgentParams<P>
    ): Promise<void> {
        // Resolve conversation references in action parameters
        for (const action of actions) {
            if (action.params) {
                action.params = this.resolveConversationReferences(action.params, params) as Record<string, unknown>;
            }
        }
    }

    /**
     * Recursively resolves conversation references in action parameters.
     *
     * Handles nested objects and arrays, resolving any string values that start
     * with "conversation." using the ConversationMessageResolver.
     *
     * @param {unknown} value - The value to resolve (can be object, array, string, or primitive)
     * @param {ExecuteAgentParams} params - The execution parameters with conversation messages
     * @returns {unknown} The resolved value
     *
     * @private
     */
    private resolveConversationReferences(value: unknown, params?: ExecuteAgentParams): unknown {
        if (typeof value === 'string') {
            // Check if this is a conversation reference
            const trimmedValue = value.trim();
            if (ConversationMessageResolver.isConversationReference(trimmedValue) && params?.conversationMessages) {
                return ConversationMessageResolver.resolve(trimmedValue, params.conversationMessages);
            }
            return value;
        } else if (Array.isArray(value)) {
            // Recursively resolve array elements
            return value.map(item => this.resolveConversationReferences(item, params));
        } else if (value && typeof value === 'object') {
            // Recursively resolve object properties
            const resolvedObj: Record<string, unknown> = {};
            for (const [key, val] of Object.entries(value)) {
                resolvedObj[key] = this.resolveConversationReferences(val, params);
            }
            return resolvedObj;
        } else {
            // Primitives (numbers, booleans, null, undefined) pass through
            return value;
        }
    }


}

