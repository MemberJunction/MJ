/**
 * @fileoverview The seam where a Flow agent stops being walked and starts being dispatched (C1.3).
 *
 * **What this replaces.** A Flow agent used to execute inside its own agent run: one program
 * counter, one step at a time, `AIAgentRunStep` rows, and nothing durable — a page reload lost the
 * work, a server restart orphaned it, and no channel other than the one that started it could see
 * it. The traversal semantics lived in `FlowAgentType` and were reachable from nowhere else, which
 * is why the dispatcher grew a second, subtly different implementation of the same rules.
 *
 * **What it becomes.** The flow's persisted metadata compiles to a `TaskGraphSpec`
 * ({@link CompileFlowToTaskGraph}) and is handed to the same submitter every emitted task graph
 * uses. From that point a Flow agent is not special: it is Task rows owned by a server-side
 * dispatcher, with the same claiming, retry, skip and failure semantics as any other graph.
 *
 * This module is deliberately thin — it resolves what the compiler cannot see (names behind IDs)
 * and nothing else. Every traversal rule lives in the compiler or the dispatcher, because a rule
 * that lives here is a rule the two executors no longer share, which is the drift this whole track
 * exists to end.
 *
 * @module @memberjunction/ai-agents
 */
import { UUIDsEqual } from '@memberjunction/global';
import {
    CompileFlowToTaskGraph,
    FormatValidationErrors,
    ValidateTaskGraphSpec,
    type FlowCompileResult,
    type FlowCompilerOptions,
    type FlowCompilerPath,
    type IFlowAgentTypeConfiguration,
    type FlowCompilerStep,
    type TaskGraphSpec,
    type TaskGraphValidationError,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetProviderScopedActions, GetProviderScopedAIEngine } from '../learning/CanonLearningPromptUtils';
import type { MJAIAgentStepEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';

/**
 * The graph with the payload a flow was started with as the input of each of its starting steps.
 *
 * A dispatched step sees its own `inputPayload` merged with what the steps before it produced, and
 * hands all of it on, so a value given to the starting steps reaches every step, as the one payload
 * an in-run flow carries does. The definition is not changed by it: `flow-definition-digest` leaves
 * `inputPayload` out. A flow run as a step of another flow (`child-flow.ts`) and one started for an
 * enrolled record (`WorkflowEnrollmentGraphStarter`) are given their input the same way.
 *
 * The dispatcher runs from the Task rows alone, so a payload left on the agent run reaches no step:
 * the workflow completes having worked on nothing, which is what a scheduled workflow's starting
 * payload used to do.
 */
function SeedStartingSteps(spec: TaskGraphSpec, payload: Record<string, unknown>): TaskGraphSpec {
    if (Object.keys(payload).length === 0) {
        return spec;
    }
    return {
        ...spec,
        tasks: spec.tasks.map((task) =>
            task.dependsOn.length > 0 ? task : { ...task, inputPayload: { ...payload, ...task.inputPayload } }
        ),
    };
}

/** Whether a payload can be handed to a workflow's steps, which read their inputs by name. No payload counts. */
function isNamedValues(payload: unknown): payload is Record<string, unknown> | null | undefined {
    return payload == null || (typeof payload === 'object' && !Array.isArray(payload));
}

/** Projects a step entity onto the compiler's input shape. */
function toCompilerStep(step: MJAIAgentStepEntity): FlowCompilerStep {
    return {
        ID: step.ID,
        Name: step.Name,
        Description: step.Description,
        StepType: step.StepType,
        StartingStep: step.StartingStep === true,
        Status: step.Status,
        ActionID: step.ActionID,
        SubAgentID: step.SubAgentID,
        PromptID: step.PromptID,
        LoopBodyType: step.LoopBodyType,
        Configuration: step.Configuration,
        ActionInputMapping: step.ActionInputMapping,
        ActionOutputMapping: step.ActionOutputMapping,
        TimeoutSeconds: step.TimeoutSeconds,
        RetryCount: step.RetryCount,
        OnErrorBehavior: step.OnErrorBehavior,
        PositionX: step.PositionX,
        PositionY: step.PositionY,
        Width: step.Width,
        Height: step.Height,
    };
}

/** Projects a step-path entity onto the compiler's input shape. */
function toCompilerPath(path: MJAIAgentStepPathEntity): FlowCompilerPath {
    return {
        ID: path.ID,
        OriginStepID: path.OriginStepID,
        DestinationStepID: path.DestinationStepID,
        Condition: path.Condition,
        Priority: path.Priority,
        PathPoints: path.PathPoints,
    };
}

/**
 * Reads a Flow agent's design-time graph out of `AIEngine`'s caches and compiles it.
 *
 * Synchronous by nature — `GetAgentSteps` / `GetPathsFromStep` are filters over already-loaded
 * arrays — so compilation costs nothing beyond the walk itself and can happen on the agent's
 * critical path without a round trip.
 *
 * Name resolution is the one thing the compiler cannot do for itself: a step stores `SubAgentID`,
 * `ActionID`, `PromptID`, while a `TaskGraphSpec` addresses all three **by name** so a graph stays
 * readable and portable. An ID that resolves to nothing is reported by the compiler as an
 * `UnresolvedReference`, never silently emitted as a task pointing at nothing.
 *
 * @param agentID  the Flow agent whose steps and paths to compile
 * @param agentName  becomes the compiled graph's `workflowName`, and the parent Task's name
 * @param reasoning  optional provenance carried onto the parent task's description
 */
export function CompileFlowAgentToTaskGraph(
    agentID: string,
    agentName: string,
    reasoning?: string,
    isolation?: FlowCompilerOptions['Isolation'],
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): FlowCompileResult {
    const catalog = GetProviderScopedAIEngine(provider, contextUser);
    const stepEntities = catalog.GetAgentSteps(agentID) ?? [];
    const pathEntities = stepEntities.flatMap((s) => catalog.GetPathsFromStep(s.ID) ?? []);
    const agent = (catalog.Agents ?? []).find((a) => UUIDsEqual(a.ID, agentID));
    const resolvedIsolation = isolation ?? agent?.Isolation;
    let config: IFlowAgentTypeConfiguration = {};
    try {
        if (agent?.TypeConfiguration?.trim()) config = JSON.parse(agent.TypeConfiguration);
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    } catch {
        return { Success: false, Excluded: [], Errors: [{ Code: 'UnsupportedStepType', Message: 'Invalid Flow TypeConfiguration.' }] };
    }
    const budget = { ...config.workflowBudget };
    if (agent?.MaxCostPerRun != null) budget.MaxCostUsd ??= agent.MaxCostPerRun;
    if (agent?.MaxTimePerRun != null) budget.MaxWallClockMs ??= agent.MaxTimePerRun * 1000;
    if (Object.keys(budget).length) config.workflowBudget = budget;

    const scopedActions = GetProviderScopedActions(provider, contextUser);
    const options: FlowCompilerOptions = {
        WorkflowName: agentName,
        Reasoning: reasoning,
        ...(resolvedIsolation ? { Isolation: resolvedIsolation } : {}),
        ResolveAgentName: (id) => (catalog.Agents ?? []).find((a) => UUIDsEqual(a.ID, id))?.Name ?? null,
        ResolveActionName: (id) => scopedActions.find((a) => UUIDsEqual(a.ID, id))?.Name ?? null,
        ResolvePromptName: (id) => (catalog.Prompts ?? []).find((p) => UUIDsEqual(p.ID, id))?.Name ?? null,
        // Flows have always been walked by a single program counter, so a fan-out is an exclusive
        // choice rather than a parallel start. Compiling as 'parallel' would begin executing
        // branches these flows have never executed. See the compiler's TraversalMode doc.
        TypeConfiguration: config,
        TraversalMode: config.traversalMode ?? 'sequential',
    };

    return CompileFlowToTaskGraph(stepEntities.map(toCompilerStep), pathEntities.map(toCompilerPath), options);
}

/**
 * Renders compile failures for a person, in workflow vocabulary (D18 — never graph/DAG/node).
 *
 * A flow that cannot compile is an authoring problem the user can fix in the editor, so the message
 * has to name the step and say what is wrong with it. "Compilation failed" would send them to us.
 */
export function FormatFlowCompileErrors(result: FlowCompileResult): string {
    if (result.Errors.length === 0) return '';
    return result.Errors.map((e) => `[${e.Code}] ${e.Message}`).join('\n');
}

/**
 * Renders the task-graph validator's refusals of a compiled workflow for its author.
 *
 * A compiled graph's tempIds are step IDs, so the validator's messages name steps by ID where the
 * author knows them by name: an incomplete Choice fork, for one, is reported by its exclusive group,
 * which is its origin step's ID. Every step ID in a message becomes that step's name.
 *
 * One pass over the message, so a name just written in is never searched again: a step whose name
 * happens to contain another step's ID keeps its name.
 */
export function FormatFlowValidationErrors(errors: readonly TaskGraphValidationError[], spec: TaskGraphSpec): string {
    const nameByID = new Map<string, string>();
    for (const task of spec.tasks) {
        if (task.tempId && task.name) nameByID.set(task.tempId.toLowerCase(), task.name);
    }
    if (nameByID.size === 0) return FormatValidationErrors(errors);

    // Longest first, so an ID that is a prefix of another never wins the match.
    const ids = [...nameByID.keys()].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const anyID = new RegExp(ids.join('|'), 'gi');
    const named = (message: string): string => message.replace(anyID, (id) => nameByID.get(id.toLowerCase()) ?? id);
    return FormatValidationErrors(errors.map((e) => ({ ...e, Message: named(e.Message) })));
}

/**
 * Returns active steps in `steps` that require the detached task-graph dispatcher and cannot run
 * inside the in-run walker (`Human`, `Wait`, `External`, or `ForEach` steps configured with `enqueue`).
 */
export function FindDispatcherOnlyFlowSteps(
    steps: ReadonlyArray<Pick<MJAIAgentStepEntity, 'Name' | 'StepType' | 'Status' | 'Configuration'>>
): Array<Pick<MJAIAgentStepEntity, 'Name' | 'StepType' | 'Status' | 'Configuration'>> {
    return steps.filter((step) => {
        if (step.Status !== 'Active') return false;
        if (step.StepType === 'Human' || step.StepType === 'Wait' || step.StepType === 'External') return true;
        if (step.StepType === 'ForEach' && typeof step.Configuration === 'string' && step.Configuration.trim().length > 0) {
            try {
                const parsed = JSON.parse(step.Configuration) as Record<string, unknown>;
                return Boolean(parsed && typeof parsed === 'object' && parsed['enqueue'] && typeof parsed['enqueue'] === 'object');
            } catch {
                return false;
            }
        }
        return false;
    });
}

/**
 * Returns `true` when the Flow agent has at least one active step with `StepType === 'Custom'`.
 * Custom steps invoke `BaseAgentStepHandler.Execute(ctx, ...)` in-process and cannot run on the
 * detached task-graph dispatcher.
 */
export function HasActiveCustomFlowSteps(
    agentID: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): boolean {
    const activeSteps = GetProviderScopedAIEngine(provider, contextUser).GetAgentSteps(agentID, 'Active') ?? [];
    return activeSteps.some((step) => step.StepType === 'Custom');
}

/**
 * Determines whether a Flow agent run executes `'inRun'` or on the task-graph `'dispatch'` engine,
 * automatically routing flows with active `'Custom'` steps to `'inRun'` unless the caller
 * explicitly requested `'dispatch'` (C-R1-4).
 */
export function ResolveFlowExecutionMode(
    agentID: string,
    hasParentRun: boolean,
    requested?: 'inRun' | 'dispatch',
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): { Mode: 'inRun' | 'dispatch'; Reason: string } {
    if (requested === 'inRun') {
        return { Mode: 'inRun', Reason: 'requested by the caller' };
    }
    if (hasParentRun) {
        return { Mode: 'inRun', Reason: 'running as a sub-agent, so the calling run needs its result' };
    }
    if (requested !== 'dispatch' && HasActiveCustomFlowSteps(agentID, provider, contextUser)) {
        return { Mode: 'inRun', Reason: 'workflow contains custom step handler(s) that run in-process' };
    }
    return {
        Mode: 'dispatch',
        Reason:
            requested === 'dispatch'
                ? 'requested by the caller'
                : 'default for a run with no parent run (a top-level run, or a nested task whose submitting run did not resolve)',
    };
}

/**
 * Compiles and validates a Flow agent's steps/paths against `CompileFlowToTaskGraph` and
 * `ValidateTaskGraphSpec`.
 *
 * - In `'dispatch'` mode (`AllowCustomStepPlaceholders: false`), active `'Custom'` steps fail
 *   loudly instructing callers to use `executionMode: 'inRun'`.
 * - In `'inRun'` mode (`AllowCustomStepPlaceholders: true`, used for pre-flight `'Decision'`
 *   graph checks), `'Custom'` steps are substituted with synthetic `'External'` placeholders so
 *   cycle, Choice-fork, and decision-key validation still run without false-failing on
 *   `UnsupportedStepType` (C-R1-4).
 * - `StartingPayload`, given by a run about to be dispatched, becomes the starting steps' input
 *   ({@link SeedStartingSteps}). One that is not an object of named values is refused.
 */
export function CompileAndValidateFlowAgent(
    agentID: string,
    agentName: string,
    reasoning: string | undefined,
    isolation: FlowCompilerOptions['Isolation'] | undefined,
    options?: { AllowCustomStepPlaceholders?: boolean; Provider?: IMetadataProvider; ContextUser?: UserInfo; StartingPayload?: unknown }
): { Spec: TaskGraphSpec; Excluded: FlowCompileResult['Excluded'] } | { ErrorMessage: string } {
    const catalog = GetProviderScopedAIEngine(options?.Provider, options?.ContextUser);
    const stepEntities = catalog.GetAgentSteps(agentID) ?? [];
    const activeCustomSteps = stepEntities.filter((s) => s.Status === 'Active' && s.StepType === 'Custom');
    if (activeCustomSteps.length > 0) {
        const dispatcherOnlySteps = FindDispatcherOnlyFlowSteps(stepEntities);
        if (dispatcherOnlySteps.length > 0) {
            const customNames = activeCustomSteps.map((s) => `'${s.Name}'`).join(', ');
            const dispNames = dispatcherOnlySteps.map((s) => `'${s.Name}'`).join(', ');
            return {
                ErrorMessage:
                    `Workflow '${agentName}' combines in-process Custom step(s) (${customNames}) with ` +
                    `dispatcher-only step(s) (${dispNames}). Custom steps require executionMode 'inRun' while ` +
                    `${dispNames} require the task-graph dispatcher; split these into separate workflows.`,
            };
        }
        if (!options?.AllowCustomStepPlaceholders) {
            const names = activeCustomSteps.map((s) => `'${s.Name}'`).join(', ');
            return {
                ErrorMessage:
                    `Workflow '${agentName}' contains Custom step(s) (${names}) which execute in-process via ` +
                    `BaseAgentStepHandler and require agentTypeParams.executionMode = 'inRun' (cannot run on the task-graph dispatcher).`,
            };
        }
    }

    let compiled: FlowCompileResult;
    if (activeCustomSteps.length > 0 && options?.AllowCustomStepPlaceholders) {
        const pathEntities = stepEntities.flatMap((s) => catalog.GetPathsFromStep(s.ID) ?? []);
        const resolvedIsolation =
            isolation ?? (catalog.Agents ?? []).find((a) => UUIDsEqual(a.ID, agentID))?.Isolation;
        const compilerSteps = stepEntities.map((step): FlowCompilerStep => {
            const base = toCompilerStep(step);
            if (base.StepType === 'Custom') {
                return {
                    ...base,
                    StepType: 'External',
                    Configuration: JSON.stringify({ domain: 'custom-step-placeholder' }),
                };
            }
            return base;
        });
        const scopedActions = GetProviderScopedActions(options?.Provider, options?.ContextUser);
        const compilerOptions: FlowCompilerOptions = {
            WorkflowName: agentName,
            Reasoning: reasoning,
            ...(resolvedIsolation ? { Isolation: resolvedIsolation } : {}),
            ResolveAgentName: (id) => (catalog.Agents ?? []).find((a) => UUIDsEqual(a.ID, id))?.Name ?? null,
            ResolveActionName: (id) => scopedActions.find((a) => UUIDsEqual(a.ID, id))?.Name ?? null,
            ResolvePromptName: (id) => (catalog.Prompts ?? []).find((p) => UUIDsEqual(p.ID, id))?.Name ?? null,
            TraversalMode: 'sequential',
        };
        compiled = CompileFlowToTaskGraph(compilerSteps, pathEntities.map(toCompilerPath), compilerOptions);
    } else {
        compiled = CompileFlowAgentToTaskGraph(agentID, agentName, reasoning, isolation, options?.Provider, options?.ContextUser);
    }

    if (!compiled.Success || !compiled.Spec) {
        return { ErrorMessage: `Workflow '${agentName}' could not be prepared to run:\n${FormatFlowCompileErrors(compiled)}` };
    }

    const validation = ValidateTaskGraphSpec(compiled.Spec);
    if (!validation.Valid) {
        return {
            ErrorMessage: `Workflow '${agentName}' could not be prepared to run:\n${FormatFlowValidationErrors(validation.Errors, compiled.Spec)}`,
        };
    }

    const payload = options?.StartingPayload;
    if (!isNamedValues(payload)) {
        return {
            ErrorMessage:
                `Workflow '${agentName}' was started with a payload that is ` +
                `${Array.isArray(payload) ? 'an array' : `a ${typeof payload}`}. Its steps read their inputs by ` +
                `name, so the payload must be an object, such as { "items": [...] }.`,
        };
    }
    return { Spec: SeedStartingSteps(compiled.Spec, payload ?? {}), Excluded: compiled.Excluded };
}
