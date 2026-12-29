/**
 * @fileoverview Save as Workflow — promoting a runtime task graph into a design-time Flow (D17).
 *
 * **Why this is nearly free.** Phase 4's convergence made both graph models the same model: nodes
 * with conditional, prioritized edges and AND/OR joins, traversed by one engine. Once that is true,
 * turning a graph an agent produced at runtime into a Flow a human can rerun, schedule, or hand to
 * the Agent Manager is a *projection*, not a translation — which is exactly the test of whether the
 * convergence was real. If this needed a semantic mapping layer, the two models had not actually
 * converged.
 *
 * **The moment this serves.** An agent decomposes a request, the work runs, and it was good. Today
 * that is where it ends: the decomposition was ephemeral, so the next person to want the same thing
 * asks an agent to invent it again. This is the seam where a one-off agent plan becomes reusable
 * organizational automation.
 *
 * Pure and dependency-free, like everything else in this folder. Persistence is the caller's job —
 * `AgentSpecSync` already owns atomic multi-entity agent writes and the mutation audit, and
 * duplicating any of that here would be a second way to write an agent.
 *
 * @module @memberjunction/ai-core-plus
 */
import type { FlowStepSettings, IFlowAgentTypeConfiguration } from './flow-graph-compiler';
import type { AgentSpec, AgentStep, AgentStepPath } from '../agent-spec';
import { RewriteDecisionReferences } from './decision-conditions';
import { FLOW_DECISION_KEY_PATTERN, type FlowDecisionStepConfiguration } from './flow-decision-step';
import { ConfigOf, NormalizeDependency, type TaskGraphSpec, type TaskGraphSpecNode } from './task-graph-spec';

/** What the caller must supply that a runtime graph does not carry. */
export type SaveAsWorkflowOptions = {
    /** Deterministic id for the agent. Callers pass a fresh uuid. */
    AgentID: string;
    /** Only the authoring path may create a disabled Flow with no steps. */
    AllowEmptyDraft?: boolean;
    /** Resolves an agent name to its ID; a node naming an unknown agent is reported, not dropped. */
    ResolveAgentID: (agentName: string) => string | null;
    /**
     * Resolves an action name to its ID.
     *
     * Required for a graph containing Action steps: the spec addresses actions by NAME, but a step
     * stores an `ActionID`. Without it the saved step would carry no action at all — it would
     * reopen as a step that resolves to nothing.
     */
    ResolveActionID?: (actionName: string) => string | null;
    /** Resolves a prompt name to its ID. Same reasoning as {@link ResolveActionID}. */
    ResolvePromptID?: (promptName: string) => string | null;
    /** Deterministic ids for the generated steps and paths, in creation order. */
    NextID: () => string;
    /** Flow agent-type id, so the persisted agent is a Flow rather than a Loop. */
    FlowAgentTypeID?: string;
    /** Overrides the workflow's name. Defaults to the graph's own. */
    Name?: string;
};

/** What the conversion could not carry over, stated rather than silently dropped. */
export type SaveAsWorkflowLoss =
    | { Kind: 'HumanTask'; TempId: string; Detail: string }
    | { Kind: 'UnknownAgent'; TempId: string; Detail: string }
    | { Kind: 'Continuation'; Detail: string }
    | { Kind: 'InputPayload'; TempId: string; Detail: string }
    /**
     * A Decision node names a prompt that could not be resolved to an ID, so the saved step runs on
     * `Default Decision` instead of the prompt the graph chose.
     */
    | { Kind: 'UnknownPrompt'; TempId: string; Detail: string }
    /**
     * An Action node names an action that could not be resolved to an ID, so the saved step has no
     * action to run until one is chosen in the editor.
     */
    | { Kind: 'UnknownAction'; TempId: string; Detail: string };

export type SaveAsWorkflowResult = {
    Success: boolean;
    Spec?: AgentSpec;
    /** Everything the projection could not represent. Empty means a lossless conversion. */
    Losses: SaveAsWorkflowLoss[];
    ErrorMessage?: string;
};

/**
 * Projects a `TaskGraphSpec` onto an `AgentSpec` of type Flow.
 *
 * Node → Step, dependency → Step Path, edge condition → path condition. The one inversion worth
 * noting: a task graph's edges point *backwards* (`dependsOn`: "I wait for X"), while a flow's paths
 * point *forwards* (`OriginStepID → DestinationStepID`: "after X, do me"). Same edge, opposite
 * authoring convention — the graph is written by whoever knows the prerequisites, the flow by
 * whoever is drawing arrows. This reverses them.
 *
 * **Losses are returned, never swallowed.** A conversion that quietly dropped a human step would
 * hand the user a workflow that skips an approval they thought they had saved — which is worse than
 * refusing to convert. Every unrepresentable element is reported so the caller can show it before
 * the user commits.
 */
export function ConvertTaskGraphToAgentSpec(
    graph: TaskGraphSpec,
    options: SaveAsWorkflowOptions,
): SaveAsWorkflowResult {
    const losses: SaveAsWorkflowLoss[] = [];

    const blankDraft = options.AllowEmptyDraft && Array.isArray(graph?.tasks) &&
        graph.tasks.length === 0 && !graph.finallyTasks?.length;
    if (!graph?.tasks?.length && !blankDraft) {
        return { Success: false, Losses: losses, ErrorMessage: 'Cannot save an empty graph as a workflow.' };
    }

    const nodes = [...graph.tasks, ...(graph.finallyTasks ?? [])];
    const pathSettings: NonNullable<IFlowAgentTypeConfiguration['paths']> = {};
    const stepIdByTempId = new Map<string, string>();
    const steps: AgentStep[] = [];

    // Nodes with no dependencies are the flow's entry points — the same rule the traversal engine
    // uses, so a saved workflow starts where the graph started.
    const hasDependency = new Set(
        graph.tasks.filter((t) => (t.dependsOn ?? []).length > 0).map((t) => t.tempId),
    );

    // A graph's conditions name a Decision node by tempId; a flow's name a Decision step by key.
    const decisionKeys = assignDecisionKeys(graph.tasks);

    for (const node of nodes) {
        // A kind with no design-time step type is reported, never emitted as an empty step, which
        // would look like a workflow that runs unattended. Today every kind maps to a step type;
        // Human, External and Wait included.
        const omitted = noDesignTimeEquivalent(node);
        if (omitted) {
            losses.push({ Kind: 'HumanTask', TempId: node.tempId, Detail: omitted });
            continue;
        }

        const agentName = ConfigOf(node, 'Agent')?.agentName;
        const subAgentID = agentName ? options.ResolveAgentID(agentName) : null;
        // An Agent node that names nothing, or names something unresolvable, cannot become a step:
        // emitting one with an empty SubAgentID would produce a workflow with a step that does
        // nothing, which is worse than declining to convert it.
        if (node.kind === 'Agent' && !subAgentID) {
            losses.push({
                Kind: 'UnknownAgent',
                TempId: node.tempId,
                Detail: `Agent "${agentName ?? "(none chosen)"}" could not be resolved; "${node.name}" is omitted.`,
            });
            continue;
        }

        if (node.inputPayload && Object.keys(node.inputPayload).length > 0) {
            // A runtime input payload is a literal captured from one execution. Replaying it verbatim
            // would bake that run's specifics into a reusable workflow — the saved artifact would
            // answer last week's question forever. Flagged so the user can parameterize it.
            losses.push({
                Kind: 'InputPayload',
                TempId: node.tempId,
                Detail: `"${node.name}" carried run-specific input that is not replayed; parameterize it in the workflow editor.`,
            });
        }

        const unresolvedPrompt = unresolvedDecisionPrompt(node, options);
        if (unresolvedPrompt) losses.push(unresolvedPrompt);
        losses.push(...unresolvedActions(node, options));

        const stepID = options.NextID();
        stepIdByTempId.set(node.tempId, stepID);
        const shape = stepShapeFor(node, subAgentID, options, decisionKeys.get(node.tempId) ?? node.tempId);
        const cleanup = node.isFinallyStep || graph.finallyTasks?.includes(node as TaskGraphSpecNode<'Action'>);
        const agent = ConfigOf(node, 'Agent');
        const prompt = ConfigOf(node, 'Prompt');
        const loop = ConfigOf(node, 'ForEach') ?? ConfigOf(node, 'While');
        if (loop?.subAgent && !shape.SubAgentID) {
            losses.push({ Kind: 'UnknownAgent', TempId: node.tempId, Detail: `Unresolved loop agent "${loop.subAgent.name}".` });
        }
        if ((prompt || loop?.prompt) && !shape.PromptID) {
            losses.push({ Kind: 'UnknownPrompt', TempId: node.tempId, Detail: `Unresolved prompt "${prompt?.promptName ?? loop?.prompt?.name}".` });
        }
        const settings: FlowStepSettings = {
            message: agent?.message,
            presetName: agent?.presetName,
            templateParameters: agent?.templateParameters ?? prompt?.templateParameters,
            isFinallyStep: cleanup || undefined,
            joinMode: node.joinMode,
            compensation: ConfigOf(node, 'Action')?.compensation,
            policy: node.policy,
            subGraph: ConfigOf(node, 'Agent')?.subGraph ?? ConfigOf(node, 'While')?.subAgent?.subGraph ??
                ConfigOf(node, 'ForEach')?.subAgent?.subGraph,
        };
        if (Object.values(settings).some((v) => v !== undefined)) {
            const raw = typeof shape.Configuration === 'string' ? JSON.parse(shape.Configuration) : shape.Configuration;
            shape.Configuration = JSON.stringify({ ...raw, ...settings });
        }
        steps.push({
            ID: stepID,
            Name: node.name,
            Description: node.description,
            StartingStep: !cleanup && !hasDependency.has(node.tempId),
            ...shape,
            // Policy and geometry are presentation/execution settings the graph carries; dropping
            // them here would make Save-as-Workflow quietly lossy.
            TimeoutSeconds: node.policy?.timeoutSeconds,
            RetryCount: node.policy?.retryCount,
            OnErrorBehavior: node.policy?.onError,
            PositionX: node.layout?.x,
            PositionY: node.layout?.y,
            Width: node.layout?.width,
            Height: node.layout?.height,
        });
    }

    if (steps.length === 0 && !blankDraft) {
        return {
            Success: false,
            Losses: losses,
            ErrorMessage: 'No task in this graph can be represented as a workflow step.',
        };
    }

    const paths: AgentStepPath[] = [];
    for (const node of nodes) {
        const destinationStepID = stepIdByTempId.get(node.tempId);
        if (!destinationStepID) continue; // node was dropped above; its edges go with it

        for (const raw of node.dependsOn ?? []) {
            const dep = NormalizeDependency(raw);
            const originStepID = stepIdByTempId.get(dep.tempId);
            if (!originStepID) continue; // predecessor was dropped; the edge cannot be drawn

            const pathID = options.NextID();
            pathSettings[pathID.toLowerCase()] = {
                dependencyType: dep.dependencyType,
                exclusiveGroup: dep.exclusiveGroup,
                // Preserve author order on priority ties, independent of UUIDs assigned during save.
                sequence: dep.sequence ?? paths.length,
            };
            paths.push({
                ID: pathID,
                // The direction flip: dependsOn points backwards, a flow path points forwards.
                OriginStepID: originStepID,
                DestinationStepID: destinationStepID,
                Condition: withDecisionKeys(dep.condition, decisionKeys),
                // The graph's own ranking, carried through. Hardcoding 0 here used to flatten every
                // branch to equal priority. Explicit group and sequence travel in TypeConfiguration.
                Priority: dep.priority ?? 0,
                PathPoints: dep.pathPoints,
            });
        }
    }

    if (graph.continuation && graph.continuation !== 'message') {
        // Continuation describes what happens when a *submitted* graph finishes. A saved workflow is
        // invoked, not continued, so the concept has no counterpart.
        losses.push({
            Kind: 'Continuation',
            Detail: `The graph's '${graph.continuation}' continuation does not apply to a saved workflow, which is invoked rather than continued.`,
        });
    }

    const configuration: IFlowAgentTypeConfiguration = {
        paths: pathSettings,
        traversalMode: graph.traversalMode ?? 'parallel',
        failureSemantics: graph.failureSemantics ?? 'block',
        failurePolicy: graph.failurePolicy,
        limitsOverride: graph.limitsOverride,
        workflowBudget: graph.workflowBudget,
        dispatch: graph.dispatch,
        queueTopic: graph.queueTopic,
    };
    const spec: AgentSpec = {
        TypeConfiguration: JSON.stringify(configuration),
        ID: options.AgentID,
        Name: options.Name?.trim() || graph.workflowName,
        Description: graph.reasoning || `Saved from a task graph: ${graph.workflowName}`,
        TypeID: options.FlowAgentTypeID,
        Status: blankDraft ? 'Disabled' : 'Active',
        ...(graph.isolation ? { Isolation: graph.isolation } : {}),
        // A saved workflow inherits no payload contract from the graph it came from — a runtime
        // graph never had one. 'Warn' rather than 'Fail' so a first invocation surfaces a mismatch
        // instead of refusing to run something the user just watched succeed.
        StartingPayloadValidationMode: 'Warn',
        Steps: steps,
        Paths: paths,
    };

    return { Success: true, Spec: spec, Losses: losses };
}

/** Renders the losses for a confirmation dialog. Empty string when nothing was lost. */
export function FormatSaveAsWorkflowLosses(losses: SaveAsWorkflowLoss[]): string {
    return losses.map((l) => `[${l.Kind}] ${l.Detail}`).join('\n');
}

/**
 * Why a node cannot become a Flow step, or `null` when it can.
 *
 * Every kind has a design-time equivalent now: Human steps since flows gained them, and External and
 * Wait since `AIAgentStep.StepType` accepted both. Kept as the one place to say so if a future kind
 * arrives before its step type does.
 */
function noDesignTimeEquivalent(_node: TaskGraphSpecNode): string | null {
    return null;
}

/**
 * The key each Decision node's step is saved under, by tempId.
 *
 * A flow's path conditions name a Decision step by key (`decisions.<key>.<question>`), and a key has
 * to be an identifier. A tempId that already is one is kept, so the graph's conditions read the same
 * in the workflow. Any other is replaced by one derived from it, unique among the graph's Decision
 * steps, and {@link withDecisionKeys} rewrites every condition that names it.
 */
function assignDecisionKeys(tasks: readonly TaskGraphSpecNode[]): Map<string, string> {
    const tempIds = tasks.filter((t) => t.kind === 'Decision').map((t) => t.tempId);
    const taken = new Set(tempIds.filter((id) => FLOW_DECISION_KEY_PATTERN.test(id)));
    const keys = new Map<string, string>();
    for (const tempId of tempIds) {
        if (FLOW_DECISION_KEY_PATTERN.test(tempId)) {
            keys.set(tempId, tempId);
            continue;
        }
        const key = unusedKey(keyFrom(tempId), taken);
        taken.add(key);
        keys.set(tempId, key);
    }
    return keys;
}

/** A valid key built from a tempId that is not one: every other character becomes `_`. */
function keyFrom(tempId: string): string {
    const cleaned = tempId.replace(/[^A-Za-z0-9_]/g, '_');
    return /^[A-Za-z_]/.test(cleaned) ? cleaned : `step_${cleaned}`;
}

/** `base`, or `base_2`, `base_3`… — the first one no other Decision step has. */
function unusedKey(base: string, taken: ReadonlySet<string>): string {
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
    return key;
}

/** A condition with each Decision node's tempId replaced by its step's key. */
function withDecisionKeys(condition: string | undefined, keyByTempId: ReadonlyMap<string, string>): string | undefined {
    if (!condition) return condition;
    return RewriteDecisionReferences(condition, (tempId) => keyByTempId.get(tempId)).Expression;
}

/**
 * A loss when a Decision node names a prompt that cannot be resolved, or `null`.
 *
 * Saving it with no `PromptID` would run the step on `Default Decision`, which is a different model
 * binding from the one the graph chose, so it is said rather than done quietly.
 */
function unresolvedDecisionPrompt(node: TaskGraphSpecNode, options: SaveAsWorkflowOptions): SaveAsWorkflowLoss | null {
    const promptName = ConfigOf(node, 'Decision')?.promptName;
    if (!promptName || options.ResolvePromptID?.(promptName)) return null;
    return {
        Kind: 'UnknownPrompt',
        TempId: node.tempId,
        Detail: `Decision prompt "${promptName}" could not be resolved; "${node.name}" is saved to use the Default Decision prompt.`,
    };
}

/**
 * Losses when an Action node (or action-bodied ForEach/While node) names actions that cannot be
 * resolved to IDs.
 *
 * The step is still saved — its mappings and position are the author's work — but any unresolved
 * action is surfaced rather than dropped quietly.
 */
function unresolvedActions(node: TaskGraphSpecNode, options: SaveAsWorkflowOptions): SaveAsWorkflowLoss[] {
    const names: string[] = [];
    if (node.kind === 'Action') {
        const actionName = ConfigOf(node, 'Action')?.actionName;
        if (actionName) names.push(actionName);
    } else if (node.kind === 'ForEach' || node.kind === 'While') {
        const loopCfg = node.kind === 'ForEach' ? ConfigOf(node, 'ForEach') : ConfigOf(node, 'While');
        if (loopCfg?.action?.name) names.push(loopCfg.action.name);
        if (loopCfg?.steps?.length) {
            for (const s of loopCfg.steps) {
                if (s?.name) names.push(s.name);
            }
        }
    }

    const losses: SaveAsWorkflowLoss[] = [];
    for (const actionName of new Set(names)) {
        if (!options.ResolveActionID?.(actionName)) {
            losses.push({
                Kind: 'UnknownAction',
                TempId: node.tempId,
                Detail: `Action "${actionName}" could not be resolved; "${node.name}" is saved with no action, so choose one in the workflow editor.`,
            });
        }
    }
    return losses;
}

/**
 * The step fields that depend on a node's kind.
 *
 * One place where `kind` becomes `StepType`, so a new kind is a compile error here rather than a
 * step that silently converts to the wrong type.
 *
 * @param decisionKey the key a Decision node's step is saved under; unused for other kinds
 */
function stepShapeFor(
    node: TaskGraphSpecNode,
    subAgentID: string | null,
    options: SaveAsWorkflowOptions,
    decisionKey: string,
): Partial<AgentStep> & Pick<AgentStep, 'StepType'> {
    switch (node.kind) {
        case 'Agent':
            return { StepType: 'Sub-Agent', SubAgentID: subAgentID ?? undefined };
        case 'Action': {
            const cfg = ConfigOf(node, 'Action');
            return {
                StepType: 'Action',
                // Name → ID. A step stores the ID; leaving it unset produces a step that reopens
                // pointing at nothing.
                ActionID: cfg?.actionName ? options.ResolveActionID?.(cfg.actionName) ?? undefined : undefined,
                ActionInputMapping: cfg?.inputMapping,
                ActionOutputMapping: cfg?.outputMapping,
            };
        }
        case 'Prompt': {
            const promptName = ConfigOf(node, 'Prompt')?.promptName;
            return {
                StepType: 'Prompt',
                PromptID: promptName ? options.ResolvePromptID?.(promptName) ?? undefined : undefined,
                PromptName: promptName,
            };
        }
        case 'ForEach': {
            const cfg = ConfigOf(node, 'ForEach');
            const primaryActionName = cfg?.action?.name ?? cfg?.steps?.[0]?.name;
            return {
                StepType: 'ForEach',
                LoopBodyType: (cfg?.action || cfg?.steps?.length) ? 'Action' : cfg?.prompt ? 'Prompt' : 'Sub-Agent',
                ...(primaryActionName ? { ActionID: options.ResolveActionID?.(primaryActionName) ?? undefined } : {}),
                ...(cfg?.action ? {
                    ActionInputMapping: JSON.stringify(cfg.action.params ?? {}),
                    ActionOutputMapping: cfg.action.outputMapping,
                } : {}),
                ...(cfg?.prompt ? {
                    PromptID: options.ResolvePromptID?.(cfg.prompt.name) ?? undefined,
                    ActionOutputMapping: cfg.prompt.outputMapping,
                } : {}),
                ...(cfg?.subAgent ? {
                    SubAgentID: options.ResolveAgentID(cfg.subAgent.name) ?? undefined,
                } : {}),
                Configuration: JSON.stringify(cfg ?? {}),
            };
        }
        case 'While': {
            const cfg = ConfigOf(node, 'While');
            const primaryActionName = cfg?.action?.name ?? cfg?.steps?.[0]?.name;
            return {
                StepType: 'While',
                LoopBodyType: (cfg?.action || cfg?.steps?.length) ? 'Action' : cfg?.prompt ? 'Prompt' : 'Sub-Agent',
                ...(primaryActionName ? { ActionID: options.ResolveActionID?.(primaryActionName) ?? undefined } : {}),
                ...(cfg?.action ? {
                    ActionInputMapping: JSON.stringify(cfg.action.params ?? {}),
                    ActionOutputMapping: cfg.action.outputMapping,
                } : {}),
                ...(cfg?.prompt ? {
                    PromptID: options.ResolvePromptID?.(cfg.prompt.name) ?? undefined,
                    ActionOutputMapping: cfg.prompt.outputMapping,
                } : {}),
                ...(cfg?.subAgent ? {
                    SubAgentID: options.ResolveAgentID(cfg.subAgent.name) ?? undefined,
                } : {}),
                Configuration: JSON.stringify(cfg ?? {}),
            };
        }
        case 'Decision': {
            const cfg = ConfigOf(node, 'Decision');
            const configuration: FlowDecisionStepConfiguration = {
                key: decisionKey,
                ...(cfg?.state !== undefined ? { state: cfg.state } : {}),
                questions: cfg?.questions ?? {},
            };
            return {
                StepType: 'Decision',
                // No prompt means Default Decision, which is also what a NULL PromptID means.
                PromptID: cfg?.promptName ? options.ResolvePromptID?.(cfg.promptName) ?? undefined : undefined,
                Configuration: JSON.stringify(configuration),
            };
        }
        case 'Human': {
            const cfg = ConfigOf(node, 'Human');
            return {
                StepType: 'Human',
                // The step's description IS what the person is asked to do — the convention the flow
                // compiler reads it back with.
                Description: cfg?.instructions ?? node.description,
                Configuration: JSON.stringify(omitUndefined({
                    assignToUserID: cfg?.assignToUserID,
                    expiresInHours: cfg?.expiresInHours,
                    provider: cfg?.provider,
                    providerConfiguration: cfg?.providerConfiguration,
                })),
            };
        }
        case 'External':
            return { StepType: 'External', Configuration: JSON.stringify(ConfigOf(node, 'External') ?? { domain: 'external' }) };
        case 'Enqueue':
            return {
                StepType: 'External',
                Configuration: JSON.stringify({ stepKind: 'Enqueue', enqueue: ConfigOf(node, 'Enqueue') ?? {} }),
            };
        case 'Wait':
            return { StepType: 'Wait', Configuration: JSON.stringify(ConfigOf(node, 'Wait') ?? {}) };
        default:
            // Every kind is handled above; the fallback keeps the function total rather than letting
            // a future kind fall through as undefined.
            return { StepType: 'Sub-Agent', SubAgentID: subAgentID ?? undefined };
    }
}

/** Drops undefined members, so a saved step's configuration carries only what was set. */
function omitUndefined(value: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}
