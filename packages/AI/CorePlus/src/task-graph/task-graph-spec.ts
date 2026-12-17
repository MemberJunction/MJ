/**
 * @fileoverview The DAG contract every producer authors against.
 *
 * Per D16 there is exactly ONE fully-qualified TypeScript shape for a task graph, shared by the
 * Loop-agent primitive (Phase 3), deterministic code, a future manual workflow UI, and stored
 * workflow definitions. There is deliberately no looser "internal" shape: `TaskGraphService.Submit`
 * validates against this same contract server-side, so a graph that passes client-side validation
 * cannot fail a different check on submit.
 *
 * The `Spec` suffix follows `AgentSpec` — it memorializes a graph rather than merely requesting
 * execution, which is what makes Save as Workflow (D17) possible later.
 *
 * **Spec v2 (Track C1.0).** Assignment used to be three flat, mutually-exclusive optional fields
 * (`agentName` / `actionName` / `assignToUser`) plus a validator rule to police the exclusivity.
 * It is now a discriminated union — `kind` selects exactly one `configuration` shape — which makes a
 * conflicting assignment *unrepresentable* rather than merely *rejected*, gives the dispatcher
 * exhaustive `switch` checking (a new kind with no runner fails to compile, not at run time), and
 * lets `ForEach`/`While` reuse the operation contracts CorePlus already defines for all agent types.
 *
 * **There is no v1 compatibility shim, deliberately.** Nothing persists a `TaskGraphSpec` — Task rows
 * are *derived* from one at submit time, and no column stores the spec itself — so the only producers
 * are in-process code and LLM output regenerated on every run. With no stored payload to be
 * compatible with, a dual-accept normaliser would be ceremony that permanently doubled the shape
 * every reader has to reason about. Producers were converted to the union instead; one spec, one
 * shape, no legacy path.
 *
 * @module @memberjunction/ai-core-plus
 */
import {
    CODE_FALLBACK_LIMITS,
    IsTaskGraphIsolationLevel,
    LimitsConfigResolver,
    TASK_GRAPH_ISOLATION_LEVELS,
    type MJLimitsOverride,
    type TaskGraphIsolationLevel,
} from '@memberjunction/core';
import type { AgentDecisionAnswerSummary, AgentDecisionQuestion } from '../agent-decisions';
import type { ForEachOperation } from '../foreach-operation';
import type { WhileOperation } from '../while-operation';
import type { WorkflowBudgetCapsConfig } from '../workflow-budget';

/** A conditional dependency edge. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphDependency = {
    /** The `tempId` this node waits for. */
    tempId: string;
    /**
     * The persisted `MJ: Task Dependencies` row ID, when this edge was projected from a run.
     * Presentation and debug only — `Submit` ignores it and writes a new row.
     */
    id?: string;
    /**
     * Boolean expression gating the edge. Omitted means unconditional.
     *
     * A condition that fails to evaluate does NOT open the gate — a malformed expression must never
     * become an accidental `true` — but it is reported distinctly from one that evaluated false, so
     * a graph stalled by a typo cannot be mistaken for one that simply took another branch.
     */
    condition?: string;
    /*
     * WHICH ORIGIN STATUSES DECIDE A CONDITION (settled in Round 3, R3-2):
     *
     *   Complete   — always decides, under either `failureSemantics`.
     *   Failed     — decides ONLY under `failureSemantics: 'edges'`, where a flow's failure handling
     *                IS its outgoing edges. Under `'block'` (the default) the edge is neither
     *                evaluated nor dropped: it stays live so the block cascade traverses it and owns
     *                everything downstream, which is what `'block'` means.
     *   Cancelled  — NEVER decides, under either. A cancelled step did not run, so its guards have
     *                no outcome to describe.
     *   Skipped    — never evaluated; the edge drops. A branch that was not taken does not get a
     *                vote, and evaluating against an empty envelope would let a negated condition
     *                hand its target a satisfied prerequisite.
     *   Pending / In Progress / Deferred — undecided; the edge is kept and the prerequisite gate
     *                keeps the target waiting.
     *
     * `stepResult.step` carries a STATUS WORD (`'Success'` / `'Failed'`), not the step's name —
     * matching what the flow engine actually exposes, which is what the documented condition
     * `stepResult.step === 'Success'` tests against. The step's name is not a condition root on
     * either engine.
     */
    /**
     * How this edge participates in the target's join.
     *
     * `Prerequisite` (the default) is the only value that GATES: the target waits for it. Everything
     * the engine does with joins — eligibility, the skip cascade, the block walk, seed confirmation —
     * asks `isGatingEdge`, and that returns true for `Prerequisite` alone.
     *
     * **`Optional` therefore means "this edge does not make the target wait", not "any one satisfied
     * predecessor is enough".** The doc used to claim the second, which is an OR-join, and the
     * difference is not academic: a node whose incoming edges are ALL `Optional` has no gating edges
     * at all, so it is eligible in wave one — before any of its predecessors has run. It also cannot
     * be rescued by an `Optional` route when an exclusive loser seeds it for skipping, because seed
     * confirmation asks the same question.
     *
     * An OR-join is a coherent thing to want and is NOT implemented. Nothing in the compiler emits
     * `Optional` today, so the gap is latent; implementing it means teaching eligibility that a
     * target with only optional routes waits for the FIRST of them, which is a real semantic change
     * and not a doc fix. Recorded here so the next person reads the code's meaning rather than the
     * intention it was described with.
     *
     * `Corequisite` is likewise non-gating today and carries no scheduling behaviour of its own.
     */
    dependencyType?: 'Prerequisite' | 'Corequisite' | 'Optional';

    /**
     * Ordering within an exclusive group — higher wins. Default 0.
     *
     * Mirrors `AIAgentStepPath.Priority`, because a flow's sequential traversal picks the
     * highest-priority satisfied edge and that choice has to survive compilation.
     */
    priority?: number;

    /**
     * Deterministic tiebreak when two edges in a group share a `priority`. Default 0, ascending.
     *
     * Without it, equal priorities resolve in whatever order the array happens to be in, and the
     * same graph could take different branches on different machines. A flow's edges get this from
     * the `AIAgentStepPath.Sequence` column.
     */
    sequence?: number;

    /**
     * XOR group key. Sibling edges leaving the same origin that share a non-null `exclusiveGroup`
     * form ONE exclusive fan-out: the highest-priority satisfied edge wins and the losing branches
     * are Skipped.
     *
     * This is what a flow's `sequential` traversal actually is — an exclusive choice resolved at run
     * time, not a chain. A chain would execute branches the author's flow has never executed.
     */
    exclusiveGroup?: string;

    /**
     * Edge routing for a canvas, round-tripped from `AIAgentStepPath.PathPoints`.
     *
     * **Layout only.** The dispatcher ignores it; the validator never requires it. Same rules as
     * {@link TaskGraphSpecNode.layout}.
     */
    pathPoints?: string;
};

/** Normalizes either dependency form to the object form. */
export function NormalizeDependency(dep: string | TaskGraphDependency): TaskGraphDependency {
    return typeof dep === 'string' ? { tempId: dep } : dep;
}

/**
 * What a node is, and therefore which `configuration` shape it carries.
 *
 * Adding a kind is one entry in {@link TaskGraphNodeConfigMap} plus one runner — the compiler then
 * forces every exhaustive `switch` over kinds to be updated, which is the point of the union.
 */
export type TaskGraphNodeKind = 'Agent' | 'Action' | 'Human' | 'Prompt' | 'ForEach' | 'While' | 'External' | 'Enqueue' | 'Decision' | 'Wait';

/** Execution dispatch mode when submitting a task graph (`'Inline'` default or `'Queue'`). */
export type TaskGraphDispatchMode = 'Inline' | 'Queue';

/**
 * Builds a deterministic correlation key tying a queued message and `CompleteWaitingStep`
 * back to a specific graph run, step invocation, and optional fan-out item key.
 */
export function BuildEnqueueCorrelationKey(
    graphRunId: string,
    stepInvocationId: string,
    correlationKey?: string,
    itemKey?: string | number,
): string {
    const trimmed = correlationKey?.trim();
    const base = trimmed && trimmed.length > 0 ? trimmed : `${graphRunId}:${stepInvocationId}`;
    return itemKey !== undefined ? `${base}:item:${String(itemKey)}` : base;
}

/**
 * One question a `Decision` node asks: the LLM-facing shape agents already use for decisions, plus
 * the confidence below which its answer is not acted on.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphDecisionQuestion = AgentDecisionQuestion & {
    /**
     * Below this confidence (0..1) the answer is not used: every edge whose condition reads it is
     * unevaluable, so an ordinary edge HOLDS and an exclusive group holds rather than guessing.
     *
     * A Choice or Score is measured by its `confidence`. A Likelihood has no separate confidence —
     * its probability is its confidence — so it is measured by how far that probability is from an
     * even call: `max(probability, 1 - probability)`. A confident "no" is as usable as a confident
     * "yes"; a probability near 0.5 is the one that holds.
     *
     * Omitted means every answer is used as given.
     */
    minConfidence?: number;
};

/**
 * What `decisions.<node>.<question>` resolves to in an edge condition.
 *
 * A Likelihood carries `probability` (of yes). A Choice carries the chosen option in `value`; a Score
 * its position from 0 (the lowest level) in `value`. Both carry `confidence` and the full
 * distribution in `probabilities`, keyed by option value or level.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphDecisionAnswer = AgentDecisionAnswerSummary & {
    /** A Choice's or Score's whole distribution, so a condition can read more than the winner. */
    probabilities?: Record<string, number>;
};

/**
 * The fields each question kind's answer carries — the only ones a condition may read after
 * `decisions.<node>.<question>`. Reading any other field would be `undefined`, which a comparison
 * turns into a silent `false`; the validator refuses it at submit instead.
 */
export const DECISION_ANSWER_FIELDS: Readonly<Record<AgentDecisionQuestion['kind'], readonly string[]>> = {
    Likelihood: ['probability'],
    Choice: ['value', 'confidence', 'probabilities'],
    Score: ['value', 'confidence', 'probabilities'],
};

/**
 * Policy when a saga compensation action itself fails after retries exhaust.
 *
 * - `'EscalateToHumanTask'` (default) — raises an `MJ: AI Agent Requests` human escalation with the
 *   forward execution context, record changes snapshot, and compensation failure details.
 * - `'HaltSaga'` — stops downstream compensation steps immediately.
 * - `'ContinueCompensation'` — logs the failure and continues running remaining upstream compensation steps.
 */
export type ActionCompensationFailurePolicy = 'EscalateToHumanTask' | 'HaltSaga' | 'ContinueCompensation';

/**
 * Saga compensation contract for an `Action` step.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ActionCompensationSpec {
    /** Overrides `Action.CompensationActionID` when specified on the workflow node (UUID). */
    readonly compensationActionId?: string;
    /** Optional action name of the compensation action (resolved to `compensationActionId` at submit time). */
    readonly compensationActionName?: string;
    /**
     * Explicit mapping from forward `{ input, output, actionLogId, recordChanges }` -> compensation params.
     * Accepts either a parameter-name -> path dictionary or a serialized JSON mapping string.
     */
    readonly inputMapping?: Readonly<Record<string, string>> | string;
    /** Alias for `inputMapping` matching `CompensationInputMapping` metadata column naming. */
    readonly compensationInputMapping?: Readonly<Record<string, string>> | string;
    /** Policy if compensation itself fails after maxRetries. Default `'EscalateToHumanTask'`. */
    readonly onCompensationFailure?: ActionCompensationFailurePolicy;
    /**
     * `false` turns off automatic retry of this node's action. It can only narrow the action's own
     * `IsIdempotent` column, never widen it: `true` on an action not marked idempotent changes nothing.
     */
    readonly isIdempotent?: boolean;
    /** Optional automatic retry count when `isIdempotent === true` or on the compensation step. */
    readonly retryCount?: number;
}

/**
 * Workflow-level saga failure policy when an unhandled step fails.
 *
 * - `'Halt'` (default) — halts dependents without materializing compensation tasks.
 * - `'CompensateCompleted'` — materializes and dispatches reverse-topological compensation tasks for
 *   completed compensatable `Action` steps.
 */
export type TaskGraphFailurePolicy = 'Halt' | 'CompensateCompleted';

/**
 * Per-kind configuration.
 *
 * `ForEach`/`While` reuse {@link ForEachOperation} / {@link WhileOperation} **verbatim**. Those types
 * already exist in CorePlus and are documented as "used by all agent types — Flow agents convert
 * AIAgentStep configuration to this format; Loop agents receive this from LLM responses." The loop
 * *contract* was always universal; only the executor was not. Re-declaring a second loop shape here
 * would be the drift this union exists to end.
 *
 * Note the deliberate asymmetry the operations carry: `ForEachOperation.maxIterations` defaults to
 * 1000, `WhileOperation.maxIterations` to 100. A conditional loop is the one that runs away.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphNodeConfigMap = {
    Agent: { agentName: string; message?: string; templateParameters?: Record<string, string>; presetName?: string };
    Action: { actionName: string; inputMapping?: string; outputMapping?: string; compensation?: ActionCompensationSpec };
    Human: {
        assignToUserID?: string;
        instructions?: string;
        expiresInHours?: number;
        /**
         * Which human-task provider raises this step, as its ClassFactory key. Omitted (or
         * {@link DEFAULT_HUMAN_TASK_PROVIDER}) is MJ's built-in `MJ: AI Agent Requests` inbox. Any other
         * key is a provider an app registered with `@RegisterClass(BaseHumanTaskProvider, '<key>')` in
         * `@memberjunction/task-graph`; core never names one.
         */
        provider?: string;
        /** Provider-specific settings, handed to the provider unchanged. */
        providerConfiguration?: Record<string, unknown>;
    };
    Prompt: { promptName: string; templateParameters?: Record<string, string> };
    ForEach: ForEachOperation;
    While: WhileOperation;
    /**
     * A node completed by something outside the graph: a webhook, another app, a sprint closing.
     *
     * When the dispatcher reaches it, it is marked waiting and nothing runs. Something then calls
     * `TaskGraph.CompleteWaitingStep` (or `TaskGraphWaitingSteps.CompleteWaitingStep` in-process)
     * with the task's ID, or with the `correlationKey` it waits on. The payload supplied becomes the
     * step's output, so downstream edges can branch on what the signal said. A signal that arrives
     * before the step is reached is held on the step and applied the moment it is.
     */
    External: {
        /** Which system owns this step — documentation and filtering, never routing. */
        domain: string;
        /** That system's own identifier for the work. */
        ref?: string;
        /**
         * The key a caller can signal by instead of the task ID. A literal, or a payload path
         * (`payload.sprintKey`) resolved when the step is reached. Not unique: one signal releases
         * every reached step waiting on the key.
         */
        correlationKey?: string;
        /** Hours to wait before the step fails. Omitted means no deadline. */
        expiresInHours?: number;
    };
    /**
     * A node that durably registers waiting state, publishes a work item onto a WorkQueue topic
     * with a deterministic correlation key (`graphRunId`, `stepInvocationId`, `correlationKey`),
     * and pauses as an `External` step until an external worker settles it via `CompleteWaitingStep`.
     */
    Enqueue: {
        /** Destination WorkQueue topic name (defaults to `Limits.TaskGraphQueue.DefaultEnqueueTopicName`). */
        topic?: string;
        /** Logical domain label for filtering/diagnostics (defaults to `'work-queue'`). */
        domain?: string;
        /** WorkQueue `BaseWorkHandler` key or worker routing identifier. */
        handlerKey?: string;
        /** Optional action name executed by the default queue item worker. */
        actionName?: string;
        /** Optional payload merged with upstream payload and sent in the WorkQueue message. */
        payload?: Record<string, unknown>;
        /** Optional correlation key literal or `payload.<path>` expression; omitted derives `<graphRunId>:<stepInvocationId>`. */
        correlationKey?: string;
        /** Hours to wait before expiring if never completed. Omitted means no deadline. */
        expiresInHours?: number;
        /** Maximum redelivery/retry attempts before terminal failure propagates. */
        maxRetries?: number;
    };
    /**
     * A node that waits for a moment in time, then completes. Exactly one of the two is set.
     *
     * `until` is an ISO-8601 timestamp or a payload path (`payload.renewal.chargeOn`) resolved when
     * the step is reached; a moment already past continues at once. `durationSeconds` counts from the
     * moment the step is reached. The wait is durable — it is a `Task.DueAt`, judged on the database
     * clock — so a restart neither loses it nor restarts it.
     */
    Wait: { until?: string; durationSeconds?: number };
    /**
     * A typed judgment, resolved as a STEP so that no condition ever has to make one.
     *
     * The node makes exactly one `AIDecisionRunner` call, which answers every question in
     * `questions` about one state, and writes the answers into its output under
     * `decisions.<tempId>`. Edges then route on them through the `decisions` condition root —
     * `decisions.triage.intent.value === 'billing'`, `decisions.triage.urgent.probability >= 0.8` —
     * as a synchronous expression over facts that already exist. Nothing in condition evaluation
     * calls a model.
     *
     * Every question one fork needs belongs in one node: questions about one state travel together
     * in one call and cost about what one question does. A judgment that needs another step's
     * output goes in a node that depends on that step.
     *
     * A fork whose edges all test one Choice question's `value` is checked at submit for
     * exhaustiveness: it must have a path for every option. An answer below its question's
     * `minConfidence`, or one from a call that failed, makes the edges that read it unevaluable, so
     * they hold rather than read as `false`. `Retry` on the step asks again, whichever it was.
     *
     * A condition reads a decision only through the `decisions` root, never through the copy in a
     * step's output (`payload.decisions…`), which holds nothing below threshold and cannot hold. And
     * it reads only a decision certain to have answered when its edge is decided: the edge's origin,
     * or a step the origin cannot run without. Both are refused at submit.
     *
     * **What a `'Decision'` run step means.** When an agent run submitted the graph, the call is also
     * logged on that run as an `AIAgentRunStep` with `StepType 'Decision'`, and the value means
     * exactly this: one typed decision call, a fixed set of Likelihood, Choice or Score questions
     * answered about one state. Its `TargetID` is the decision prompt, `TargetLogID` the call's
     * `MJ: AI Prompt Runs` row, `InputData` the state and questions, and `OutputData` the answers.
     * Some older writers use the value loosely for deterministic bookkeeping (Agent Manager's
     * "Sync Agent Spec", the memory manager's phases, the reranker); new code writes it only for a
     * decision call.
     */
    Decision: {
        /**
         * The `MJ: AI Prompts` row whose model bindings run the decision. Default `Default Decision`,
         * the prompt agent decisions use.
         */
        promptName?: string;
        /**
         * What the questions are about. `payload` is the node's whole input: its own `inputPayload`
         * merged with everything upstream produced. `payload.<path>` is one named value from it,
         * typically an upstream step's output (`payload.ticket`). Default `payload`.
         */
        state?: string;
        /**
         * The questions, all answered in one call. The key is how conditions name the answer
         * (`decisions.<tempId>.<key>`); the model never sees it, so put everything it needs in
         * `instructions` and the option descriptions.
         */
        questions: Record<string, TaskGraphDecisionQuestion>;
    };
};

/** Per-node execution policy. All optional; absent means the engine's default. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type NodeExecutionPolicy = {
    timeoutSeconds?: number;
    retryCount?: number;
    /**
     * What a failure does to dependents. `'fail'` (default) blocks them; `'continue'` releases them.
     *
     * Note for flow-compiled graphs: real flow failure handling is *recovery-path edges*, selected
     * by `failureSemantics: 'edges'` on the spec — not this field. See {@link TaskGraphSpec.failureSemantics}.
     */
    onError?: 'fail' | 'continue';
};

/**
 * Canvas geometry for a node. **Presentation only**, and two rules make that safe:
 *
 * 1. **The dispatcher ignores it entirely.** A graph with no layout executes identically to the same
 *    graph with one. Nothing about scheduling, claiming or ordering may read it.
 * 2. **The validator never requires it.** A producer that has never seen a canvas — an agent
 *    decomposing work at run time, a durable entity-action dispatch — emits valid nodes without it.
 *
 * Every field is optional because most producers have no opinion about geometry at all.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type NodeLayout = { x?: number; y?: number; width?: number; height?: number };

/** One node in a submitted graph. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphSpecNode<K extends TaskGraphNodeKind = TaskGraphNodeKind> = {
    /**
     * Producer-assigned identifier, unique within the submission. Distinct from the persisted
     * `Task.ID`: the producer has no way to know real IDs at authoring time, so edges are expressed
     * in these temporary handles and resolved during persistence.
     */
    tempId: string;

    name: string;
    description: string;

    /** What this node is. Selects the `configuration` shape. */
    kind: K;

    /** Configuration for this node's kind. */
    configuration: TaskGraphNodeConfigMap[K];

    /**
     * What this node waits for.
     *
     * A bare `tempId` is an unconditional dependency — wait for that node, then run. The object form
     * adds a condition, so the edge is only live when the expression holds; that is what lets a
     * runtime graph express "run the escalation step only if the analysis found a problem" without
     * a separate branching concept.
     *
     * The condition grammar is the same one design-time flow edges use (`AIAgentStepPath.Condition`),
     * evaluated by the same shared engine. Keeping them identical is what makes Save as Workflow a
     * projection rather than a translation.
     */
    dependsOn: Array<string | TaskGraphDependency>;

    /** Per-node execution policy. */
    policy?: NodeExecutionPolicy;

    /** Canvas geometry. Presentation only — see {@link NodeLayout}. */
    layout?: NodeLayout;

    /** Structured input persisted to `Task.InputPayload`. */
    inputPayload?: Record<string, unknown>;
};

/** A complete, submittable task graph. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type TaskGraphSpec = {
    workflowName: string;

    /** Why the producer decomposed the work this way — persisted as the parent's description. */
    reasoning?: string;

    tasks: TaskGraphSpecNode[];

    /**
     * What happens when the graph finishes. Default `'message'`.
     *
     * - `message` — post results into the conversation
     * - `reinvoke` — start a new turn for the submitting agent with the outcome (Phase 3)
     * - `none` — terminate silently
     */
    continuation?: 'message' | 'reinvoke' | 'none';

    /**
     * Forces durable execution even for a graph that would otherwise constant-fold to an in-run
     * step (D9). The escape hatch for "I want a Task row and a dispatcher hop regardless."
     */
    durable?: boolean;

    /**
     * How a failed node affects the rest of the graph. Default `'block'`.
     *
     * - `'block'` — a failure is terminal for dependents. What a loop-agent decomposition means:
     *   the producer expressed work that has to succeed.
     * - `'edges'` — a failed node's outgoing edges are still evaluated, with the failure visible to
     *   the condition (`stepResult.Success === false`). This is what a **flow** means: recovery paths
     *   are drawn as edges, and the compiler sets this on every flow-compiled spec.
     *
     * Two different authoring models, one engine. Getting this wrong in either direction is severe —
     * `'block'` on a flow silently discards its error handling; `'edges'` on a decomposition runs
     * downstream work the producer intended to be gated on success.
     */
    failureSemantics?: 'block' | 'edges';

    /**
     * Saga rollback policy when an unhandled step fails. Default `'Halt'`.
     *
     * - `'Halt'` (default) — halts dependents without materializing compensation tasks.
     * - `'CompensateCompleted'` — materializes and dispatches reverse-topological compensation tasks for
     *   completed compensatable `Action` steps.
     */
    failurePolicy?: TaskGraphFailurePolicy;

    /** Optional routine or scheduled workstream identifier used for `PerRoutine` budget enforcement. */
    routineId?: string | null;

    /** Optional Tier-5 limits override carried on the workflow spec. */
    limitsOverride?: MJLimitsOverride;

    /** Optional whole-workflow USD cost and wall-clock duration budget caps. */
    workflowBudget?: WorkflowBudgetCapsConfig;

    /**
     * Per-graph execution isolation level (`'InProcess' | 'Worker' | 'Process' | 'Container'`).
     * Derived from the owning workflow entity or `LimitsConfigResolver` (`'Worker'` default for
     * submitted/model-written task graphs and `Workflow.Draft`; `'InProcess'` preserved for upgraded
     * Flow agent rows with `AIAgent.Isolation = 'InProcess'` or explicit opt-in).
     */
    isolation?: TaskGraphIsolationLevel;

    /** Optional default dispatch mode (`'Inline'` or `'Queue'`) when submitted. */
    dispatch?: TaskGraphDispatchMode;

    /** Optional override destination WorkQueue topic when `dispatch === 'Queue'`. */
    queueTopic?: string;
};

/**
 * Convenience constructors — the one place a node of each kind is built.
 *
 * Every producer goes through these rather than assembling `{ kind, configuration }` inline, so the
 * pairing of a kind with its configuration shape has exactly one definition. TypeScript enforces the
 * pairing, but a helper also makes the call sites read as intent rather than as structure.
 */
export const TaskNode = {
    Agent: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Agent']): TaskGraphSpecNode<'Agent'> =>
        ({ ...base, kind: 'Agent', configuration }),
    Action: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Action']): TaskGraphSpecNode<'Action'> =>
        ({ ...base, kind: 'Action', configuration }),
    Human: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Human'] = {}): TaskGraphSpecNode<'Human'> =>
        ({ ...base, kind: 'Human', configuration }),
    Prompt: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Prompt']): TaskGraphSpecNode<'Prompt'> =>
        ({ ...base, kind: 'Prompt', configuration }),
    ForEach: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['ForEach']): TaskGraphSpecNode<'ForEach'> =>
        ({ ...base, kind: 'ForEach', configuration }),
    While: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['While']): TaskGraphSpecNode<'While'> =>
        ({ ...base, kind: 'While', configuration }),
    External: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['External']): TaskGraphSpecNode<'External'> =>
        ({ ...base, kind: 'External', configuration }),
    Enqueue: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Enqueue']): TaskGraphSpecNode<'Enqueue'> =>
        ({ ...base, kind: 'Enqueue', configuration }),
    Wait: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Wait']): TaskGraphSpecNode<'Wait'> =>
        ({ ...base, kind: 'Wait', configuration }),
    Decision: (base: TaskNodeBase, configuration: TaskGraphNodeConfigMap['Decision']): TaskGraphSpecNode<'Decision'> =>
        ({ ...base, kind: 'Decision', configuration }),
} as const;

/**
 * The built-in human-task provider: an `MJ: AI Agent Requests` row in the person's inbox. A Human
 * step with no `provider`, or with this one, uses it.
 */
export const DEFAULT_HUMAN_TASK_PROVIDER = 'AgentRequest';

/** True when a Human step's provider is MJ's built-in inbox rather than a plugged-in one. */
export function IsDefaultHumanTaskProvider(provider: string | null | undefined): boolean {
    const key = provider?.trim();
    return !key || key.toLowerCase() === DEFAULT_HUMAN_TASK_PROVIDER.toLowerCase();
}

/** Everything a node needs that is not its kind or configuration. */
export type TaskNodeBase = Omit<TaskGraphSpecNode, 'kind' | 'configuration'>;

/** Reads a node's configuration at its own kind, with the narrowing done once. */
export function ConfigOf<K extends TaskGraphNodeKind>(
    node: TaskGraphSpecNode,
    kind: K,
): TaskGraphNodeConfigMap[K] | null {
    return node.kind === kind ? (node.configuration as TaskGraphNodeConfigMap[K]) : null;
}

/** One reason a spec was rejected. */
export type TaskGraphValidationError = {
    /** Machine-readable so callers (and LLM correctives) can branch without parsing prose. */
    Code:
        | 'EmptyGraph'
        | 'MissingWorkflowName'
        | 'DuplicateTempId'
        | 'MissingTempId'
        | 'UnknownDependency'
        | 'SelfDependency'
        | 'CycleDetected'
        /** A node with no `kind` — nothing would execute it. */
        | 'NoAssignment'
        | 'TooManyTasks'
        /** `kind` names something this build has no configuration shape for. */
        | 'UnknownKind'
        /** The `configuration` bag is missing a field its `kind` requires. */
        | 'InvalidConfiguration'
        /** Members of one `exclusiveGroup` do not all leave the same origin. */
        | 'InvalidExclusiveGroup'
        /**
         * Every edge of an `exclusiveGroup` tests one Choice question's `value`, and some option has
         * no edge. When the model picks that option every edge loses and the branch ends silently.
         */
        | 'IncompleteFork'
        /**
         * An edge condition cannot be parsed.
         *
         * Syntax only — an unknown identifier is not this error. The condition envelope is dynamic,
         * so whether `payload.x` resolves is a question about a run that has not happened yet;
         * whether `payload.x >` parses is not.
         */
        | 'InvalidCondition'
        /** `spec.isolation` was supplied with a value outside `InProcess | Worker | Process | Container`. */
        | 'InvalidIsolation';
    Message: string;
    /** The offending node, when the error is attributable to one. */
    TempId?: string;
};

export type TaskGraphValidationResult = {
    Valid: boolean;
    Errors: TaskGraphValidationError[];
};

/**
 * Maximum nodes in a graph a MODEL authored — a Loop agent's `nextStep.tasks`, or a `Workflow.Draft`.
 *
 * Defaults to {@link CODE_FALLBACK_LIMITS.MaxTasksPerAgentGraph} (`10_000`) and resolves dynamically
 * via {@link GetMaxTasksPerAgentGraph} through `LimitsConfigResolver.Instance`.
 */
export const MAX_TASKS_PER_AGENT_GRAPH = CODE_FALLBACK_LIMITS.MaxTasksPerAgentGraph;

/**
 * The ceiling for ANY submitted graph — a blast-radius bound, not a design limit.
 *
 * Defaults to {@link CODE_FALLBACK_LIMITS.MaxTasksPerGraph} (`100_000`) and resolves dynamically
 * via {@link GetMaxTasksPerGraph} through `LimitsConfigResolver.Instance`.
 */
export const MAX_TASKS_PER_GRAPH = CODE_FALLBACK_LIMITS.MaxTasksPerGraph;

/** Resolves the effective model-authored task graph ceiling from `LimitsConfigResolver.Instance`. */
export function GetMaxTasksPerAgentGraph(): number {
    return LimitsConfigResolver.Resolve().Limits.MaxTasksPerAgentGraph;
}

/** Resolves the effective global task graph blast-radius ceiling from `LimitsConfigResolver.Instance`. */
export function GetMaxTasksPerGraph(): number {
    return LimitsConfigResolver.Resolve().Limits.MaxTasksPerGraph;
}

/** Options for `ValidateTaskGraphSpec`. */
export type TaskGraphValidationOptions = {
    /**
     * The most nodes this graph may have. Default {@link MAX_TASKS_PER_GRAPH}. A caller validating
     * model output passes {@link MAX_TASKS_PER_AGENT_GRAPH}. A value above the ceiling is clamped to it.
     */
    MaxTasks?: number;
};
