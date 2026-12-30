/**
 * @fileoverview Compiles a design-time Flow into an executable `TaskGraphSpec` (Track C1.1).
 *
 * **The missing edge.** A Flow agent's graph is already persisted metadata (`AIAgentStep` +
 * `AIAgentStepPath`) and `TaskGraphSpec` is already the engine's contract — but nothing turned one
 * into the other, so flows ran on a second traversal engine that wrote `AIAgentRunStep` rows while
 * the dispatcher wrote `Task` rows. This is that edge, and it is a pure function so it can be
 * differentially tested against the engine it replaces before anything changes execution.
 *
 * **`traversalMode` is a compiler input, not a runtime flag** — the single most important idea here.
 * A flow's `sequential` default is NOT "run the branches in order": the walker takes the
 * highest-priority *satisfied* edge and discards the rest. Compiling that to a dependency chain
 * would execute branches the author's flow has never executed. It is an exclusive choice, resolved
 * at run time, so it compiles to an `exclusiveGroup` — and satisfaction, being a property of the
 * live payload, is not knowable at compile time at all.
 *
 * @module @memberjunction/ai-core-plus
 */
import type { TaskGraphIsolationLevel } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentStepEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { WorkflowDiagramOverlay } from '@memberjunction/workflow-studio-core';
import { RewriteDecisionReferences } from './decision-conditions';
import { ReadFlowDecisionStepConfiguration } from './flow-decision-step';
import { DetectCycle, type TaskGraphEdge, type TaskGraphNode } from '@memberjunction/graph';
import {
    TaskNode,
    type TaskGraphDependency,
    type TaskGraphNodeConfigMap,
    type TaskGraphSpec,
    type TaskGraphSpecNode,
    type NodeExecutionPolicy,
    type NodeLayout,
    type TaskNodeBase,
} from './task-graph-spec';
import type { ForEachEnqueueOperation, ForEachOperation, LoopBodyActionStep } from '../foreach-operation';
import type { WhileOperation } from '../while-operation';

/**
 * The step columns the compiler reads.
 *
 * Field types are derived from the entity rather than restated, so a value CodeGen adds to a CHECK
 * constraint flows through instead of silently failing to match a hand-copied union. This is a
 * superset of `AgentSpec.AgentStep`, which omits `Status`, the policy columns and the layout columns.
 */
export type FlowCompilerStep = {
    ID: string;
    Name: string;
    Description?: string | null;
    StepType: MJAIAgentStepEntity['StepType'];
    StartingStep: boolean;
    Status: MJAIAgentStepEntity['Status'];

    ActionID?: string | null;
    SubAgentID?: string | null;
    PromptID?: string | null;
    LoopBodyType?: MJAIAgentStepEntity['LoopBodyType'];
    Configuration?: string | null;
    ActionInputMapping?: string | null;
    ActionOutputMapping?: string | null;

    TimeoutSeconds?: number | null;
    RetryCount?: number | null;
    OnErrorBehavior?: MJAIAgentStepEntity['OnErrorBehavior'];

    PositionX?: number | null;
    PositionY?: number | null;
    Width?: number | null;
    Height?: number | null;
};

/** The path columns the compiler reads. */
export type FlowCompilerPath = {
    ID: string;
    OriginStepID: string;
    DestinationStepID: string;
    Condition?: string | null;
    Priority: number;
    PathPoints?: string | null;
};

/** Everything the compiler cannot derive from the graph itself. */
/** Stored in AIAgent.TypeConfiguration. Path and diagram IDs are remapped on AgentSpecSync insert. */
export type IFlowAgentTypeConfiguration = Pick<TaskGraphSpec,
    'failurePolicy' | 'failureSemantics' | 'traversalMode' | 'workflowBudget' | 'limitsOverride' | 'dispatch' | 'queueTopic'> & {
    paths?: Record<string, Pick<TaskGraphDependency, 'exclusiveGroup' | 'sequence' | 'dependencyType'>>;
    diagram?: WorkflowDiagramOverlay;
};

export type FlowStepSettings = {
    message?: string;
    presetName?: string;
    templateParameters?: Record<string, string>;
    prompt?: ForEachOperation['prompt'];
    subAgent?: ForEachOperation['subAgent'];
    isFinallyStep?: boolean;
    joinMode?: TaskNodeBase['joinMode'];
    compensation?: TaskGraphNodeConfigMap['Action']['compensation'];
    /** The standalone step editor can request rollback without writing the parent agent row. */
    failurePolicy?: TaskGraphSpec['failurePolicy'];
    policy?: NodeExecutionPolicy;
    subGraph?: true | TaskGraphNodeConfigMap['Agent']['subGraph'];
};

export type FlowCompilerOptions = {
    TypeConfiguration?: IFlowAgentTypeConfiguration;
    /** Name for the compiled graph — the agent's name. */
    WorkflowName: string;
    /** Why this graph exists, carried to the parent task's description. */
    Reasoning?: string;
    /** Resolves a sub-agent ID to its name; the spec addresses agents by name. */
    ResolveAgentName: (agentID: string) => string | null;
    /** Resolves an action ID to its name. */
    ResolveActionName: (actionID: string) => string | null;
    /** Resolves a prompt ID to its name. */
    ResolvePromptName: (promptID: string) => string | null;
    /**
     * How the flow advances when more than one outgoing edge is satisfied.
     *
     * Defaults to `'sequential'`, matching the runtime. That default is load-bearing: flows drawn
     * with fan-out shapes were historically walked by a single program counter, so compiling them
     * as parallel would start executing branches their authors have never seen run.
     */
    TraversalMode?: 'sequential' | 'parallel';
    /** Fan-in rule in parallel mode. `'all'` (AND-join) is the default. */
    JoinMode?: 'all' | 'any';
    /** Execution isolation level carried from the owning Flow agent onto the compiled graph. */
    Isolation?: MJAIAgentEntity['Isolation'] | TaskGraphIsolationLevel;
};

/** Why a flow could not be compiled, in workflow vocabulary (D18 — never graph/DAG/node). */
export type FlowCompileError = {
    Code:
        | 'NoStartingStep'
        | 'UnreachableStartingStep'
        | 'LoopDetected'
        | 'UnresolvedReference'
        | 'UnsupportedStepType'
        /** A Decision step's `Configuration` cannot be read, or asks questions a decision cannot answer. */
        | 'InvalidDecisionStep'
        /** Two Decision steps share a key, so a path condition could not say which one it reads. */
        | 'DuplicateDecisionKey'
        /** A path condition reads `decisions.<key>` and no Decision step in the workflow has that key. */
        | 'UnknownDecisionKey';
    Message: string;
    /** The offending step, when attributable. */
    StepID?: string;
};

export type FlowCompileResult = {
    Success: boolean;
    Spec?: TaskGraphSpec;
    Errors: FlowCompileError[];
    /** Steps excluded from the compiled graph, and why — reported rather than silently dropped. */
    Excluded: Array<{ StepID: string; Reason: 'NotActive' | 'Unreachable' }>;
};

/**
 * Compiles a flow's steps and paths into a `TaskGraphSpec`.
 *
 * The order of the phases below is load-bearing and is the plan's §7:
 * exclusion → entry points → reachability prune → cycle rejection → emission.
 */
export function CompileFlowToTaskGraph(
    steps: readonly FlowCompilerStep[],
    paths: readonly FlowCompilerPath[],
    options: FlowCompilerOptions,
): FlowCompileResult {
    const errors: FlowCompileError[] = [];
    const excluded: FlowCompileResult['Excluded'] = [];

    // ── 1. Exclusion ─────────────────────────────────────────────────────────
    // Non-Active steps are excluded ENTIRELY — no node, and no dependency from any path touching
    // them in either direction. Never emit-with-dropped-edges: a node whose edges were dropped has
    // no prerequisites left, which makes it immediately eligible and it would run at wave one.
    const config = options.TypeConfiguration ?? {};
    const enabled = steps.filter((s) => s.Status === 'Active');
    const cleanup = enabled.filter((s) => parseJSONObject(s.Configuration)['isFinallyStep'] === true);
    const cleanupIDs = new Set(cleanup.map((s) => s.ID));
    const active = enabled.filter((s) => !cleanupIDs.has(s.ID));
    if (paths.some((p) => cleanupIDs.has(p.OriginStepID) || cleanupIDs.has(p.DestinationStepID))) {
        errors.push({ Code: 'UnsupportedStepType', Message: 'Finally actions run after all forward steps and cannot have paths.' });
    }
    for (const s of steps) if (s.Status !== 'Active') excluded.push({ StepID: s.ID, Reason: 'NotActive' });

    const activeIDs = new Set(active.map((s) => s.ID));
    const livePaths = paths.filter((p) => activeIDs.has(p.OriginStepID) && activeIDs.has(p.DestinationStepID));

    // ── 2. Entry points ──────────────────────────────────────────────────────
    // Every active step marked StartingStep is an entry root of the compiled graph. Multiple
    // starting steps compile as parallel wave-1 roots (dependsOn: []), matching task graphs
    // saved via ConvertTaskGraphToAgentSpec and multi-entry workflows that fan in at a join.
    const startingSteps = active.filter((s) => s.StartingStep === true).sort((a, b) => a.Name.localeCompare(b.Name));
    if (startingSteps.length === 0) {
        errors.push({
            Code: 'NoStartingStep',
            Message: 'This workflow has no active first step, so there is nothing to run. Mark at least one step as a starting step and make sure it is active.',
        });
        return { Success: false, Errors: errors, Excluded: excluded };
    }

    // ── 3. Reachability prune ────────────────────────────────────────────────
    // Anything reachable from any starting step is compiled; disconnected non-starting islands
    // are pruned rather than becoming implicit roots.
    const reachable = computeReachable(startingSteps.map((s) => s.ID), livePaths);
    const compiledSteps = active.filter((s) => reachable.has(s.ID));
    for (const s of active) if (!reachable.has(s.ID)) excluded.push({ StepID: s.ID, Reason: 'Unreachable' });

    const compiledIDs = new Set(compiledSteps.map((s) => s.ID));
    const compiledPaths = livePaths.filter((p) => compiledIDs.has(p.OriginStepID) && compiledIDs.has(p.DestinationStepID));

    // ── 4. Cycle rejection ───────────────────────────────────────────────────
    // The in-run walker tolerates a back-edge; a run-once task DAG cannot — nothing downstream would
    // ever become eligible. Rejected HERE, in workflow vocabulary, because letting it reach the
    // task-graph validator would report it in graph vocabulary to a workflow author (D18).
    const cycleNodes: TaskGraphNode[] = compiledSteps.map((s) => ({ id: s.ID, status: 'Pending' }));
    const cycleEdges: TaskGraphEdge[] = compiledPaths.map((p) => ({
        taskId: p.DestinationStepID,
        dependsOnTaskId: p.OriginStepID,
    }));
    const cycle = DetectCycle(cycleNodes, cycleEdges);
    if (cycle.hasCycle) {
        const names = cycle.path.map((id) => compiledSteps.find((s) => UUIDsEqual(s.ID, id))?.Name ?? id);
        errors.push({
            Code: 'LoopDetected',
            Message: `These steps form a loop: ${names.join(' → ')}. A workflow runs each step once, so express repetition with a ForEach or While step instead.`,
        });
        return { Success: false, Errors: errors, Excluded: excluded };
    }

    // ── 5. Emission ──────────────────────────────────────────────────────────
    // A condition names a Decision step by its key; the compiled node's tempId is its step ID. The
    // conditions are rewritten here, once, so the graph the dispatcher runs names what it contains.
    const decisionKeys = CollectDecisionStepKeys(compiledSteps);
    errors.push(...decisionKeys.Errors);
    const routedPaths = compiledPaths.map((p) => withDecisionStepIDs(p, decisionKeys.StepIDByKey, compiledSteps, errors));
    const dependenciesByDestination = buildDependencies(routedPaths, options);
    const finallyTasks: TaskGraphSpecNode<'Action'>[] = [];
    for (const step of cleanup) {
        const node = emitNode(step, [], options, errors);
        if (node?.kind === 'Action') finallyTasks.push(node as TaskGraphSpecNode<'Action'>);
        else errors.push({ Code: 'UnsupportedStepType', Message: 'Only actions may run as finally steps.', StepID: step.ID });
    }

    const tasks: TaskGraphSpecNode[] = [];
    for (const step of compiledSteps) {
        const node = emitNode(step, dependenciesByDestination.get(step.ID) ?? [], options, errors);
        if (node) tasks.push(node);
    }

    if (errors.length > 0) return { Success: false, Errors: errors, Excluded: excluded };

    return {
        Success: true,
        Spec: {
            workflowName: options.WorkflowName,
            reasoning: options.Reasoning,
            tasks,
            // A flow's failure handling IS its outgoing edges: after a failed step the walker
            // evaluates its paths with the failure in context, and a satisfied one is a recovery
            // path. The dispatcher's default is the opposite, so every compiled flow says so.
            ...(finallyTasks.length ? { finallyTasks } : {}),
            failureSemantics: config.failureSemantics ?? 'edges',
            failurePolicy: compiledSteps.some(requestsRollback) ? 'CompensateCompleted' : config.failurePolicy,
            traversalMode: config.traversalMode ?? options.TraversalMode,
            workflowBudget: config.workflowBudget,
            limitsOverride: config.limitsOverride,
            dispatch: config.dispatch,
            queueTopic: config.queueTopic,
            ...(options.Isolation ? { isolation: options.Isolation } : {}),
        },
        Errors: [],
        Excluded: excluded,
    };
}

function requestsRollback(step: FlowCompilerStep): boolean {
    if (step.StepType !== 'Action') return false;
    const settings: FlowStepSettings = parseJSONObject(step.Configuration);
    return settings.failurePolicy === 'CompensateCompleted' &&
        !!(settings.compensation?.compensationActionId || settings.compensation?.compensationActionName);
}

/** The step columns the Decision key check reads. `MJAIAgentStepEntity` satisfies it as-is. */
export type FlowDecisionKeyStep = Pick<FlowCompilerStep, 'ID' | 'Name' | 'StepType' | 'Configuration'>;

/** A flow's Decision steps by key, and every key more than one of them uses. */
export type FlowDecisionKeys = {
    /** Each key's step ID. A duplicated key maps to the first step that used it. */
    StepIDByKey: Map<string, string>;
    /** One `DuplicateDecisionKey` error per step whose key an earlier step already took. */
    Errors: FlowCompileError[];
};

/**
 * Reads every Decision step's key and refuses any key two of them share.
 *
 * A path condition names a Decision step by key (`decisions.triage.intent`), so a shared key would
 * leave it unsaid which step it reads. Both engines run this: the compiler over the steps it
 * compiles, and the in-run walker over the flow's active steps when a run starts.
 *
 * A step whose configuration cannot be read has no key here; the engine that runs it reports why.
 */
export function CollectDecisionStepKeys(steps: readonly FlowDecisionKeyStep[]): FlowDecisionKeys {
    const keys: FlowDecisionKeys = { StepIDByKey: new Map<string, string>(), Errors: [] };
    const nameByKey = new Map<string, string>();
    for (const step of steps) {
        if (step.StepType !== 'Decision') continue;
        const read = ReadFlowDecisionStepConfiguration(step.Configuration);
        if ('Error' in read) continue;

        const key = read.Config.key;
        const taken = nameByKey.get(key);
        if (taken === undefined) {
            keys.StepIDByKey.set(key, step.ID);
            nameByKey.set(key, step.Name);
            continue;
        }
        keys.Errors.push({
            Code: 'DuplicateDecisionKey',
            Message:
                `Decision steps "${taken}" and "${step.Name}" both use the key "${key}". A path condition names a ` +
                `Decision step by its key (decisions.${key}.<question>), so each Decision step needs its own.`,
            StepID: step.ID,
        });
    }
    return keys;
}

/**
 * A path whose condition names Decision steps by step ID rather than by key, or reports each key it
 * reads that no Decision step here has.
 *
 * A compiled node's `tempId` is its step ID, and that is what the dispatcher keys answers by.
 */
function withDecisionStepIDs(
    path: FlowCompilerPath,
    stepIDByKey: ReadonlyMap<string, string>,
    steps: readonly FlowCompilerStep[],
    errors: FlowCompileError[],
): FlowCompilerPath {
    if (!path.Condition?.trim()) return path;

    const rewrite = RewriteDecisionReferences(path.Condition, (key) => stepIDByKey.get(key));
    if (rewrite.Unknown.length > 0) {
        const origin = steps.find((s) => UUIDsEqual(s.ID, path.OriginStepID))?.Name ?? path.OriginStepID;
        const known = [...stepIDByKey.keys()].map((k) => `"${k}"`).join(', ') || 'none';
        for (const key of rewrite.Unknown) {
            errors.push({
                Code: 'UnknownDecisionKey',
                Message:
                    `A path from step "${origin}" reads decisions.${key}, but no Decision step in this workflow that ` +
                    `can run has the key "${key}" (keys: ${known}). The condition was: ${path.Condition}`,
                StepID: path.OriginStepID,
            });
        }
    }
    if (rewrite.Expression === path.Condition) return path;
    // Copied field by field, not spread: callers may pass entity objects, whose fields are getters
    // that a spread silently drops.
    return {
        ID: path.ID,
        OriginStepID: path.OriginStepID,
        DestinationStepID: path.DestinationStepID,
        Condition: rewrite.Expression,
        Priority: path.Priority,
        PathPoints: path.PathPoints,
    };
}

/** Everything reachable from any starting step by following paths forward. */
function computeReachable(entryIDs: readonly string[], paths: readonly FlowCompilerPath[]): Set<string> {
    const forward = new Map<string, string[]>();
    for (const p of paths) {
        const list = forward.get(p.OriginStepID);
        if (list) list.push(p.DestinationStepID); else forward.set(p.OriginStepID, [p.DestinationStepID]);
    }
    const seen = new Set<string>(entryIDs);
    const stack = [...entryIDs];
    while (stack.length > 0) {
        for (const next of forward.get(stack.pop()!) ?? []) {
            if (seen.has(next)) continue;
            seen.add(next);
            stack.push(next);
        }
    }
    return seen;
}

/**
 * Turns paths into dependencies, flipping direction and marking exclusive fan-outs.
 *
 * A path points forward (`Origin → Destination`); a dependency points back at the prerequisite.
 *
 * In sequential mode every fan-out (an origin with more than one outgoing path) becomes ONE
 * exclusive group keyed by the origin. `sequence` is assigned in the walker's own tiebreak order —
 * `Priority` descending, then path ID ascending — because compiled edges get fresh identity and a
 * `Priority` tie (the column defaults to 0, so ties are the common case) would otherwise pick a
 * different winner than the engine being replaced.
 */
function buildDependencies(
    paths: readonly FlowCompilerPath[],
    options: FlowCompilerOptions,
): Map<string, TaskGraphDependency[]> {
    const sequential = (options.TypeConfiguration?.traversalMode ?? options.TraversalMode ?? 'sequential') === 'sequential';

    const byOrigin = new Map<string, FlowCompilerPath[]>();
    for (const p of paths) {
        const list = byOrigin.get(p.OriginStepID);
        if (list) list.push(p); else byOrigin.set(p.OriginStepID, [p]);
    }

    const sequenceByPathID = new Map<string, number>();
    const exclusiveOrigins = new Set<string>();
    for (const [originID, group] of byOrigin) {
        if (!sequential || group.length < 2) continue;
        exclusiveOrigins.add(originID);
        [...group]
            .sort((a, b) => (b.Priority - a.Priority) || a.ID.localeCompare(b.ID))
            .forEach((p, index) => sequenceByPathID.set(p.ID, index));
    }

    const byDestination = new Map<string, TaskGraphDependency[]>();
    for (const p of paths) {
        const dep: TaskGraphDependency = {
            tempId: p.OriginStepID,
            condition: p.Condition?.trim() ? p.Condition : undefined,
            priority: p.Priority,
            pathPoints: p.PathPoints ?? undefined,
            // Joins stay Prerequisite even on the sequential path: it is the Skipped-satisfies rule
            // that makes them safe. Rewriting them to Optional would be wrong — an Optional edge
            // does not gate at all today.

        };
        const authored = options.TypeConfiguration?.paths?.[p.ID.toLowerCase()];
        if (authored) {
            dep.exclusiveGroup = authored.exclusiveGroup;
            dep.sequence = authored.sequence;
            dep.dependencyType = authored.dependencyType;
        } else if (exclusiveOrigins.has(p.OriginStepID)) {
            dep.exclusiveGroup = p.OriginStepID;
            dep.sequence = sequenceByPathID.get(p.ID) ?? 0;
        }
        const list = byDestination.get(p.DestinationStepID);
        if (list) list.push(dep); else byDestination.set(p.DestinationStepID, [dep]);
    }
    return byDestination;
}

/** Projects one step onto a spec node, or records why it cannot be. */
function emitNode(
    step: FlowCompilerStep,
    dependsOn: TaskGraphDependency[],
    options: FlowCompilerOptions,
    errors: FlowCompileError[],
): TaskGraphSpecNode | null {
    const settings: FlowStepSettings = parseJSONObject(step.Configuration);
    const base: TaskNodeBase = {
        joinMode: settings.joinMode ?? (options.JoinMode === 'any' ? 'Any' : undefined),
        tempId: step.ID,
        name: step.Name,
        description: step.Description ?? '',
        dependsOn,
        policy: emitPolicy(step),
        layout: emitLayout(step),
    };

    const unresolved = (what: string, id: string): null => {
        errors.push({
            Code: 'UnresolvedReference',
            Message: `Step "${step.Name}" refers to ${what} that no longer exists (${id}). Point it at an existing one, or remove the step.`,
            StepID: step.ID,
        });
        return null;
    };

    switch (step.StepType) {
        case 'Sub-Agent': {
            if (!step.SubAgentID) return unresolved('a sub-agent', '(none set)');
            const agentName = options.ResolveAgentName(step.SubAgentID);
            if (!agentName) return unresolved('an agent', step.SubAgentID);
            // The step's description IS the sub-agent's task, matching the runtime.
            return TaskNode.Agent(base, {
                agentName, ...agentSettings(step), message: settings.message ?? step.Description ?? '',
                ...(settings.presetName !== undefined ? { presetName: settings.presetName } : {}),
                ...(settings.templateParameters ? { templateParameters: settings.templateParameters } : {}),
            });
        }
        case 'Action': {
            if (!step.ActionID) return unresolved('an action', '(none set)');
            const actionName = options.ResolveActionName(step.ActionID);
            if (!actionName) return unresolved('an action', step.ActionID);
            return TaskNode.Action(base, {
                actionName,
                ...(settings.compensation ? { compensation: settings.compensation } : {}),
                inputMapping: step.ActionInputMapping ?? undefined,
                outputMapping: step.ActionOutputMapping ?? undefined,
            });
        }
        case 'Prompt': {
            if (!step.PromptID) return unresolved('a prompt', '(none set)');
            const promptName = options.ResolvePromptName(step.PromptID);
            if (!promptName) return unresolved('a prompt', step.PromptID);
            return TaskNode.Prompt(base, { promptName, ...(settings.templateParameters ? { templateParameters: settings.templateParameters } : {}) });
        }
        case 'Human': {
            // A person's step. It compiles with no assignee resolved here on purpose: who should be
            // asked can be a fixed user OR left open, and an unassigned human step is a legitimate
            // "somebody needs to look at this" rather than a configuration error. The dispatcher
            // raises the request when the step becomes eligible, which is the only moment anyone
            // can act on it.
            const config = parseJSONObject(step.Configuration);
            return TaskNode.Human(base, {
                assignToUserID: typeof config['assignToUserID'] === 'string' ? config['assignToUserID'] : undefined,
                // The step's description IS what the person is being asked to do — the same
                // convention a sub-agent step uses for its message.
                instructions: step.Description ?? undefined,
                // Carried so the dispatcher can put a real deadline on the request it raises. A
                // positive number only: zero or a negative would mean "already overdue", which would
                // expire the step before anyone could see it.
                expiresInHours:
                    typeof config['expiresInHours'] === 'number' && config['expiresInHours'] > 0
                        ? config['expiresInHours']
                        : undefined,
                // Which human-task provider raises the step. Absent = the built-in inbox.
                ...(typeof config['provider'] === 'string' && config['provider'].trim()
                    ? { provider: config['provider'].trim() }
                    : {}),
                ...(isPlainObject(config['providerConfiguration'])
                    ? { providerConfiguration: config['providerConfiguration'] }
                    : {}),
            });
        }
        case 'External': {
            // Completed by a signal from outside the graph (or via an Enqueue WorkQueue round-trip).
            const config = parseJSONObject(step.Configuration);
            if (config['stepKind'] === 'Enqueue' || isPlainObject(config['enqueue'])) {
                const rawEnqueue = isPlainObject(config['enqueue']) ? config['enqueue'] : config;
                return TaskNode.Enqueue(base, parseEnqueueConfig(rawEnqueue));
            }
            return TaskNode.External(base, {
                domain: typeof config['domain'] === 'string' && config['domain'].trim() ? config['domain'].trim() : 'external',
                ...(typeof config['ref'] === 'string' ? { ref: config['ref'] } : {}),
                ...(typeof config['correlationKey'] === 'string' && config['correlationKey'].trim()
                    ? { correlationKey: config['correlationKey'].trim() }
                    : {}),
                ...(typeof config['expiresInHours'] === 'number' && config['expiresInHours'] > 0
                    ? { expiresInHours: config['expiresInHours'] }
                    : {}),
            });
        }
        case 'Wait': {
            // Waits for a moment in time. Whatever the configuration holds is passed through, and the
            // validator refuses it at submit — with the step's name — when it is not exactly one of
            // `until` / `durationSeconds`, rather than this compiler guessing.
            const config = parseJSONObject(step.Configuration);
            return TaskNode.Wait(base, {
                ...(typeof config['until'] === 'string' ? { until: config['until'] } : {}),
                ...(typeof config['durationSeconds'] === 'number' ? { durationSeconds: config['durationSeconds'] } : {}),
            });
        }
        case 'ForEach':
            return TaskNode.ForEach(base, buildForEach(step, options, errors));
        case 'While':
            return TaskNode.While(base, buildWhile(step, options, errors));
        case 'Decision': {
            // NULL means the node's own default, `Default Decision`; a set one must still resolve.
            const promptName = step.PromptID ? options.ResolvePromptName(step.PromptID) : undefined;
            if (step.PromptID && !promptName) return unresolved('a prompt', step.PromptID);
            return emitDecisionNode(step, base, promptName ?? undefined, errors);
        }
        default:
            errors.push({
                Code: 'UnsupportedStepType',
                Message: `Step "${step.Name}" is a ${String(step.StepType)} step, which cannot run in a workflow yet.`,
                StepID: step.ID,
            });
            return null;
    }
}

/**
 * A Decision step → a Decision node, or the reason it cannot be one.
 *
 * `promptName` is the step's `PromptID` resolved by name, like every other reference. Absent means
 * the node's own default, `Default Decision`, so none is emitted rather than a guess at it.
 */
function emitDecisionNode(
    step: FlowCompilerStep,
    base: TaskNodeBase,
    promptName: string | undefined,
    errors: FlowCompileError[],
): TaskGraphSpecNode | null {
    const read = ReadFlowDecisionStepConfiguration(step.Configuration);
    if ('Error' in read) {
        errors.push({ Code: 'InvalidDecisionStep', Message: `Decision step "${step.Name}" cannot run: ${read.Error}.`, StepID: step.ID });
        return null;
    }

    const { state, questions } = read.Config;
    return TaskNode.Decision(base, {
        ...(promptName ? { promptName } : {}),
        ...(state !== undefined ? { state } : {}),
        questions,
    });
}

/**
 * Policy columns → `policy`.
 *
 * Carried for round-trip fidelity. Behaviour comes from the spec's `failureSemantics`, not from
 * `OnErrorBehavior` — a flow's real error handling is its recovery-path edges.
 */
function agentSettings(step: FlowCompilerStep): Pick<TaskGraphNodeConfigMap['Agent'], 'subGraph'> {
    const settings: FlowStepSettings = parseJSONObject(step.Configuration);
    if (!settings.subGraph || !step.SubAgentID) return {};
    const pin = settings.subGraph === true ? undefined : settings.subGraph.definitionSha256;
    return { subGraph: { flowAgentId: step.SubAgentID, ...(pin ? { definitionSha256: pin } : {}) } };
}

function emitPolicy(step: FlowCompilerStep): NodeExecutionPolicy | undefined {
    const settings: FlowStepSettings = parseJSONObject(step.Configuration);
    const policy: NodeExecutionPolicy = { ...settings.policy };
    if (step.TimeoutSeconds != null) policy.timeoutSeconds = step.TimeoutSeconds;
    if (step.RetryCount != null) policy.retryCount = step.RetryCount;
    if (step.OnErrorBehavior === 'continue' || step.OnErrorBehavior === 'fail') policy.onError = step.OnErrorBehavior;
    return Object.keys(policy).length > 0 ? policy : undefined;
}

/** Geometry → `layout`, so a compiled graph reopens on the canvas where its author left it. */
function emitLayout(step: FlowCompilerStep): NodeLayout | undefined {
    const layout: NodeLayout = {};
    if (step.PositionX != null) layout.x = step.PositionX;
    if (step.PositionY != null) layout.y = step.PositionY;
    if (step.Width != null) layout.width = step.Width;
    if (step.Height != null) layout.height = step.Height;
    return Object.keys(layout).length > 0 ? layout : undefined;
}

/** The `Configuration` JSON a loop step stores, parsed defensively. */
type LoopConfigJSON = {
    onExhausted?: WhileOperation['onExhausted'];
    collectionPath?: string;
    items?: ForEachOperation['items'];
    itemVariable?: string;
    indexVariable?: string;
    maxIterations?: number;
    continueOnError?: boolean;
    delayBetweenIterationsMs?: number;
    executionMode?: 'sequential' | 'parallel';
    maxConcurrency?: number;
    condition?: string;
};

/**
 * Parses a stored JSON object, yielding `{}` for anything unusable.
 *
 * Silent by design, unlike {@link parseLoopConfig}: this reads an input mapping, whose absence is
 * the normal case for a step that takes no parameters. Reporting that as a workflow problem would
 * bury the real ones.
 */
function parseJSONObject(raw: string | null | undefined): Record<string, unknown> {
    if (!raw?.trim()) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

function parseLoopConfig(step: FlowCompilerStep, errors: FlowCompileError[]): LoopConfigJSON {
    if (!step.Configuration?.trim()) return {};
    try {
        return JSON.parse(step.Configuration) as LoopConfigJSON;
    } catch {
        // Reported, not thrown: the author gets every problem with their workflow at once, and a
        // malformed setting on one step should not hide a different problem on another.
        errors.push({
            Code: 'UnsupportedStepType',
            Message: `Step "${step.Name}" has settings that could not be read. Re-save the step to repair them.`,
            StepID: step.ID,
        });
        return {};
    }
}

/** Loop body -> the operation's `action` / `steps` / `subAgent` / `prompt` / `enqueue` arm, shared by ForEach and While. */
function buildLoopBody(
    step: FlowCompilerStep,
    options: FlowCompilerOptions,
    errors: FlowCompileError[],
): Pick<ForEachOperation, 'action' | 'steps' | 'subAgent' | 'prompt' | 'enqueue'> {
    const stepConfig = parseJSONObject(step.Configuration);
    if (step.StepType === 'ForEach' && isPlainObject(stepConfig['enqueue'])) {
        return { enqueue: parseEnqueueLoopBody(stepConfig['enqueue']) };
    }
    switch (step.LoopBodyType) {
        case 'Action': {
            const rawConfig = parseJSONObject(step.Configuration);
            if (Array.isArray(rawConfig['steps']) && rawConfig['steps'].length > 0) {
                const parsedSteps = rawConfig['steps'].filter(
                    (entry): entry is LoopBodyActionStep =>
                        Boolean(
                            entry &&
                            typeof entry === 'object' &&
                            !Array.isArray(entry) &&
                            typeof (entry as Record<string, unknown>)['name'] === 'string' &&
                            ((entry as Record<string, unknown>)['name'] as string).trim().length > 0,
                        ),
                );
                if (parsedSteps.length > 0) {
                    return { steps: parsedSteps };
                }
            }
            const actionName = step.ActionID ? options.ResolveActionName(step.ActionID) : null;
            if (!actionName) break;
            return {
                action: {
                    name: actionName,
                    // The step's authored input mapping, carried UNRESOLVED on purpose. Its values
                    // may reference the payload — including the item and index this loop binds on
                    // each pass — so resolving it here would freeze every iteration to the same
                    // inputs. The dispatcher resolves it per iteration, with the bindings in scope.
                    // Emitting `{}` (as this did) dropped the step's inputs entirely: the repeated
                    // action ran N times with no parameters.
                    params: parseJSONObject(step.ActionInputMapping),
                    outputMapping: step.ActionOutputMapping ?? undefined,
                },
            };
        }
        case 'Sub-Agent': {
            const agentName = step.SubAgentID ? options.ResolveAgentName(step.SubAgentID) : null;
            if (!agentName) break;
            const { subAgent }: FlowStepSettings = stepConfig;
            return { subAgent: {
                ...subAgent, name: agentName, ...agentSettings(step),
                message: subAgent?.message ?? step.Description ?? '',
            } };
        }
        case 'Prompt': {
            // Supported since the Prompt runner landed. Previously refused outright, on the grounds
            // that the in-run engine could not execute one either — true at the time, and the
            // refusal outlived the reason for it.
            const promptName = step.PromptID ? options.ResolvePromptName?.(step.PromptID) ?? null : null;
            if (!promptName) break;
            const config: FlowStepSettings = stepConfig;
            return {
                prompt: {
                    name: promptName,
                    templateParameters: config.prompt?.templateParameters ?? config.templateParameters,
                    // Carried UNRESOLVED, for the same reason an action body's params are: the
                    // mapping references the item and index this loop binds on each pass, so
                    // resolving it here would freeze every iteration to the first one's values.
                    outputMapping: step.ActionOutputMapping ?? undefined,
                },
            };
        }
    }
    errors.push({
        Code: 'UnresolvedReference',
        Message: `Step "${step.Name}" repeats something that no longer exists. Choose what it should repeat.`,
        StepID: step.ID,
    });
    return {};
}

function buildForEach(step: FlowCompilerStep, options: FlowCompilerOptions, errors: FlowCompileError[]): ForEachOperation {
    const config = parseLoopConfig(step, errors);
    return {
        // collectionPath resolves against the live payload, so a loop can NEVER be unrolled at
        // compile time — the dispatcher expands it, honouring executionMode and maxConcurrency.
        collectionPath: config.collectionPath ?? '',
        ...(config.items ? { items: config.items } : {}),
        itemVariable: config.itemVariable,
        indexVariable: config.indexVariable,
        maxIterations: config.maxIterations,
        continueOnError: config.continueOnError,
        delayBetweenIterationsMs: config.delayBetweenIterationsMs,
        executionMode: config.executionMode,
        maxConcurrency: config.maxConcurrency,
        ...buildLoopBody(step, options, errors),
    };
}

function buildWhile(step: FlowCompilerStep, options: FlowCompilerOptions, errors: FlowCompileError[]): WhileOperation {
    const config = parseLoopConfig(step, errors);
    return {
        condition: config.condition ?? '',
        ...(config.onExhausted ? { onExhausted: config.onExhausted } : {}),
        itemVariable: config.itemVariable,
        maxIterations: config.maxIterations,
        continueOnError: config.continueOnError,
        delayBetweenIterationsMs: config.delayBetweenIterationsMs,
        ...buildLoopBody(step, options, errors),
    };
}

function parseEnqueueConfig(raw: Record<string, unknown>): TaskGraphNodeConfigMap['Enqueue'] {
    return {
        ...(typeof raw['topic'] === 'string' && raw['topic'].trim() ? { topic: raw['topic'].trim() } : {}),
        ...(typeof raw['domain'] === 'string' && raw['domain'].trim() ? { domain: raw['domain'].trim() } : {}),
        ...(typeof raw['handlerKey'] === 'string' && raw['handlerKey'].trim() ? { handlerKey: raw['handlerKey'].trim() } : {}),
        ...(typeof raw['actionName'] === 'string' && raw['actionName'].trim() ? { actionName: raw['actionName'].trim() } : {}),
        ...(isPlainObject(raw['payload']) ? { payload: raw['payload'] } : {}),
        ...(typeof raw['correlationKey'] === 'string' && raw['correlationKey'].trim() ? { correlationKey: raw['correlationKey'].trim() } : {}),
        ...(typeof raw['expiresInHours'] === 'number' && raw['expiresInHours'] > 0 ? { expiresInHours: raw['expiresInHours'] } : {}),
        ...(typeof raw['maxRetries'] === 'number' && Number.isInteger(raw['maxRetries']) && raw['maxRetries'] >= 0 ? { maxRetries: raw['maxRetries'] } : {}),
    };
}

function parseEnqueueLoopBody(raw: Record<string, unknown>): ForEachEnqueueOperation {
    return {
        ...(typeof raw['topic'] === 'string' && raw['topic'].trim() ? { topic: raw['topic'].trim() } : {}),
        ...(typeof raw['handlerKey'] === 'string' && raw['handlerKey'].trim() ? { handlerKey: raw['handlerKey'].trim() } : {}),
        ...(typeof raw['actionName'] === 'string' && raw['actionName'].trim() ? { actionName: raw['actionName'].trim() } : {}),
        ...(typeof raw['subAgentName'] === 'string' && raw['subAgentName'].trim() ? { subAgentName: raw['subAgentName'].trim() } : {}),
        ...(isPlainObject(raw['payloadTemplate']) ? { payloadTemplate: raw['payloadTemplate'] } : {}),
        ...(typeof raw['correlationKey'] === 'string' && raw['correlationKey'].trim() ? { correlationKey: raw['correlationKey'].trim() } : {}),
        ...(typeof raw['publishConcurrency'] === 'number' && Number.isInteger(raw['publishConcurrency']) && raw['publishConcurrency'] >= 1
            ? { publishConcurrency: raw['publishConcurrency'] }
            : {}),
        ...(typeof raw['maxActiveRunners'] === 'number' && Number.isInteger(raw['maxActiveRunners']) && raw['maxActiveRunners'] >= 1
            ? { maxActiveRunners: raw['maxActiveRunners'] }
            : {}),
        ...(typeof raw['maxRetries'] === 'number' && Number.isInteger(raw['maxRetries']) && raw['maxRetries'] >= 0
            ? { maxRetries: raw['maxRetries'] }
            : {}),
        ...(typeof raw['expiresInHours'] === 'number' && raw['expiresInHours'] > 0 ? { expiresInHours: raw['expiresInHours'] } : {}),
    };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
