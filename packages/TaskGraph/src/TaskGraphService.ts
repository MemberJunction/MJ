/**
 * @fileoverview Producer-agnostic submission of task graphs.
 *
 * Per D2, submission (validate + persist) is split from execution (the durable dispatcher). This
 * class does the first half only: it validates a spec, resolves agent names, writes the parent +
 * children + dependency edges, and returns immediately. Nothing here executes anything.
 *
 * That split is what makes the engine invocation-agnostic (D1): an agent emitting a graph, a
 * scheduled job, a Slack message, and a future manual workflow UI all call the same `Submit`, and
 * whichever dispatcher instance is running picks the work up. Callers never wait for execution, so
 * no channel needs to hold a long-lived request open the way the old `ExecuteTaskGraph` mutation did.
 *
 * Per D11 the API is deliberately not AI-flavored — an LLM, deterministic code, or a human UI can
 * all construct and submit a DAG.
 *
 * @module @memberjunction/task-graph
 */
import { AssignmentRun } from './child-assignment';
import {
    CODE_FALLBACK_LIMITS,
    DatabaseProviderBase,
    IMetadataProvider,
    IsTaskGraphIsolationLevel,
    LimitsConfigResolver,
    LogError,
    LogStatus,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    ValidateDecisionReadResult,
    type EntityTransactionScope,
    type MJLimitsOverride,
    type TaskGraphIsolationLevel,
} from '@memberjunction/core';
import {
    MJTaskEntity,
    MJTaskDependencyEntity,
    MJTaskTypeEntity,
    MJAIAgentEntity,
    MJAIAgentRequestEntity,
    type MJActionEntity,
} from '@memberjunction/core-entities';
import { RankGraphNodes } from '@memberjunction/graph';
import {
    BuildEnqueueCorrelationKey,
    ResolveHumanReviewAuthority,
    FormatValidationErrors,
    NormalizeDependency,
    ParseTaskSecurityEnvelope,
    SerializeTaskSecurityEnvelope,
    SanitizeInvocationEnvelope,
    TASK_GRAPH_RUNTIME_SECURITY_OPERATION,
    TASK_GRAPH_WORKFLOW_TYPE_NAME,
    ValidateTaskGraphSpec,
    type TaskGraphDispatchMode,
    type TaskGraphFailurePolicy,
    type TaskGraphInvocationEnvelope,
    type TaskGraphSpec,
    type TaskGraphSpecNode,
    type TaskSecurityEnvelope,
    type ForEachOperation,
    type WhileOperation,
    type WorkflowBudgetCapsConfig,
    type WorkflowLimitsMetadataInput,
    ConfigOf,
    IsDefaultHumanTaskProvider,
    IsHumanTaskProviderRegistered,
    HumanTaskProviderDefaults,
    ResolveHumanStepProvider,
} from '@memberjunction/ai-core-plus';
import {
    TaskGraphCallerNotificationService,
    TaskGraphQueueRegistry,
    type TaskGraphCallerNotificationRecord,
    type TaskGraphQueuedRunEnvelope,
    type TaskGraphQueuedSubmissionSnapshot,
} from './queue-dispatch';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ActionRunAuthorizer } from './ActionRunAuthorizer';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentDecisionService } from '@memberjunction/ai-agents';
import { ResolveRecordsByNameOrToolName } from './resolve-by-tool-name';
import { HeldDecisionAnswers, type DecisionTaskRow, type TaskStepConfiguration } from './decision-node';
import { CompensationFromSpec, IsFinallyAction, IsCompensationTask, type SagaExecutionState } from './saga-compensation';
import { TERMINAL_PARENT_STATUSES, TaskClaimStore, type TaskGraphDebugFieldWrite, type TerminalParentStatus } from './TaskClaimStore';
import {
    RunUnderEnrollmentLock,
    TaskGraphParentLockResource,
    TaskGraphWaitingStepLockResource,
} from './workflow-enrollment-lock';
import { WAITING_STEP_MARKER } from './waiting-steps';
import {
    IsGovernanceDebugPause,
    ParseTaskGraphDebugState,
    type EdgeOverrideVerdict,
    type StepTarget,
    type TaskGraphDebugState,
} from './debug-state';
import { KickTaskGraphDispatchers } from './task-graph-kick';
import { EnvelopeWithCallerAPIKeyScope, EnvelopeWithCallerTenantContext } from './task-security';

/**
 * Normalizes a caller-supplied reinvoke depth to a safe cap seed.
 *
 * The runaway-loop cap is a signed comparison over a persisted-verbatim seed, and the remote Submit
 * operation is the one seam where the seed is caller-supplied rather than computed by the engine —
 * a negative value would BUY hops (`-1000` turns a 5-hop cap into 1005). Clamped rather than
 * refused so a stale client sending zero-adjacent noise keeps working, and no accepted value can
 * ever weaken the cap. Exported pure because a boundary rule that cannot be tested directly is a
 * boundary nobody will notice moving.
 */
export function ClampReinvokeDepth(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.floor(value))
        : undefined;
}

/** Context a submission carries beyond the graph itself. */
export type TaskGraphSubmitContext = {
    /** Server-owned idempotency and cancellation link for a child flow. */
    /** Trusted server launch identity. A collision fails insertion and never returns the existing graph. */
    RootTaskID?: string;
    ChildGraph?: { RootID: string; StepID: string; Iteration: number };
    /** Environment the tasks belong to. */
    EnvironmentID: string;
    /** Conversation this graph answers, when submitted from a conversational channel. */
    ConversationDetailID?: string | null;
    /** User the work runs as and is attributed to. */
    ContextUser: UserInfo;
    /** Provider to persist through. */
    Provider: IMetadataProvider;
    /**
     * The agent run that emitted this graph, for provenance and `reinvoke` routing. The actions bound
     * to that run's agent need no authorization of the user. Set only by server code.
     */
    AgentRunID?: string | null;
    /**
     * The `MJ: Entity Actions` binding whose durable dispatch submitted this graph. Its action needs no
     * authorization of the user. Set only by the server's durable entity-action submitter.
     */
    EntityActionID?: string | null;
    /**
     * Root-first ancestor agent hierarchy (`[...parentAgentHierarchy, submittingAgentName]`) of the
     * run that emitted this graph, persisted on the parent row so dispatched tasks inherit the
     * hierarchy directly without walking ancestor runs in a loop.
     */
    ParentAgentHierarchy?: string[];
    /**
     * How many continuation hops produced this graph. A graph submitted by an agent that was itself
     * re-invoked by a finished graph carries its parent's depth + 1.
     */
    ReinvokeDepth?: number;
    /**
     * The invocation's runtime parameters, for the flow dialect's `data`/`context` roots (R3-3).
     * Persisted on the parent because the instance evaluating a condition is routinely not the
     * process that accepted the graph.
     */
    Invocation?: TaskGraphInvocationEnvelope;
    /** Seed `$.debug` on the parent at insert. See `TaskGraphStartDebug`. */
    Debug?: { paused?: boolean; breakpointStepIDs?: string[] };
    /**
     * The submitting run's security envelope. Written to `Task.SecurityEnvelope` on the parent and on
     * every child row at insert, never afterwards (`MJTaskEntityServer` refuses a change), and enforced
     * by the dispatcher on every node.
     */
    SecurityEnvelope?: TaskSecurityEnvelope;
    /** Optional submitting agent ID used for Tier-3 `AgentOrWorkflowMetadata` and Tier-4 `UserAgentPolicy` resolution. */
    AgentID?: string | null;
    /** Optional routine or scheduled workstream identifier used for `PerRoutine` budget enforcement. */
    RoutineID?: string | null;
    /** Optional workflow metadata limits contributing to Tier-3 `AgentOrWorkflowMetadata`. */
    WorkflowMetadata?: WorkflowLimitsMetadataInput | null;
    /** Optional explicit Tier-4 user-agent policy limits override. */
    UserPolicyLimitsOverride?: MJLimitsOverride;
    /** Optional Tier-5 limits override persisted onto the parent graph for runtime budget/runaway governance. */
    LimitsOverride?: MJLimitsOverride;
    /** Optional whole-workflow USD cost & wall-clock duration budget enforced across all nodes and agent runs. */
    WorkflowBudget?: WorkflowBudgetCapsConfig;
    /** Enables (or explicitly disables when `false`) runtime budget/runaway governance evaluation on the dispatcher for this graph. */
    EnableGovernance?: boolean;
    /** Optional per-graph isolation level override (defaults from `spec.isolation` then `LimitsConfigResolver`). */
    Isolation?: TaskGraphIsolationLevel;
    /** Execution dispatch mode (`'Inline'` default, or `'Queue'` to enqueue execution onto WorkQueue). */
    Dispatch?: TaskGraphDispatchMode;
    /** Optional WorkQueue topic override when `Dispatch === 'Queue'`. */
    QueueTopic?: string;
};

/**
 * What the parent Task row remembers about the graph beyond its tasks.
 *
 * Persisted rather than held in memory because the dispatcher instance that *finishes* a graph is
 * routinely not the one that accepted it — a restart, a peer instance, or simply a graph that
 * outlives a deploy all break that assumption.
 */
export type TaskGraphParentMetadata = {
    continuation: 'message' | 'reinvoke' | 'none';
    reinvokeDepth: number;
    /**
     * How a failure propagates in this graph — persisted because the dispatcher that settles a graph
     * is routinely not the process that accepted it, and the spec is gone by then.
     *
     * `'block'` (the default) makes a failed step terminal for its dependents. `'edges'` releases
     * them along their drawn paths, which is what lets a workflow author a RECOVERY route. Compiled
     * flows are `'edges'`; without persisting it, every recovery path a flow author draws is dead
     * machinery — the edges exist and nothing ever follows them.
     */
    failureSemantics?: 'block' | 'edges';
    submittedByAgentRunID: string | null;
    /** The durable entity-action binding that submitted the graph, when one did. */
    submittedByEntityActionID?: string | null;
    /**
     * Root-first ancestor agent hierarchy (`[...parentAgentHierarchy, submittingAgentName]`) of the
     * submitting run, persisted so dispatched tasks inherit the hierarchy directly without walking
     * ancestor runs in a loop.
     */
    parentAgentHierarchy?: string[];
    /**
     * Who the graph belongs to.
     *
     * Stored here rather than on a Task column because `Task.UserID` already means something else —
     * it designates a *human* task, the assignee the graph waits on — so setting it on a parent
     * would make every graph look like work waiting on a person. It is durable for the same reason
     * everything else in this bag is: the instance that needs it is routinely not the one that wrote
     * it. Consumed by the live-frame layer, which cannot authorize a viewer without knowing whose
     * run they are watching.
     */
    submittedByUserID?: string | null;
    /**
     * Set on every graph submitted since steps record their output taint. The taint walk then reads a step that is
     * Complete with nothing recorded, and no person recorded as completing it, as tainted: it did not finish through the
     * dispatcher. A graph without it was submitted before the upgrade, when no step recorded taint, so its steps are
     * read through to what fed them instead. Only the service writes this metadata, and it cannot be changed after.
     */
    recordsTaint?: boolean;
    /**
     * Set once the completion handler has delivered. Written with a compare-and-swap guard, which is
     * what turns at-least-once delivery into effectively-once: a crash between "graph complete" and
     * "continuation delivered" leaves this unset, so the next sweep retries, and two instances
     * racing the same completion produce one winner rather than two notifications.
     */
    continuationDeliveredAt?: string;
    /**
     * HOW it was delivered — written by the same compare-and-swap that sets the timestamp.
     *
     * `'expired'` means the settlement was found after its delivery window, so the run and its cost
     * were corrected but nothing was announced: posting a week-old "your workflow finished" into a
     * live conversation, or starting a fresh billed turn for it, is worse than staying quiet. The
     * distinction has to survive in the row, or an expired settlement is indistinguishable from a
     * delivered one the moment anybody looks afterwards.
     */
    continuationDeliveredAs?: 'delivered' | 'expired' | 'cancelled';
    /**
     * Set, once and durably, when a step declares the workflow finished before its remaining steps.
     *
     * Read by `loadGraphState` so every instance's claim filter knows the remaining steps are about
     * to be skipped. Without it the decision lives only in the deciding instance's memory, and a
     * concurrent poll — including that same instance's, since task execution is not awaited — can
     * claim and start a step the early finish is in the middle of skipping.
     */
    earlyFinishedAt?: string;
    /**
     * The invocation's `data` and `context`, as the flow dialect's roots of the same names (R3-3).
     *
     * Absent for a graph submitted without them, in which case those roots resolve to the same
     * empty-but-readable value any absent data does — a condition on them reads false rather than
     * throwing, exactly as the walker's would on a missing key.
     */
    invocation?: { data?: unknown; context?: unknown };
    /**
     * Workflow-level saga failure policy (`'Halt'` default, or `'CompensateCompleted'`).
     */
    failurePolicy?: TaskGraphFailurePolicy;
    /**
     * Current saga lifecycle state when `failurePolicy === 'CompensateCompleted'`.
     */
    sagaState?: SagaExecutionState;
    /** Optional Tier-3 submitting agent ID for 5-tier limits & policy resolution. */
    submittedByAgentID?: string | null;
    /** Optional routine or scheduled workstream identifier for `PerRoutine` budget enforcement. */
    routineID?: string | null;
    /** Optional workflow metadata limits contributing to Tier-3 `AgentOrWorkflowMetadata`. */
    workflowMetadata?: WorkflowLimitsMetadataInput;
    /** Optional explicit Tier-4 user-agent policy limits override. */
    userPolicyLimitsOverride?: MJLimitsOverride;
    /** Optional Tier-5 limits override enforced by `TaskGraphGovernanceCoordinator` on the dispatcher. */
    limitsOverride?: MJLimitsOverride;
    /** Optional whole-workflow USD cost & wall-clock duration cap persisted on the parent graph. */
    workflowBudget?: WorkflowBudgetCapsConfig;
    templateRef?: TaskGraphSpec['templateRef'];
    /** Explicit governance opt-in/opt-out flag persisted onto the parent graph (`false` disables governance). */
    governanceEnabled?: boolean;
    /** Execution isolation mode for tasks in this graph (`'InProcess' | 'Worker' | 'Process' | 'Container'`). */
    isolation?: TaskGraphIsolationLevel;
    /** Dispatch mode (`'Inline'` or `'Queue'`) used when the graph was submitted. */
    dispatchMode?: TaskGraphDispatchMode;
    /** Destination WorkQueue topic when `dispatchMode === 'Queue'`. */
    queuedTopic?: string;
    /** WorkQueue work-item / message identifier returned at queue enqueue. */
    queueMessageID?: string;
    /** Durable caller notification record recovered across restarts when `dispatchMode === 'Queue'`. */
    callerNotification?: TaskGraphCallerNotificationRecord;
};

/**
 * Continuation chains are bounded separately from graph nesting.
 *
 * The spawn-depth cap governs graphs nested *by tasks*; this one governs graphs chained *by
 * continuations* — an agent re-invoked with a finished graph's results can emit another graph, which
 * re-invokes it again. Both loops exist and neither cap constrains the other, so both are needed. At
 * the cap the dispatcher forces `continuation: 'message'`, which ends the chain without losing the
 * results.
 */
export const MAX_REINVOKE_DEPTH = CODE_FALLBACK_LIMITS.ResourceGuards.MaxReinvokeDepth;

/** Resolves the effective reinvoke depth cap from `LimitsConfigResolver.Instance`. */
export function GetMaxReinvokeDepth(): number {
    return LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxReinvokeDepth;
}

/** What a parent row means when it carries no metadata, or metadata we cannot read. */
const DEFAULT_PARENT_METADATA: TaskGraphParentMetadata = {
    continuation: 'message',
    reinvokeDepth: 0,
    failureSemantics: 'block',
    submittedByAgentRunID: null,
    submittedByUserID: null,
};

const VALID_SAGA_STATES: ReadonlySet<string> = new Set([
    'Running',
    'Compensating',
    'Compensated',
    'CompensationEscalated',
    'CompensationFailed',
]);

/**
 * Parses a parent Task's continuation metadata.
 *
 * Shared by the writer (`TaskGraphService`) and the reader (`TaskGraphDispatcher`) so the two cannot
 * drift — the failure that shape invites is a graph that completes and then does nothing, because
 * one side wrote a field the other never looked for.
 *
 * Unparseable input defaults to `message` rather than throwing. A row predating this metadata, or
 * one a user hand-edited, is a legitimate state, and the right response to "I don't know what this
 * graph wanted" is still to tell the user their work finished.
 */
export function ParseTaskGraphParentMetadata(raw: string | null | undefined): TaskGraphParentMetadata {
    if (!raw) return { ...DEFAULT_PARENT_METADATA };
    try {
        const parsed = JSON.parse(raw) as Partial<TaskGraphParentMetadata>;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PARENT_METADATA };
        const parentAgentHierarchy = Array.isArray(parsed.parentAgentHierarchy)
            ? parsed.parentAgentHierarchy
                .filter((name): name is string => typeof name === 'string')
                .map((name) => name.trim())
                .filter((name) => name.length > 0)
            : undefined;
        const failurePolicy =
            parsed.failurePolicy === 'CompensateCompleted' || parsed.failurePolicy === 'Halt'
                ? parsed.failurePolicy
                : undefined;
        const sagaState = VALID_SAGA_STATES.has(parsed.sagaState as string)
            ? parsed.sagaState
            : undefined;
        const isolation = IsTaskGraphIsolationLevel(parsed.isolation)
            ? parsed.isolation
            : undefined;
        const dispatchMode = parsed.dispatchMode === 'Queue' || parsed.dispatchMode === 'Inline'
            ? parsed.dispatchMode
            : undefined;
        const out: TaskGraphParentMetadata = {
            ...DEFAULT_PARENT_METADATA,
            ...parsed,
            // Guard the two fields the dispatcher branches on. A JSON round-trip, a hand edit, or a
            // future producer can all supply the wrong type here, and a bad `reinvokeDepth` would
            // either disable the cap (NaN comparisons are always false) or trip it immediately.
            continuation: parsed.continuation === 'reinvoke' || parsed.continuation === 'none'
                ? parsed.continuation
                : 'message',
            failureSemantics: parsed.failureSemantics === 'edges' ? 'edges' : 'block',
            reinvokeDepth: Number.isFinite(parsed.reinvokeDepth) ? Number(parsed.reinvokeDepth) : 0,
            // Guarded like the others: this is read to explain a settlement after the fact, and an
            // arbitrary string arriving from a hand edit should read as "unknown", not be echoed.
            continuationDeliveredAs: DELIVERY_OUTCOMES.has(parsed.continuationDeliveredAs as string)
                ? parsed.continuationDeliveredAs
                : undefined,
            parentAgentHierarchy: parentAgentHierarchy && parentAgentHierarchy.length > 0
                ? parentAgentHierarchy
                : undefined,
            ...(failurePolicy !== undefined ? { failurePolicy } : {}),
            ...(sagaState !== undefined ? { sagaState } : {}),
            ...(isolation !== undefined ? { isolation } : {}),
        };
        if (failurePolicy === undefined) delete out.failurePolicy;
        if (sagaState === undefined) delete out.sagaState;
        if (isolation === undefined) delete out.isolation;
        return out;
    } catch {
        return { ...DEFAULT_PARENT_METADATA };
    }
}

/**
 * The JSON bag `persistParent` writes. Exported so start-paused is testable without a database —
 * Pause-after-submit races the first dispatcher poll, so this bag is the only place `paused: true`
 * is guaranteed to land before anyone claims.
 */
export function BuildTaskGraphParentInputPayload(args: {
    continuation: TaskGraphParentMetadata['continuation'];
    reinvokeDepth: number;
    failureSemantics: NonNullable<TaskGraphParentMetadata['failureSemantics']>;
    failurePolicy?: TaskGraphFailurePolicy;
    sagaState?: SagaExecutionState;
    submittedByAgentRunID: string | null;
    submittedByEntityActionID?: string | null;
    submittedByUserID: string | null;
    submittedByAgentID?: string | null;
    routineID?: string | null;
    workflowMetadata?: WorkflowLimitsMetadataInput;
    userPolicyLimitsOverride?: MJLimitsOverride;
    parentAgentHierarchy?: string[];
    invocation?: { data?: unknown; context?: unknown } | null;
    startPaused?: boolean;
    limitsOverride?: MJLimitsOverride;
    workflowBudget?: WorkflowBudgetCapsConfig;
    templateRef?: TaskGraphSpec['templateRef'];
    governanceEnabled?: boolean;
    isolation?: TaskGraphIsolationLevel;
    dispatchMode?: TaskGraphDispatchMode;
    queuedTopic?: string;
    queueMessageID?: string;
    callerNotification?: TaskGraphCallerNotificationRecord;
}): Record<string, unknown> {
    const parentAgentHierarchy = Array.isArray(args.parentAgentHierarchy)
        ? args.parentAgentHierarchy
            .filter((name): name is string => typeof name === 'string')
            .map((name) => name.trim())
            .filter((name) => name.length > 0)
        : [];
    return {
        continuation: args.continuation,
        reinvokeDepth: args.reinvokeDepth,
        failureSemantics: args.failureSemantics,
        ...(args.failurePolicy && args.failurePolicy !== 'Halt' ? { failurePolicy: args.failurePolicy } : {}),
        ...(args.sagaState ? { sagaState: args.sagaState } : {}),
        submittedByAgentRunID: args.submittedByAgentRunID,
        ...(args.submittedByEntityActionID ? { submittedByEntityActionID: args.submittedByEntityActionID } : {}),
        submittedByUserID: args.submittedByUserID,
        ...(args.submittedByAgentID ? { submittedByAgentID: args.submittedByAgentID } : {}),
        ...(args.routineID ? { routineID: args.routineID } : {}),
        ...(args.workflowMetadata ? { workflowMetadata: args.workflowMetadata } : {}),
        ...(args.userPolicyLimitsOverride ? { userPolicyLimitsOverride: args.userPolicyLimitsOverride } : {}),
        recordsTaint: true,
        ...(parentAgentHierarchy.length > 0 ? { parentAgentHierarchy } : {}),
        ...(args.invocation
            ? { invocation: { data: args.invocation.data, context: args.invocation.context } }
            : {}),
        ...(args.limitsOverride ? { limitsOverride: args.limitsOverride } : {}),
        ...(args.templateRef ? { templateRef: args.templateRef } : {}),
        ...(args.workflowBudget ? { workflowBudget: args.workflowBudget } : {}),
        ...(args.governanceEnabled !== undefined
            ? { governanceEnabled: args.governanceEnabled }
            : ((args.limitsOverride || args.workflowBudget) ? { governanceEnabled: true } : {})),
        ...(args.isolation ? { isolation: args.isolation } : {}),
        ...(args.dispatchMode ? { dispatchMode: args.dispatchMode } : {}),
        ...(args.queuedTopic ? { queuedTopic: args.queuedTopic } : {}),
        ...(args.queueMessageID ? { queueMessageID: args.queueMessageID } : {}),
        ...(args.callerNotification ? { callerNotification: args.callerNotification } : {}),
        ...(args.startPaused
            ? {
                debug: {
                    paused: true,
                    pausedReason: 'user' as const,
                    pausedBy: args.submittedByUserID,
                },
            }
            : {}),
    };
}

/**
 * #3798 — maps remembered breakpoints, held as stable step IDs (the spec's `tempId`), to this run's task IDs.
 * A step ID the graph no longer has (the step was removed) is dropped.
 */
export function MapBreakpointStepIDs(stepIDs: readonly string[] | undefined, taskIDsByStepID: ReadonlyMap<string, string>): string[] {
    const out: string[] = [];
    for (const stepID of stepIDs ?? []) {
        const taskID = taskIDsByStepID.get(stepID);
        if (taskID && !out.includes(taskID)) out.push(taskID);
    }
    return out;
}

/** A JSON object from a payload column, or `{}` for empty or unparseable text. */
function SafeParseObject(raw: string | null | undefined): Record<string, unknown> {
    if (!raw) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

/**
 * How a settlement's announcement ended — the values `TryClaimContinuation` may record.
 *
 * `expired` means found too late to announce; `cancelled` means there was deliberately nobody left
 * to announce to, because the run that submitted the graph was cancelled. Both are settlements that
 * completed WITHOUT an announcement, and keeping them distinct is the difference between "we missed
 * it" and "we chose not to".
 */
const DELIVERY_OUTCOMES: ReadonlySet<string> = new Set(['delivered', 'expired', 'cancelled']);

/** What a cancellation actually managed to do. */
export type TaskGraphCancelResult = {
    /** False when anything the caller asked to stop is still running. */
    Success: boolean;
    /** True only when every non-terminal task in the graph — and its descendants — is Cancelled. */
    Cancelled: boolean;
    /** Named so the caller can say which parts of the workflow are still going. */
    UncancelledTaskNames: string[];
    ErrorMessage?: string;
};

/** True when a continuation chain has gone as far as it may. */
export function IsReinvokeCapReached(meta: TaskGraphParentMetadata): boolean {
    return meta.reinvokeDepth >= MAX_REINVOKE_DEPTH;
}

/** The outcome of {@link TaskGraphService.RetryTask}. */
export type TaskGraphRetryOutcome = {
    Success: boolean;
    /** Why the retry was refused or failed, fit to show the person who asked. */
    ErrorMessage?: string;
};

export type TaskGraphSubmitResult = {
    Success: boolean;
    /** The parent task representing the whole graph — the handle for status, cancel and retry. */
    ParentTaskID?: string;
    /** tempId -> persisted Task.ID, for callers that need to correlate back to their spec. */
    TaskIDMap?: Map<string, string>;
    /** Effective dispatch mode (`'Inline'` or `'Queue'`). */
    Dispatch?: TaskGraphDispatchMode;
    /** WorkQueue message identifier when dispatched via queue. */
    QueueMessageID?: string;
    ErrorMessage?: string;
};

/** Name of the task type used for agent-orchestrated graphs. */
export const TASK_TYPE_NAME = TASK_GRAPH_WORKFLOW_TYPE_NAME;

/**
 * The node kinds a `Task` row can actually represent, and therefore the ones the dispatcher can run.
 *
 * `Agent` and `Action` have their own foreign keys; `Human` is a task with an assignee; `ForEach`
 * and `While` carry their loop definition in `Task.Configuration` and their repeated body in the
 * same `AgentID` / `ActionID` keys.
 *
 * `Prompt` joins them now that `TaskPromptRunner` exists — it carries `Task.PromptID`. `External`
 * remains absent: it is completed by a system that has no way to report back, so persisting one
 * would produce a task that waits forever.
 *
 * `Decision` carries its decision prompt in `Task.PromptID` and its questions in
 * `Task.Configuration`, and runs on the dispatcher's decision runner.
 */
const DISPATCHABLE_KINDS: ReadonlyArray<TaskGraphSpecNode['kind']> = [
    'Agent', 'Action', 'Human', 'ForEach', 'While', 'Prompt', 'Decision',
    // Waiting steps: never claimed, completed by a signal (External / Enqueue) or a clock (Wait).
    // The dispatcher reaches and settles them through WaitingStepRunner.
    'External', 'Enqueue', 'Wait',
];

/**
 * Reports the node kinds this dispatcher cannot execute, or `null` when the graph is fully runnable.
 *
 * **Why this is a submit-time check and not a validation rule.** `ValidateTaskGraphSpec` is a pure
 * function over the spec: it answers "is this a well-formed graph?", and its answer has to be the
 * same in a browser, a CLI and a server. "Can it run *here*?" is a different question whose answer
 * changes as runners are added, so it belongs to the runtime that owns the runners.
 *
 * **Why refuse rather than persist-and-stall.** Before this existed, `persistTasks` keyed off which
 * configuration field happened to be populated and fell through to "Human task assigned to the
 * submitter" for everything else — so a loop step silently became an approval request nobody asked
 * for and nothing would ever complete. A graph that hangs forever while *looking* like it is waiting
 * on a person is the most expensive failure available here. Refusing at the door instead names the
 * offending step while the workflow is still the author's to edit.
 */
/**
 * Ensures `collectionPath` is populated as a string for generated entity and remote-operation
 * schemas whose types require `collectionPath: string` (encoding inline `items` as `static:<json>`
 * when `collectionPath` is omitted).
 */
export function NormalizeForEachCollectionPath(forEach: ForEachOperation): ForEachOperation & { collectionPath: string } {
    const explicitPath = forEach.collectionPath?.trim();
    return {
        ...forEach,
        collectionPath:
            explicitPath && explicitPath.length > 0
                ? forEach.collectionPath
                : Array.isArray(forEach.items)
                  ? `static:${JSON.stringify(forEach.items)}`
                  : '',
    };
}

/**
 * Store cleanup as real tasks, so row claiming, retry, billing and restart recovery all apply.
 * The dispatcher holds them until all forward work and compensation have settled.
 */
export function MaterializeFinallyActions(spec: TaskGraphSpec): TaskGraphSpec {
    if (!spec.finallyTasks?.length) return spec;
    const { finallyTasks, ...rest } = spec;
    return { ...rest, tasks: [...spec.tasks, ...finallyTasks.map((t) => ({ ...t, isFinallyStep: true }))] };
}

/**
 * Projects a spec node onto the `Task.Configuration` bag.
 *
 * Everything the row cannot hold in a column of its own: the kind-specific settings, the payload
 * mappings, and the execution policy. Returning `null` for an empty result keeps `Configuration`
 * NULL rather than `"{}"`, so "this step has no settings" reads the same in the database as it does
 * in the spec.
 *
 * **The mappings are the point.** They are how a step's result reaches the payload, and every
 * branch condition downstream reads the payload — so a step persisted without them produces a
 * workflow whose conditions all evaluate against nothing. Undefined is falsy, so that failure looks
 * exactly like a branch legitimately not being taken.
 */
export function BuildStepConfiguration(node: TaskGraphSpecNode): TaskStepConfiguration | null {
    const config: TaskStepConfiguration = {};
    if (node.joinMode) config.joinMode = node.joinMode;
    if (node.isFinallyStep) config.isFinallyStep = true;

    const agent = ConfigOf(node, 'Agent');
    if (agent?.message || agent?.templateParameters || agent?.presetName || agent?.subGraph) {
        config.agent = {
            message: agent.message,
            ...(agent.subGraph ? { subGraph: agent.subGraph } : {}),
            templateParameters: agent.templateParameters,
            ...(agent.presetName ? { presetName: agent.presetName } : {}),
        };
    }

    const prompt = ConfigOf(node, 'Prompt');
    if (prompt?.templateParameters) config.prompt = { templateParameters: prompt.templateParameters };

    const forEach = ConfigOf(node, 'ForEach');
    if (forEach) config.forEach = NormalizeForEachCollectionPath(forEach);

    const whileOp = ConfigOf(node, 'While');
    if (whileOp) config.while = whileOp;

    // `expiresInHours` as well as instructions: dropping it here is what would leave the deadline in
    // the spec and out of the row the dispatcher actually reads, so the request would be raised with
    // no ExpiresAt and the author's timeout would silently not exist.
    //
    // `provider` and `providerConfiguration` for the same reason: dropped, a Human step meant for a
    // plugged-in provider silently fell back to the built-in inbox, raised an ask nobody watches, and
    // never reached the provider at all.
    const human = ConfigOf(node, 'Human');
    if (human?.instructions || human?.expiresInHours || human?.provider || human?.providerConfiguration) {
        config.human = {
            instructions: human.instructions,
            expiresInHours: human.expiresInHours,
            ...(human.provider ? { provider: human.provider } : {}),
            ...(human.providerConfiguration ? { providerConfiguration: human.providerConfiguration } : {}),
        };
    }

    const external = ConfigOf(node, 'External');
    if (external) config.external = external;

    const enqueue = ConfigOf(node, 'Enqueue');
    if (enqueue) {
        config.stepKind = 'Enqueue';
        config.enqueue = enqueue;
    }

    // A Wait's moment. Without it the row says "Wait" and nothing else, and the dispatcher can only
    // fail the step — which it does, by name, rather than continue immediately.
    const wait = ConfigOf(node, 'Wait');
    if (wait) config.wait = wait;

    // The questions and state, plus the node's tempId: conditions name a decision by the tempId it
    // was submitted under (`decisions.<tempId>.<question>`), and the row keeps no other copy of it.
    const decision = ConfigOf(node, 'Decision');
    if (decision) config.decision = { ...decision, nodeId: node.tempId };

    // Mappings live on the Action arm of the spec, but they are not action-specific: a loop step
    // carries them too, which is how its per-iteration inputs and results are wired.
    const action = ConfigOf(node, 'Action');
    const inputMapping = action?.inputMapping;
    const outputMapping = action?.outputMapping;
    if (inputMapping) config.inputMapping = inputMapping;
    if (outputMapping) config.outputMapping = outputMapping;
    // Every setting the spec's compensation names travels, `retryCount` and the `compensationInputMapping`
    // alias included (folded into `inputMapping`): dropping them made a spec's retry and mapping vanish.
    const compensation = CompensationFromSpec(action?.compensation);
    if (compensation) config.compensation = compensation;

    if (node.policy) {
        config.policy = { ...node.policy };
    }

    // The author's own arrangement, carried through so a hand-drawn workflow runs — and appears in
    // run history — in the shape they drew. Dropping it (as this did) meant a workflow someone had
    // laid out carefully came back as a machine-arranged graph the first time they watched it run.
    // Only authored geometry is stored: a graph with none has its layout derived at render time, and
    // persisting a derived layout would freeze one rendering of a graph that can still change.
    if (node.layout && Object.keys(node.layout).length > 0) {
        config.layout = {
            x: node.layout.x,
            y: node.layout.y,
            width: node.layout.width,
            height: node.layout.height,
        };
    }

    return Object.keys(config).length > 0 ? config : null;
}

/** Internal alias so the persistence path reads as a step, not as a projection. */
const buildStepConfiguration = BuildStepConfiguration;

/**
 * The loop definition on a node, whichever loop kind it is.
 *
 * ForEach and While differ in how they decide to iterate, not in what they repeat, so everything
 * downstream of that decision — body resolution, name collection, persistence — treats them alike.
 */
export function LoopOperationOf(node: TaskGraphSpecNode): ForEachOperation | WhileOperation | null {
    return ConfigOf(node, 'ForEach') ?? ConfigOf(node, 'While') ?? null;
}

/** Every agent name a node references, including the sub-agent a loop repeats. */
function agentNamesIn(node: TaskGraphSpecNode): string[] {
    const names = [ConfigOf(node, 'Agent')?.agentName, LoopOperationOf(node)?.subAgent?.name];
    return names.filter((n): n is string => !!n);
}

/** Every prompt name a node references, including the prompt a loop repeats and a Decision's prompt. */
function promptNamesIn(node: TaskGraphSpecNode): string[] {
    const names = [ConfigOf(node, 'Prompt')?.promptName, LoopOperationOf(node)?.prompt?.name, DecisionPromptNameOf(node)];
    return names.filter((n): n is string => !!n);
}

/**
 * The decision prompt a Decision node runs on — its own `promptName`, or `Default Decision`, the
 * prompt agent decisions use. `null` for any other kind.
 */
export function DecisionPromptNameOf(node: TaskGraphSpecNode): string | null {
    const decision = ConfigOf(node, 'Decision');
    if (!decision) return null;
    return decision.promptName?.trim() || AgentDecisionService.DEFAULT_PROMPT_NAME;
}

/** The distinct non-blank IDs in `values`, compared as UUIDs, in first-seen order. */
function uniqueIDs(values: readonly string[]): string[] {
    const seen = new UUIDSet();
    const out: string[] = [];
    for (const value of values) {
        if (!value || seen.Has(value)) continue;
        seen.Add(value);
        out.push(value);
    }
    return out;
}

/** Every action name a node references, including the action(s) a loop repeats and any named compensation action. */
function actionNamesIn(node: TaskGraphSpecNode): string[] {
    const loopOp = LoopOperationOf(node);
    const actionCfg = ConfigOf(node, 'Action');
    const names = [
        actionCfg?.actionName,
        actionCfg?.compensation?.compensationActionName,
        loopOp?.action?.name,
        ...(loopOp?.steps?.map((s) => s.name) ?? []),
    ];
    return names.filter((n): n is string => !!n);
}

/**
 * The transaction capability of a provider, when it has one.
 *
 * `IMetadataProvider` does not declare transaction support — a browser provider genuinely has none —
 * so this narrows by CAPABILITY rather than asserting a type the interface does not promise. A
 * provider without it returns undefined and `RunInEntityTransaction` runs the work directly, which
 * is the honest degradation: server submissions get atomicity, and a client submission behaves
 * exactly as it did before rather than failing at a call site that claimed something untrue.
 */
function asTransactionCapable(provider: IMetadataProvider): TransactionCapableProvider | undefined {
    const candidate = provider as unknown as TransactionCapableProvider;
    return candidate.SupportsEntityTransactions === true && typeof candidate.BeginEntityTransaction === 'function'
        ? candidate
        : undefined;
}

/** The slice of a provider `RunInEntityTransaction` needs. */
type TransactionCapableProvider = {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?(): Promise<EntityTransactionScope>;
};

type PostCommitCapableProvider = IMetadataProvider & {
    RunAfterCommit(task: () => Promise<void> | void, description?: string): void;
};

function hasRunAfterCommit(provider: IMetadataProvider): provider is PostCommitCapableProvider {
    return 'RunAfterCommit' in provider && typeof provider.RunAfterCommit === 'function';
}

export function FindUnrunnableKinds(spec: TaskGraphSpec): string | null {
    const offenders = spec.tasks.filter((t) => !DISPATCHABLE_KINDS.includes(t.kind));
    if (offenders.length === 0) return null;

    const detail = offenders.map((t) => `"${t.name}" (${t.kind})`).join(', ');
    return (
        `"${spec.workflowName}" cannot be run: ${detail}. ` +
        `The dispatcher runs ${DISPATCHABLE_KINDS.join(', ')} steps; this server does not know the ` +
        `kind named, which usually means it was authored for a newer version. Replace the step, or ` +
        `update this server.`
    );
}

/**
 * Cross-user assignment is opt-in per provider and per step. Preserve the safe default for callers
 * validating a graph without a trusted server-side context.
 */
export async function AuthorizeHumanAssignments(spec: TaskGraphSpec, context: TaskGraphSubmitContext): Promise<string | null> {
    const authorized = new Set<string>();
    for (const node of spec.tasks) {
        const human = ConfigOf(node, 'Human');
        if (!human?.assignToUserID || UUIDsEqual(human.assignToUserID, context.ContextUser.ID)) continue;
        const authority = ResolveHumanReviewAuthority(human.provider);
        if (!authority) continue;
        try {
            if (await authority.CanAssign({
                Provider: context.Provider, ContextUser: context.ContextUser,
                AgentRunID: AssignmentRun(context), AssignedUserID: human.assignToUserID,
            }) === true) authorized.add(node.tempId);
        } catch {
            return 'Could not verify the requested Human assignment.';
        }
    }
    return FindCrossUserAssignments(spec, context.ContextUser.ID, authorized);
}

export function FindCrossUserAssignments(spec: TaskGraphSpec, submitterUserID: string, authorized?: ReadonlySet<string>): string | null {
    const offenders = spec.tasks.filter((t) => {
        const assignTo = ConfigOf(t, 'Human')?.assignToUserID;
        return !!assignTo && !UUIDsEqual(assignTo, submitterUserID) && !authorized?.has(t.tempId);
    });
    if (offenders.length === 0) return null;

    const detail = offenders.map((t) => `"${t.name}"`).join(', ');
    return (
        `"${spec.workflowName}" was not started: ${detail} asks a person other than whoever runs the ` +
        `workflow. Assigning a step to someone else is not available yet (#3524) — a workflow can ` +
        `only ask the person who started it. Remove assignToUserID from those steps.`
    );
}

/**
 * The spec with every Human step that names no provider given `defaultKey`, or the spec unchanged when
 * there is no default. A step that names a provider, the built-in `'AgentRequest'` included, keeps it.
 * Pure; `Submit` passes `HumanTaskProviderDefaults.Instance.EffectiveKey`.
 */
export function ApplyDefaultHumanTaskProvider(spec: TaskGraphSpec, defaultKey: string | null): TaskGraphSpec {
    if (!defaultKey) return spec;
    let changed = false;
    const tasks = spec.tasks.map((node) => {
        if (node.kind !== 'Human') return node;
        const human = ConfigOf(node, 'Human') ?? {};
        const provider = ResolveHumanStepProvider(human.provider, defaultKey);
        if (provider === human.provider) return node;
        changed = true;
        return { ...node, configuration: { ...human, provider } };
    });
    return changed ? { ...spec, tasks } : spec;
}

/**
 * Names the Human steps whose `provider` is not registered on this server, or `null` when all are.
 *
 * Asked of the SUBMITTING host, which in every MJ deployment loads the same server packages as the
 * dispatching one. The dispatcher re-checks when it reaches the step, so a host that differs still
 * fails the step with the provider's name rather than waiting forever.
 */
export function FindUnregisteredHumanTaskProviders(spec: TaskGraphSpec): string | null {
    const missing = new Map<string, string[]>();
    for (const node of spec.tasks) {
        const key = ConfigOf(node, 'Human')?.provider?.trim();
        if (!key || IsDefaultHumanTaskProvider(key)) continue;
        if (IsHumanTaskProviderRegistered(key)) continue;
        missing.set(key, [...(missing.get(key) ?? []), `"${node.name}"`]);
    }
    if (missing.size === 0) return null;
    const detail = [...missing.entries()].map(([key, steps]) => `${steps.join(', ')} → "${key}"`).join('; ');
    return (
        `"${spec.workflowName}" was not started: these Human steps name a provider no package on this server ` +
        `registers: ${detail}. Load the package that registers it, or remove "provider" to use the built-in inbox.`
    );
}

/**
 * The correlation key an External step can be stamped with AT SUBMIT: a literal key. A payload path
 * is resolved only when the step is reached, so it returns `null` here.
 *
 * Stamping a literal key up front is what lets a signal that arrives before the step is reached find
 * it — and be held on it — rather than missing it because the key column was still empty.
 */
export function SubmitTimeCorrelationKey(node: TaskGraphSpecNode): string | null {
    const key = ConfigOf(node, 'External')?.correlationKey?.trim();
    return key && !key.startsWith('payload.') ? key : null;
}

/**
 * Why a task cannot be retried, or `null` when it can.
 *
 * A `Failed` task can. So can a `Complete` Decision step that is holding an answer — one below its
 * question's `minConfidence`, or missing — because the edges that read it hold until it is asked
 * again. Anything else ran to a usable end, or has not ended.
 *
 * `editedInput` is the input the retry would run on, as JSON. A held Decision refuses one it could
 * not read: that input would fail the step before it is asked, and a failed step keeps none of the
 * answers the graph has already acted on.
 */
export function RetryRefusal(task: DecisionTaskRow, editedInput?: string): string | null {
    if (task.Status === 'Failed') return null;
    if (Object.keys(HeldDecisionAnswers(task)).length > 0) {
        return editedInput === undefined || isNameValueJson(editedInput)
            ? null
            : 'its edited input is not a JSON object of named values, which would fail a Decision step and lose the answers it keeps';
    }
    if (task.StepType === 'Decision' && task.Status === 'Complete') {
        return 'it is a Decision step whose answers are all usable, so nothing is waiting on it to be asked again';
    }
    return `status is ${task.Status}, expected Failed, or a completed Decision step holding an answer below its minConfidence`;
}

/** True when `json` is an input a step can run on: empty, or a JSON object of named values. */
function isNameValueJson(json: string): boolean {
    if (!json) return true;
    try {
        const parsed: unknown = JSON.parse(json);
        return parsed === null || (typeof parsed === 'object' && !Array.isArray(parsed));
    } catch {
        return false;
    }
}

/** The fields {@link PrepareTaskForRetry} resets. `MJTaskEntity` satisfies it as-is. */
export type RetryableTask = Pick<
    MJTaskEntity,
    'Status' | 'StepType' | 'ErrorMessage' | 'StartedAt' | 'CompletedAt' | 'PercentComplete' | 'ClaimedBy' | 'ClaimExpiresAt' | 'OutputPayload'
    | 'AttemptCount' | 'NextAttemptAt'
>;

/**
 * Puts a task back to `Pending` with nothing left from the run being retried.
 *
 * A Decision step retried from `Complete` keeps its output, because that output holds the usable
 * answers it already gave, and the graph has already acted on them: the retry asks only the
 * questions it is holding and keeps the rest (`KeptDecisionAnswers`). A failed Decision has no
 * answers to keep, so its output is cleared: whatever is there is its input passed through, and a
 * `decisions` entry in it must not be read back as the step's own. Other steps keep their output,
 * as a failed step always has.
 */
export function PrepareTaskForRetry(task: RetryableTask): void {
    if (task.StepType === 'Decision' && task.Status !== 'Complete') task.OutputPayload = null;
    task.Status = 'Pending';
    task.ErrorMessage = null;
    task.StartedAt = null;
    task.CompletedAt = null;
    task.PercentComplete = 0;
    // Clear any stale claim so the task is immediately claimable.
    task.ClaimedBy = null;
    task.ClaimExpiresAt = null;
    // A person retrying a step starts its retry budget over, and does not wait out a backoff the
    // dispatcher scheduled before they stepped in.
    task.AttemptCount = 0;
    task.NextAttemptAt = null;
}

export class TaskGraphService {
    /**
     * Guarded single-statement writes, shared with the dispatcher.
     *
     * The instance id is descriptive only — this service never CLAIMS anything, it only issues
     * guarded transitions whose predicates are about the row's own status rather than about who
     * holds it.
     */
    private readonly claims = new TaskClaimStore('task-graph-service', 0);

    /**
     * Resolves the server's System User for internal engine writes to `MJ: Task Types`, `MJ: Tasks`,
     * and `MJ: Task Dependencies` — entities that non-Owner `UI` users deliberately hold read-only
     * permissions on because workflows are persisted exclusively through this service (never via
     * direct client CRUD). Falls back to `context.ContextUser` when no `UserCache` is loaded (e.g.
     * isolated unit tests).
     *
     * Caller authorization (`resolveAgents`, `resolveActions`, `resolvePrompts`,
     * `FindCrossUserAssignments`, `AuthorizeGraphControl`) and row attribution
     * (`submittedByUserID`, `Human` step `UserID`, `SecurityEnvelope`) ALWAYS remain bound to
     * `context.ContextUser`.
     */
    private servicePersistenceUser(context: TaskGraphSubmitContext): UserInfo {
        const store = GetGlobalObjectStore() as {
            ___SINGLETON__UserCache?: { GetSystemUser?: () => UserInfo | undefined };
        } | null;
        return store?.___SINGLETON__UserCache?.GetSystemUser?.() ?? context.ContextUser;
    }

    /**
     * Saves a row of a graph inside {@link TASK_GRAPH_RUNTIME_SECURITY_OPERATION}, bound to the
     * persistence user that owns `row`: a workflow, its steps and its edges are written only by
     * this service and the dispatcher (`MJTaskEntityServer`, `MJTaskDependencyEntityServer`), so a
     * graph is created and changed through the service, never by an ordinary save.
     */
    private saveAsService(row: { Save(): Promise<boolean> }, entityName: 'MJ: Tasks' | 'MJ: Task Dependencies', context: TaskGraphSubmitContext): Promise<boolean> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: [entityName], userId: this.servicePersistenceUser(context).ID },
            () => row.Save(),
        );
    }

    /**
     * Validates and persists a task graph, returning as soon as it is durable.
     *
     * Deliberately does NOT start execution: the dispatcher discovers `Pending` work by polling
     * claimable tasks, so submission and execution are decoupled even within a single process.
     * A submitted graph therefore survives the submitting request, the submitting agent run, and
     * the submitting server — which is the entire point of Task rows over in-run state (D8).
     */
    public async Submit(submitted: TaskGraphSpec, requestedContext: TaskGraphSubmitContext): Promise<TaskGraphSubmitResult> {
        // 0-0. Validate the incoming security envelope BEFORE merging caller API-key or tenant scope.
        //      `MergeTaskSecurityEnvelopes` projects known v1 fields onto a fresh v1 object, so merging
        //      first would silently coerce an unsupported version (e.g. Version: 2) into v1 and drop
        //      unrecognized constraints (M6).
        const incomingEnvelopeRefusal = this.envelopeRefusal(requestedContext.SecurityEnvelope);
        if (incomingEnvelopeRefusal) {
            LogError(`[TaskGraphService] "${submitted.workflowName}" was not started: ${incomingEnvelopeRefusal}`);
            return { Success: false, ErrorMessage: incomingEnvelopeRefusal };
        }
        // 0-a. The submitter's request-level API-key scope rides in the security envelope. It lives only
        //      on the request's `UserInfo` clone; the dispatcher later resolves the submitter from its ID
        //      alone, so without this every node would run with the user's FULL access. Fail closed:
        //      a scope that cannot be carried refuses the graph instead of running it unscoped.
        const scoped = EnvelopeWithCallerAPIKeyScope(requestedContext.SecurityEnvelope, requestedContext.ContextUser);
        if ('Refusal' in scoped) {
            LogError(`[TaskGraphService] "${submitted.workflowName}" was not started: ${scoped.Refusal}`);
            return { Success: false, ErrorMessage: scoped.Refusal };
        }
        // 0-b. Carry the submitting user's request-level TenantContext into the persisted envelope so
        //      durable execution (including After* entity actions) restores tenant isolation rather than
        //      running against an unscoped UserCache instance.
        const tenantScoped = EnvelopeWithCallerTenantContext(scoped.Envelope, requestedContext.ContextUser);
        if ('Refusal' in tenantScoped) {
            LogError(`[TaskGraphService] "${submitted.workflowName}" was not started: ${tenantScoped.Refusal}`);
            return { Success: false, ErrorMessage: tenantScoped.Refusal };
        }
        const context: TaskGraphSubmitContext = tenantScoped.Envelope === requestedContext.SecurityEnvelope
            ? requestedContext
            : { ...requestedContext, SecurityEnvelope: tenantScoped.Envelope };
        // 0. The install's default human-task provider, stamped onto every Human step that names none.
        //    Stamped here, once, rather than looked up when the step is reached: the row then records
        //    which provider was used, and a later change to the setting does not reroute a run in flight.
        const authored = ApplyDefaultHumanTaskProvider(submitted, HumanTaskProviderDefaults.Instance.EffectiveKey);
        // 1. Structural validation. Server-side is the source of truth even when a producer already
        //    validated client-side — the same function runs in both places, so they cannot disagree.
        const validation = ValidateTaskGraphSpec(authored);
        const spec = MaterializeFinallyActions(authored);
        if (!validation.Valid) {
            const message = `Task graph "${spec.workflowName}" is invalid:\n${FormatValidationErrors(validation.Errors)}`;
            LogError(`[TaskGraphService] ${message}`);
            return { Success: false, ErrorMessage: message };
        }

        // 1b. Representability. Validation asks "is this a well-formed graph?"; this asks "can THIS
        //     dispatcher run it?" — a different question, and one the pure validator has no business
        //     answering, since capability is a property of the runtime, not of the spec.
        const unrunnable = this.findUnrunnableKinds(spec);
        if (unrunnable) {
            LogError(`[TaskGraphService] ${unrunnable}`);
            return { Success: false, ErrorMessage: unrunnable };
        }

        // Check each explicit cross-user assignment before persisting any steps.
        const misassigned = await AuthorizeHumanAssignments(spec, context);
        if (misassigned) {
            LogError(`[TaskGraphService] ${misassigned}`);
            return { Success: false, ErrorMessage: misassigned };
        }

        // 1b-iii. Human-task providers. A Human step handed to a provider nobody registered on this
        //         server would be reached, fail, and stop the workflow mid-run; refused here instead,
        //         by name, while the graph is still the author's to fix.
        const unregistered = FindUnregisteredHumanTaskProviders(spec);
        if (unregistered) {
            LogError(`[TaskGraphService] ${unregistered}`);
            return { Success: false, ErrorMessage: unregistered };
        }

        // 1c. Chain depth. A flow that dispatches a graph containing itself recurses without bound,
        //     and each hop costs real money and real rows before anyone notices. The cap is checked
        //     HERE rather than at execution because refusing to write the graph is the only point at
        //     which nothing has happened yet.
        const depth = context.ReinvokeDepth ?? 0;
        if (depth >= GetMaxReinvokeDepth()) {
            const message =
                `"${spec.workflowName}" was not started: it is ${depth} levels deep in a chain of ` +
                `workflows starting workflows, which is the limit. A workflow that reaches this is ` +
                `almost always calling itself, directly or through another one.`;
            LogError(`[TaskGraphService] ${message}`);
            return { Success: false, ErrorMessage: message };
        }

        // 1d. The security envelope must read back as the one written, or every node would be refused
        //     after the graph is already persisted. Refused here, before anything is written.
        const envelopeRefusal = this.envelopeRefusal(context.SecurityEnvelope);
        if (envelopeRefusal) {
            LogError(`[TaskGraphService] "${spec.workflowName}" was not started: ${envelopeRefusal}`);
            return { Success: false, ErrorMessage: envelopeRefusal };
        }

        try {
            // 2. Resolve every agent, action, and prompt in parallel BEFORE writing anything. An
            //    unresolvable name is a hard error, not a skipped node: silently dropping a task
            //    executes the graph with holes where the caller's work should have been.
            const [agentIDsByName, actionIDsByName, promptIDsByName] = await Promise.all([
                this.resolveAgents(spec, context),
                this.resolveActions(spec, context),
                this.resolvePrompts(spec, context),
            ]);
            if (!agentIDsByName.Success) {
                return { Success: false, ErrorMessage: agentIDsByName.ErrorMessage };
            }
            const presetCheck = this.validateAgentPresets(spec, agentIDsByName.Map!);
            if (!presetCheck.Success) {
                return { Success: false, ErrorMessage: presetCheck.ErrorMessage };
            }
            if (!actionIDsByName.Success) {
                return { Success: false, ErrorMessage: actionIDsByName.ErrorMessage };
            }
            if (!promptIDsByName.Success) {
                return { Success: false, ErrorMessage: promptIDsByName.ErrorMessage };
            }
            const compensationCheck = await this.validateCompensationActionIDs(spec, context);
            if (!compensationCheck.Success) {
                LogError(`[TaskGraphService] ${compensationCheck.ErrorMessage}`);
                return { Success: false, ErrorMessage: compensationCheck.ErrorMessage };
            }
            const authorizationCheck = await this.authorizeActions(spec, actionIDsByName.Map!, context);
            if (!authorizationCheck.Success) {
                LogError(`[TaskGraphService] ${authorizationCheck.ErrorMessage}`);
                return { Success: false, ErrorMessage: authorizationCheck.ErrorMessage };
            }

            const taskTypeID = await this.ensureTaskType(context);
            const dispatchMode: TaskGraphDispatchMode = context.Dispatch ?? spec.dispatch ?? 'Inline';
            if (dispatchMode === 'Queue') {
                return this.submitQueuedGraph(spec, taskTypeID, context);
            }

            // 3. Persist — ALL of it, or none of it.
            //
            // ── The whole graph becomes visible together, or not at all ─────────────────────────
            // The dispatcher discovers work by polling for child tasks in 'Pending'. Writing the
            // children first and their dependencies afterwards leaves a window — milliseconds, but
            // real — in which every task exists with NO prerequisites recorded yet. A poll landing
            // there sees a graph of independent tasks and claims all of them at once.
            //
            // Observed, not theorised: in graph C08B36E3 the dependency gating `Research: focused`
            // was written at 00:00:59.653 and that task STARTED at 00:00:59.647 — six milliseconds
            // before the edge that was supposed to hold it back existed. `Close out: approved` ran
            // in the same wave as the research steps, before the draft it was meant to judge had
            // been written. The graph then reported Complete, having executed in an order its author
            // never drew.
            //
            // A transaction is the whole fix: the dispatcher cannot observe a half-built graph
            // because a half-built graph is never visible. `RunInEntityTransaction` degrades to
            // running the work as-is on a provider that cannot transact, which is the correct
            // fallback rather than a silent failure.
            //
            // The PARENT is inside it too. Written outside, a failure while persisting children or
            // edges would roll those back and leave a childless parent durably in 'Pending' — which
            // never settles (the rollup deliberately skips a graph with no nodes) and never dies, so
            // the active-graph scan picks it up on every poll forever: permanent debris plus a
            // permanent tick of wasted work for each failed submit. Ordering inside the transaction
            // is unchanged, because edges only ever reference child IDs.
            const { parentTaskID, taskIDMap } = await RunInEntityTransaction(
                asTransactionCapable(context.Provider),
                async () => {
                    // Parent first so children have a ParentID, then children, then edges — edges
                    // last because they reference two child IDs that must both exist.
                    const parentID = await this.persistParent(spec, taskTypeID, context);
                    const map = await this.persistChildren(
                        spec, parentID, taskTypeID, agentIDsByName.Map!, actionIDsByName.Map!, promptIDsByName.Map!, context,
                    );
                    await this.persistDependencies(spec, map, context);
                    // Remembered breakpoints arrive as stable step IDs; seed them now that task IDs exist (#3798).
                    const breakpoints = MapBreakpointStepIDs(context.Debug?.breakpointStepIDs, map);
                    if (breakpoints.length > 0) {
                        await this.seedBreakpoints(parentID, breakpoints, context);
                    }
                    return { parentTaskID: parentID, taskIDMap: map };
                },
            );

            LogStatus(
                `[TaskGraphService] Submitted "${spec.workflowName}": parent ${parentTaskID}, ${taskIDMap.size} task(s). ` +
                `Awaiting dispatcher pickup.`,
            );
            if (hasRunAfterCommit(context.Provider)) {
                context.Provider.RunAfterCommit(
                    () => { KickTaskGraphDispatchers(); },
                    `TaskGraphService.Submit kick (${parentTaskID})`,
                );
            } else {
                KickTaskGraphDispatchers();
            }
            return { Success: true, ParentTaskID: parentTaskID, TaskIDMap: taskIDMap, Dispatch: 'Inline' };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[TaskGraphService] Submit failed for "${spec.workflowName}": ${message}`);
            return { Success: false, ErrorMessage: message };
        }
    }

    /**
     * Submits a validated graph for asynchronous WorkQueue execution (`Dispatch === 'Queue'`).
     * Persists only the parent `Pending` task row with serialized `queuedSubmission` metadata and a
     * `Pending` durable caller notification so inline dispatchers never pick it up prematurely.
     */
    private async submitQueuedGraph(
        spec: TaskGraphSpec,
        taskTypeID: string,
        context: TaskGraphSubmitContext,
    ): Promise<TaskGraphSubmitResult> {
        const limits = LimitsConfigResolver.Resolve({
            AgentOrWorkflowMetadata: context.LimitsOverride ?? spec.limitsOverride,
        }).Limits;
        const topic = context.QueueTopic?.trim() || spec.queueTopic?.trim() || limits.TaskGraphQueue.GraphDispatchTopicName;
        const isolation = context.Isolation ?? spec.isolation ?? limits.Isolation.DefaultIsolation;
        const submittedAt = new Date().toISOString();

        const parentID = await RunInEntityTransaction(
            asTransactionCapable(context.Provider),
            async () => this.persistQueuedParent(spec, taskTypeID, topic, isolation, submittedAt, context),
        );

        const envelope: TaskGraphQueuedRunEnvelope = {
            Kind: 'TaskGraph.RunGraph',
            ParentTaskID: parentID,
            WorkflowName: spec.workflowName,
            Isolation: isolation,
            Topic: topic,
            DispatchMode: 'Queue',
            SubmittedAt: submittedAt,
            CorrelationId: parentID,
        };

        try {
            const pubResults = await TaskGraphQueueRegistry.Instance.PublishWithRetry(
                [
                    {
                        Topic: topic,
                        HandlerKey: 'TaskGraph.RunGraph',
                        Payload: envelope,
                        CorrelationId: parentID,
                        IdempotencyKey: parentID,
                        SubjectType: 'MJ: Tasks',
                        SubjectId: parentID,
                        MaxAttempts: Math.max(1, limits.TaskGraphQueue.MaxEnqueueRedeliveryAttempts + 1),
                    },
                ],
                context.ContextUser,
                context.Provider,
            );
            const messageID = pubResults[0]?.WorkItemId;
            return {
                Success: true,
                ParentTaskID: parentID,
                Dispatch: 'Queue',
                QueueMessageID: messageID,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await TaskGraphCallerNotificationService.Instance.RecordTerminalNotification({
                ParentTaskID: parentID,
                WorkflowName: spec.workflowName,
                TerminalOutcome: 'Failed',
                ErrorMessage: `Queue publish failed: ${msg}`,
                Provider: context.Provider,
                ContextUser: context.ContextUser,
            });
            return { Success: false, ParentTaskID: parentID, Dispatch: 'Queue', ErrorMessage: msg };
        }
    }

    private isTerminalParentStatus(status: string | null | undefined): boolean {
        if (!status) return false;
        return status === 'Skipped' || TERMINAL_PARENT_STATUSES.includes(status as TerminalParentStatus);
    }

    private canUseGuardedClaimStore(provider: IMetadataProvider): boolean {
        const candidate = provider as unknown as Partial<DatabaseProviderBase>;
        return typeof candidate.ExecuteSQL === 'function' && Boolean(candidate.Dialect);
    }

    private async transitionQueuedParentToInProgress(
        freshParent: MJTaskEntity,
        effectiveContext: TaskGraphSubmitContext,
        serviceUser: UserInfo,
    ): Promise<boolean> {
        if (this.canUseGuardedClaimStore(effectiveContext.Provider)) {
            return this.claims.TryUpdateParentProgress(
                effectiveContext.Provider,
                freshParent.ID,
                'In Progress',
                0,
                serviceUser,
            );
        }
        if (this.isTerminalParentStatus(freshParent.Status)) {
            return false;
        }
        if (freshParent.Status === 'Pending') {
            freshParent.Status = 'In Progress';
            return this.saveAsService(freshParent, 'MJ: Tasks', effectiveContext);
        }
        return true;
    }

    /**
     * Idempotently materializes child tasks and dependency edges for a queued graph parent when picked
     * up by a queue worker, preserving workflow `Isolation` and parent metadata.
     */
    public async MaterializeQueuedGraph(
        parentTaskID: string,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; AlreadyMaterialized?: boolean; Isolation?: TaskGraphIsolationLevel; ErrorMessage?: string }> {
        const serviceUser = this.servicePersistenceUser(context);
        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', serviceUser);
        if (!(await parent.Load(parentTaskID))) {
            return { Success: false, ErrorMessage: `Queued parent task '${parentTaskID}' not found.` };
        }
        const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
        const isolation = meta.isolation ?? LimitsConfigResolver.Resolve().Limits.Isolation.DefaultIsolation;

        if (this.isTerminalParentStatus(parent.Status)) {
            return {
                Success: false,
                AlreadyMaterialized: false,
                Isolation: isolation,
                ErrorMessage: `Queued parent task '${parentTaskID}' is already terminal ('${parent.Status}') and cannot be materialized.`,
            };
        }

        const existingChildren = await this.loadChildren(parentTaskID, context, serviceUser);
        if (existingChildren.length > 0) {
            return { Success: true, AlreadyMaterialized: true, Isolation: isolation };
        }

        const snapshot = readQueuedSubmissionSnapshot(parent.Configuration);
        if (!snapshot) {
            return { Success: false, ErrorMessage: `Parent task '${parentTaskID}' has no queuedSubmission configuration.` };
        }

        const effectiveContext: TaskGraphSubmitContext = {
            ...context,
            EnvironmentID: snapshot.EnvironmentID || context.EnvironmentID,
            ConversationDetailID: snapshot.ConversationDetailID ?? context.ConversationDetailID,
            AgentRunID: snapshot.AgentRunID ?? context.AgentRunID,
            AgentID: snapshot.AgentID ?? context.AgentID,
            RoutineID: snapshot.RoutineID ?? context.RoutineID,
            ReinvokeDepth: snapshot.ReinvokeDepth,
            Isolation: meta.isolation ?? snapshot.Isolation,
        };

        const [agentIDsByName, actionIDsByName, promptIDsByName] = await Promise.all([
            this.resolveAgents(snapshot.Spec, effectiveContext),
            this.resolveActions(snapshot.Spec, effectiveContext),
            this.resolvePrompts(snapshot.Spec, effectiveContext),
        ]);
        if (!agentIDsByName.Success) return { Success: false, ErrorMessage: agentIDsByName.ErrorMessage };
        if (!actionIDsByName.Success) return { Success: false, ErrorMessage: actionIDsByName.ErrorMessage };
        if (!promptIDsByName.Success) return { Success: false, ErrorMessage: promptIDsByName.ErrorMessage };

        const taskTypeID = await this.ensureTaskType(effectiveContext);
        let outcome: { Success: boolean; AlreadyMaterialized?: boolean; Isolation?: TaskGraphIsolationLevel; ErrorMessage?: string } = {
            Success: true,
            AlreadyMaterialized: false,
            Isolation: isolation,
        };
        let shouldKick = false;

        await RunUnderEnrollmentLock(
            effectiveContext.Provider,
            serviceUser,
            TaskGraphParentLockResource(parentTaskID),
            async (lock) => {
                const runMaterialize = async (): Promise<void> => {
                    const freshParent = await effectiveContext.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', serviceUser);
                    if (!(await freshParent.Load(parentTaskID))) {
                        outcome = { Success: false, ErrorMessage: `Queued parent task '${parentTaskID}' not found.` };
                        return;
                    }
                    if (this.isTerminalParentStatus(freshParent.Status)) {
                        outcome = {
                            Success: false,
                            AlreadyMaterialized: false,
                            Isolation: isolation,
                            ErrorMessage: `Queued parent task '${parentTaskID}' is already terminal ('${freshParent.Status}') and cannot be materialized.`,
                        };
                        return;
                    }
                    const refreshedChildren = await this.loadChildren(parentTaskID, effectiveContext, serviceUser);
                    if (refreshedChildren.length > 0) {
                        outcome = { Success: true, AlreadyMaterialized: true, Isolation: isolation };
                        return;
                    }
                    if (freshParent.Status === 'Pending') {
                        const transitioned = await this.transitionQueuedParentToInProgress(
                            freshParent,
                            effectiveContext,
                            serviceUser,
                        );
                        if (!transitioned) {
                            outcome = {
                                Success: false,
                                AlreadyMaterialized: false,
                                Isolation: isolation,
                                ErrorMessage: `Queued parent task '${parentTaskID}' could not transition to 'In Progress' (already terminal or cancelled).`,
                            };
                            return;
                        }
                    }
                    const map = await this.persistChildren(
                        snapshot.Spec,
                        parentTaskID,
                        taskTypeID,
                        agentIDsByName.Map!,
                        actionIDsByName.Map!,
                        promptIDsByName.Map!,
                        effectiveContext,
                    );
                    await this.persistDependencies(snapshot.Spec, map, effectiveContext);
                    shouldKick = true;
                };

                if (lock.Transactional) {
                    await runMaterialize();
                } else {
                    await RunInEntityTransaction(asTransactionCapable(effectiveContext.Provider), runMaterialize);
                }
            },
        );
        if (shouldKick) {
            KickTaskGraphDispatchers();
        }
        return outcome;
    }

    /**
     * Cancels a graph, everything in it that has not already settled, and everything it started.
     *
     * Cancels children first: a parent marked `Cancelled` while children are still `Pending` would
     * leave the dispatcher free to pick those children up, which is the opposite of what the caller
     * asked for.
     *
     * **The verdict is the outcome, not the attempt** (R2-9). This returned `true` unconditionally
     * while logging each child that failed to cancel — so one failed save left that child `Pending`,
     * told the caller cancellation had succeeded, and let the dispatcher run the child afterwards.
     * The graph could then settle `Complete` and ANNOUNCE ITS COMPLETION into the conversation of a
     * workflow the user had cancelled. A partial cancel now says so and names what survived; the
     * graph stays active, so retrying is meaningful rather than cosmetic.
     */
    public async Cancel(parentTaskID: string, context: TaskGraphSubmitContext): Promise<TaskGraphCancelResult> {
        if (!IsValidUUID(parentTaskID)) {
            return { Success: false, Cancelled: false, UncancelledTaskNames: [], ErrorMessage: 'The workflow run ID is not a valid UUID.' };
        }
        const result = await this.cancelWithDepth(parentTaskID, context, 0, new Set());
        // The cancel writes by stored procedure, which raises no entity event: kick so a dispatcher
        // resting this graph reads it now instead of when its idle back-off ends.
        if (result.Success) KickTaskGraphDispatchers();
        return result;
    }

    /**
     * `Cancel`, carrying the recursion state the public entry point does not expose.
     *
     * **The depth cap was dead code** (R3-10): `Cancel` passed a literal 0, and the recursion
     * re-entered through `this.Cancel`, which restarted at 0 — so the check could never fire and
     * the "bounded by the reinvoke depth cap" promise was false. A hand-edited `AgentRunID` cycle
     * recursed to stack overflow mid-cancel.
     *
     * The visited set is cheap armour on top: the cap bounds how DEEP a legitimate chain goes, and
     * a cycle is not deep, it is circular. Arithmetic alone would eventually stop it; a visited set
     * stops it immediately and covers linkage shapes the arithmetic does not anticipate.
     */
    private async cancelWithDepth(
        parentTaskID: string,
        context: TaskGraphSubmitContext,
        depth: number,
        visited: Set<string>,
    ): Promise<TaskGraphCancelResult> {
        if (visited.has(parentTaskID)) {
            return { Success: true, Cancelled: true, UncancelledTaskNames: [] };
        }
        visited.add(parentTaskID);
        try {
            let children = await this.loadChildren(parentTaskID, context);
            if (children.length === 0) {
                const serviceUser = this.servicePersistenceUser(context);
                let handledEmpty = false;
                await RunUnderEnrollmentLock(
                    context.Provider,
                    serviceUser,
                    TaskGraphParentLockResource(parentTaskID),
                    async () => {
                        children = await this.loadChildren(parentTaskID, context);
                        if (children.length > 0) {
                            return;
                        }
                        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', serviceUser);
                        if (await parent.Load(parentTaskID)) {
                            if (parent.Status === 'Pending' || parent.Status === 'In Progress') {
                                await TaskGraphCallerNotificationService.Instance.RecordTerminalNotification({
                                    ParentTaskID: parentTaskID,
                                    WorkflowName: parent.Name,
                                    TerminalOutcome: 'Cancelled',
                                    Provider: context.Provider,
                                    ContextUser: context.ContextUser,
                                });
                            }
                        }
                        handledEmpty = true;
                    },
                );
                if (handledEmpty) {
                    return { Success: true, Cancelled: true, UncancelledTaskNames: [] };
                }
            }
            const uncancelled: string[] = [];
            const settledMeanwhile: string[] = [];
            for (const child of children) {
                // Terminal work is left alone — cancelling a completed task would rewrite history.
                // The in-memory test is a cheap pre-filter; the one that MATTERS is in the statement
                // (R3-9), because a child can settle between this snapshot and its own write, and
                // the full-row save this replaces overwrote that outcome wholesale.
                if (IsCompensationTask(child) || IsFinallyAction(child)) continue;
                if (['Complete', 'Failed', 'Cancelled', 'Skipped'].includes(child.Status)) continue;
                // An External or ForEach step may have started to wait since `children` was read, so its
                // type is enough; any other step needs the lock only when it was already waiting.
                const mayBeWaiting = child.StepType === 'External' || child.StepType === 'ForEach' || child.ClaimedBy === WAITING_STEP_MARKER;
                const cancelled = mayBeWaiting
                    ? await RunUnderEnrollmentLock(
                          context.Provider,
                          this.servicePersistenceUser(context),
                          TaskGraphWaitingStepLockResource(child.ID),
                          () => this.claims.TryCancelTask(context.Provider, child.ID, context.ContextUser),
                      )
                    : await this.claims.TryCancelTask(context.Provider, child.ID, context.ContextUser);
                if (cancelled) continue;
                // A guarded write that FAILED (refused, connection lost) also returns false — it is not
                // a lost race (#4575). Read as "settled meanwhile" it reported a cancel as complete
                // while the child stayed Pending and ran anyway; it is uncancelled, so the caller retries.
                if (this.claims.LastWriteFailed) {
                    uncancelled.push(child.Name);
                    continue;
                }

                // Rowcount 0 means it reached a terminal status while we were cancelling its
                // siblings. Its outcome is real and stays; the verdict says so rather than pretending
                // the cancel was total.
                settledMeanwhile.push(child.Name);
            }
            if (settledMeanwhile.length > 0) {
                LogStatus(
                    `[TaskGraphService] ${settledMeanwhile.length} task(s) settled while the cancel ran ` +
                    `(${settledMeanwhile.join(', ')}); their outcomes are kept.`,
                );
            }

            // Withdraw the questions too. A human step that was waiting has an open
            // `MJ: AI Agent Requests` row, and cancelling only the Task left that row `Requested`
            // FOREVER: the person keeps seeing "a workflow is waiting on you" in their inbox for a
            // workflow that no longer exists, and answering it settles nothing because the task is
            // already Cancelled. Nothing else ever closes these — the dispatcher only expires rows
            // that carry a deadline, and most do not.
            await this.cancelOpenRequests(children.map((c) => c.ID), context);

            // THE PARENT IS LEFT TO THE DISPATCHER, DELIBERATELY.
            //
            // Writing it terminal here skipped the settle path entirely — no cost rollup, no run
            // settlement, no notification — so the submitting agent run stayed `Paused` forever.
            // Worse, it was NONDETERMINISTIC: if a dispatcher poll happened to land between the
            // child cancels above and the parent write, the graph settled through the normal path
            // and the run WAS failed and messaged. Cancel behaved differently run to run depending
            // on timing.
            //
            // With the children cancelled, `ComputeParentRollup` reaches `Cancelled` on its own and
            // the ordinary settle sequence runs — rollup, run settlement, continuation — exactly as
            // it does for a graph that finished by itself. Less code, one path, and a deterministic
            // outcome.
            //
            // The parent stays non-terminal until then, so the sweep still sees it as active work.

            // WHAT THIS WORKFLOW STARTED IS ALSO CANCELLED (R2-9).
            //
            // A graph's step can be an agent that submits a graph of its own, and those sub-graphs
            // persist as ROOTS — linked back only through the child task's `AgentRunID`. So
            // cancelling a workflow left its descendants running, and on settlement one of them can
            // REINVOKE the cancelled workflow's own agent for a fresh billed turn: the user stopped
            // a workflow and it started itself again.
            //
            // Bounded by the reinvoke depth cap, which is what bounds the chain in the first place.
            const nested = await this.cancelNestedGraphs(children, context, depth, visited);
            uncancelled.push(...nested);

            if (uncancelled.length > 0) {
                return {
                    Success: false,
                    Cancelled: false,
                    UncancelledTaskNames: uncancelled,
                    ErrorMessage:
                        `Cancelled what it could, but ${uncancelled.length} task(s) could not be cancelled ` +
                        `(${uncancelled.join(', ')}). The workflow is still active — retry the cancel.`,
                };
            }
            return { Success: true, Cancelled: true, UncancelledTaskNames: [] };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[TaskGraphService] Cancel failed for ${parentTaskID}: ${message}`);
            return { Success: false, Cancelled: false, UncancelledTaskNames: [], ErrorMessage: message };
        }
    }

    /**
     * Cancels the graphs that this graph's own steps submitted, one level at a time.
     *
     * The linkage is `child task → AgentRunID → the graphs that run submitted`, which is exactly how
     * the continuation chain finds its way back up; walking it downward is the same relation read the
     * other way. Depth-capped by the same constant that caps reinvocation, so a self-referencing
     * workflow cannot make cancellation recurse further than it could have spawned.
     *
     * @returns names of tasks in descendant graphs that could not be cancelled
     */
    private async cancelNestedGraphs(
        children: readonly MJTaskEntity[],
        context: TaskGraphSubmitContext,
        depth: number,
        visited: Set<string>,
    ): Promise<string[]> {
        if (depth >= GetMaxReinvokeDepth()) {
            LogError(
                `[TaskGraphService] Nested cancel stopped at depth ${depth}; a deeper sub-graph chain ` +
                `than the reinvoke cap allows may still be running.`,
            );
            return [];
        }
        const runIDs = [...new Set(children.map((c) => c.AgentRunID).filter((id): id is string => !!id))];
        const childKeys = children.filter((task) => {
            const config = task.ConfigurationObject as TaskStepConfiguration | null;
            return config?.agent?.subGraph || config?.forEach?.subAgent?.subGraph || config?.while?.subAgent?.subGraph;
        }).map((task) => task.ID).filter(IsValidUUID);
        if (!runIDs.length && !childKeys.length) return [];

        const rv = RunView.FromMetadataProvider(context.Provider);
        const inList = runIDs.map((id) => `'${id}'`).join(',');
        const sources = childKeys.map((id) => `CorrelationKey LIKE 'child:${id.toLowerCase()}:%'`);
        if (runIDs.length) sources.push(`AgentRunID IN (${inList})`);
        // TYPE-SCOPED, like every other graph-mutating walk over this table (R3-10). `MJ: Tasks` is
        // general-purpose, and without the predicate any non-workflow root hierarchy that happens to
        // carry a cancelled run's ID gets `Cancelled` written over its children and its requests
        // withdrawn — the user-writable-table threat the claim store's guards exist to defend
        // against. The comment here already claimed this scoping; the query did not have it.
        const typeID = await this.findTaskTypeID(context);
        if (!typeID) return [];
        const subGraphs = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `TypeID='${typeID}' AND ParentID IS NULL AND (${sources.join(' OR ')})`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            context.ContextUser,
        );
        const validatedSubGraphs = ValidateDecisionReadResult(subGraphs, {
            EntityName: 'MJ: Tasks',
            OperationName: 'TaskGraphService.cancelNestedGraphs',
        });
        if ('Error' in validatedSubGraphs) {
            LogError(`[TaskGraphService] Could not look for sub-graphs while cancelling: ${validatedSubGraphs.ErrorMessage}`);
            return [];
        }

        const failures: string[] = [];
        for (const row of validatedSubGraphs.Results) {
            // Through the depth-carrying overload, so the cap actually engages.
            const result = await this.cancelWithDepth(row.ID, context, depth + 1, visited);
            if (!result.Success) failures.push(...result.UncancelledTaskNames);
        }
        return failures;
    }

    /**
     * Closes the still-open requests raised for a set of tasks.
     *
     * `Canceled` rather than `Expired`: nobody ran out of time, the ask was withdrawn — and the two
     * mean different things downstream, since the dispatcher treats an expired human step as a
     * FAILURE a give-up edge can route around, which would be a lie about a graph somebody stopped
     * on purpose.
     *
     * Failures here are logged and never propagated: the graph is already cancelled, and refusing to
     * finish that because an inbox row would not close would leave the graph in a worse state than
     * the debris it is trying to avoid.
     */
    private async cancelOpenRequests(taskIDs: string[], context: TaskGraphSubmitContext): Promise<void> {
        if (taskIDs.length === 0) return;
        try {
            const idList = taskIDs.map((id) => `'${id}'`).join(',');
            const open = await RunView.FromMetadataProvider(context.Provider).RunView<MJAIAgentRequestEntity>(
                {
                    EntityName: 'MJ: AI Agent Requests',
                    ExtraFilter: `Status='Requested' AND OriginatingTaskID IN (${idList})`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                    IgnoreMaxRows: true,
                },
                context.ContextUser,
            );
            const validatedOpen = ValidateDecisionReadResult(open, {
                EntityName: 'MJ: AI Agent Requests',
                OperationName: 'TaskGraphService.cancelOpenRequests',
            });
            if ('Error' in validatedOpen) {
                LogError(`[TaskGraphService] Could not read open requests to cancel: ${validatedOpen.ErrorMessage}`);
                return;
            }

            for (const request of validatedOpen.Results) {
                request.Status = 'Canceled';
                request.Comments = 'The workflow that asked this was cancelled.';
                if (!(await request.Save())) {
                    LogError(
                        `[TaskGraphService] Could not withdraw request ${request.ID}: ` +
                        `${request.LatestResult?.CompleteMessage ?? 'unknown error'}. It will keep showing ` +
                        `in someone's inbox for a workflow that no longer exists.`,
                    );
                }
            }
            if ((open.Results ?? []).length > 0) {
                LogStatus(`[TaskGraphService] Withdrew ${open.Results!.length} open request(s) for the cancelled graph.`);
            }
        } catch (e) {
            LogError(`[TaskGraphService] Could not withdraw open requests: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Returns a task to `Pending` so the dispatcher can run it again: a task that failed, or a
     * Decision step holding an answer below its question's `minConfidence`.
     *
     * **A held Decision is retried from `Complete`.** Its call succeeded, but an edge that reads the
     * below-threshold answer holds rather than guess, and time is the only thing that can change it —
     * so asking again is the way out, as it is for a failed call.
     *
     * - **Only the held questions are asked again**, in one call. The answers it already gave that
     *   were usable are kept and merged with the new ones, because the graph has already acted on
     *   them: a fork's losing branch is already Skipped. Asking those questions again could flip the
     *   fork to a branch that is gone and leave neither branch to run, so a retry can settle a hold
     *   but never re-decide a fork. An edited `inputPayload` changes what the held questions are
     *   asked about; the kept answers stand.
     * - While it runs, every edge that reads it holds.
     * - If the new call fails, or cannot be made, the step stays `Complete` with the same usable
     *   answers, and each question it asked again holds with the reason. Retry it again.
     * - An edited `inputPayload` that is not a JSON object of named values is refused for a held
     *   Decision: the step would fail on it, and a failed step keeps no answers.
     * - **Cost:** the graph's cost rollup reaches a Decision's call through
     *   `Configuration.runtime.promptRunID`, which holds one ID and is replaced by each later call.
     *   So the rollup counts only the last call, as it does for a retried Prompt step. Every call is
     *   still recorded in its own `MJ: AI Prompt Runs` row and, for a graph an agent run submitted,
     *   as a `Decision` step on that run.
     *
     * Also clears any `Blocked` dependents, since they were only blocked because this task failed —
     * leaving them blocked would make the retry pointless, as the graph still could not progress
     * past this node.
     */
    public async Retry(taskID: string, context: TaskGraphSubmitContext, inputPayload?: unknown): Promise<boolean> {
        return (await this.RetryTask(taskID, context, inputPayload)).Success;
    }

    /** {@link Retry}, with the reason when the retry is refused, for a caller that shows it to a person. */
    public async RetryTask(taskID: string, context: TaskGraphSubmitContext, inputPayload?: unknown): Promise<TaskGraphRetryOutcome> {
        try {
            const persistenceUser = this.servicePersistenceUser(context);
            const task = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', persistenceUser);
            if (!(await task.Load(taskID))) return { Success: false, ErrorMessage: 'The task could not be loaded.' };
            const editedInput = inputPayload === undefined
                ? undefined
                : typeof inputPayload === 'string' ? inputPayload : JSON.stringify(inputPayload);
            const refusal = RetryRefusal(task, editedInput);
            if (refusal) {
                LogError(`[TaskGraphService] Cannot retry task ${taskID}: ${refusal}.`);
                return { Success: false, ErrorMessage: `The task cannot be retried: ${refusal}.` };
            }
            const siblings = task.ParentID ? await this.loadChildren(task.ParentID, context, persistenceUser) : [];
            const rollingBack = task.ParentID ? await this.rollbackStartedRefusal(task.ParentID, siblings, context) : null;
            if (rollingBack) {
                LogError(`[TaskGraphService] Cannot retry task ${taskID}: ${rollingBack}`);
                return { Success: false, ErrorMessage: rollingBack };
            }
            const expectedStatus = task.Status === 'Complete' ? 'Complete' : 'Failed';

            // An edited input rides the retry: the operator saw WHY it failed and is re-running the
            // step with a corrected brief. Applies to this run only — the graph's spec is long gone.
            //
            // Written through the GUARDED statement rather than onto the in-memory row, so the edit
            // cannot ride along on the full-row save below. The window here is narrower than
            // `UpdateTaskInput`'s (the pre-state is `Failed`, so a concurrent claim is not the
            // hazard — a concurrent human retry is), but the shape is the same and it costs one
            // statement to not have it. The rest of this method's full-row save predates this PR
            // and is Round 3's to purge; the new write does not add to it.
            if (editedInput !== undefined) {
                const typeID = await this.ensureTaskType(context);
                const json = editedInput;
                const wrote = await this.debugWrites.TryUpdateInputPayload(
                    context.Provider, taskID, json, expectedStatus, typeID, context.ContextUser,
                );
                if (!wrote) {
                    LogError(`[TaskGraphService] Could not apply the edited input to task ${taskID}; retry refused rather than re-running the old brief.`);
                    return { Success: false, ErrorMessage: 'The edited input could not be saved, so the task was not retried.' };
                }
                // Keep the in-memory row in step with what was just written, so the save below does
                // not put the old input back.
                task.InputPayload = json;
            }
            PrepareTaskForRetry(task);
            // A workflow step's status and data are the dispatcher's (`MJTaskEntityServer`): this save carries the
            // input the guarded statement above just wrote and a retried Decision's cleared output, and the
            // unblocking below changes siblings' status, so they run in the service's scope.
            if (!(await this.saveAsService(task, 'MJ: Tasks', context))) return { Success: false, ErrorMessage: 'The task could not be saved.' };

            for (const sibling of siblings) {
                if (sibling.Status === 'Blocked') {
                    sibling.Status = 'Pending';
                    await this.saveAsService(sibling, 'MJ: Tasks', context);
                }
            }
            return { Success: true };
        } catch (e) {
            LogError(`[TaskGraphService] Retry failed for ${taskID}: ${e instanceof Error ? e.message : String(e)}`);
            return { Success: false, ErrorMessage: 'The retry failed.' };
        }
    }

    /**
     * Why no step of this graph may be retried, or null (S9): its rollback has started. A saga
     * (`failurePolicy: 'CompensateCompleted'`) undoes the completed steps after a failure, so re-running
     * the failed step would act on state the rollback has already reversed, and its dependents would
     * run on top of that. Started means a compensation or escalation row exists, or the graph records
     * a saga state.
     */
    private async rollbackStartedRefusal(
        parentTaskID: string,
        siblings: readonly MJTaskEntity[],
        context: TaskGraphSubmitContext,
    ): Promise<string | null> {
        const refusal = 'The workflow has started rolling back the steps that completed, so a step cannot be retried: ' +
            'it would run against state the rollback has undone. Submit the workflow again instead.';
        if (siblings.some((t) => IsCompensationTask(t))) return refusal;
        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', context.ContextUser);
        if (!(await parent.Load(parentTaskID))) return null;
        const sagaState = ParseTaskGraphParentMetadata(parent.InputPayload).sagaState;
        return sagaState && sagaState !== 'Running' ? refusal : null;
    }

    // ────────────────────────────────────────────────────────────────────────
    // debug / runner control plane
    //
    // Every verb here is durable, declarative state the dispatcher's claim filter consults on its
    // next pass — never a call into a running dispatcher. That is what makes the controls work
    // across instances and restarts, and what bounds their latency to one poll interval. See
    // `debug-state.ts` for the model.
    // ────────────────────────────────────────────────────────────────────────

    /**
     * Store for the guarded JSON_MODIFY writes. The instance identity and TTL are claim-protocol
     * concerns this class never exercises — the debug writes are instance-free.
     */
    private readonly debugWrites = new TaskClaimStore('task-graph-service', 0);

    /** Result shape shared by the control verbs: what happened, and the state that now holds. */
    private controlResult(success: boolean, debug?: TaskGraphDebugState, errorMessage?: string) {
        return { Success: success, Debug: debug, ErrorMessage: errorMessage };
    }

    /**
     * Loads a graph parent and proves it IS a workflow graph before any debug write.
     *
     * Read with `BypassCache` for the same reason the dispatcher reads rows that way: the debug bag
     * is written by direct `JSON_MODIFY` statements that fire no cache invalidation, so a cached
     * read here could merge new state over a stale copy and silently resurrect a cleared flag.
     */
    private async loadWorkflowParent(
        parentTaskID: string,
        context: TaskGraphSubmitContext,
    ): Promise<{ typeID: string; inputPayload: string | null; status: string } | null> {
        const typeID = await this.ensureTaskType(context);
        const rows = await RunView.FromMetadataProvider(context.Provider).RunView<{
            ID: string; TypeID: string; InputPayload: string | null; Status: string;
        }>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ID='${parentTaskID.replace(/'/g, "''")}'`,
                Fields: ['ID', 'TypeID', 'InputPayload', 'Status'],
                ResultType: 'simple',
                BypassCache: true,
            },
            context.ContextUser,
        );
        const row = rows.Success ? rows.Results?.[0] : undefined;
        if (!row) return null;
        if (!UUIDsEqual(row.TypeID, typeID)) return null;
        return { typeID, inputPayload: row.InputPayload, status: row.Status };
    }

    /**
     * Writes the debug-bag fields a verb OWNS, and reports the state that results.
     *
     * Field-scoped on purpose — see {@link TaskClaimStore.TryWriteDebugFields}. A verb declares the
     * paths it is responsible for; everything else in the bag is left exactly as the database has
     * it, so a concurrent step-consume, breakpoint edit, or override cannot be undone by a verb that
     * was not talking about them.
     *
     * The returned state is this instance's best view (read + the fields just written) and is
     * advisory — the same posture the console takes toward frames.
     */
    private async writeDebugFields(
        parentTaskID: string,
        context: TaskGraphSubmitContext,
        build: (current: TaskGraphDebugState) => {
            Fields: readonly TaskGraphDebugFieldWrite[];
            Next: TaskGraphDebugState;
        },
    ): Promise<{ Success: boolean; Debug?: TaskGraphDebugState; ErrorMessage?: string }> {
        const parent = await this.loadWorkflowParent(parentTaskID, context);
        if (!parent) return this.controlResult(false, undefined, 'Not a workflow graph this control plane can act on.');

        const { Fields, Next } = build(ParseTaskGraphDebugState(parent.inputPayload));
        const ok = await this.debugWrites.TryWriteDebugFields(
            context.Provider, parentTaskID, Fields, parent.typeID, context.ContextUser,
        );
        if (!ok) return this.controlResult(false, undefined, 'The debug state could not be written; see the server log.');
        // Written by stored procedure (no entity event): kick so pause, resume, step, breakpoints and
        // edge overrides take effect on the next pass, not when the graph's idle back-off ends.
        KickTaskGraphDispatchers();
        return this.controlResult(true, Next);
    }

    private async ensureNotGovernancePaused(
        parentTaskID: string,
        context: TaskGraphSubmitContext,
        verb: 'pause' | 'resume' | 'step',
    ): Promise<
        | { Blocked: true; Result: { Success: boolean; Debug?: TaskGraphDebugState; ErrorMessage?: string } }
        | { Blocked: false; Current: TaskGraphDebugState }
    > {
        const parent = await this.loadWorkflowParent(parentTaskID, context);
        if (!parent) {
            return {
                Blocked: true,
                Result: this.controlResult(false, undefined, 'Not a workflow graph this control plane can act on.'),
            };
        }
        const current = ParseTaskGraphDebugState(parent.inputPayload);
        if (IsGovernanceDebugPause(current)) {
            return {
                Blocked: true,
                Result: this.controlResult(
                    false,
                    current,
                    `Cannot ${verb} a workflow paused by execution governance — use ApproveAndResumePausedGraph after approval.`,
                ),
            };
        }
        return { Blocked: false, Current: current };
    }

    /**
     * Pauses a graph: nothing new is claimed until it is resumed. In-flight steps finish naturally
     * and their completions land — a pause gates claiming and never touches a live claim, which is
     * why there is no "what happens to the claim" question to answer.
     */
    public async PauseGraph(parentTaskID: string, context: TaskGraphSubmitContext, pausedByUserID?: string | null) {
        const guard = await this.ensureNotGovernancePaused(parentTaskID, context, 'pause');
        if ('Result' in guard) return guard.Result;
        const pausedBy = pausedByUserID ?? context.ContextUser?.ID ?? null;
        return this.writeDebugFields(parentTaskID, context, (current) => ({
            // Pause owns the pause fields AND the step allowance: an allowance armed a moment ago is
            // for a run the operator has now stopped, so clearing it is the verb's meaning rather
            // than a side effect. Breakpoints and overrides are untouched — they outlive a pause.
            Fields: [
                TaskClaimStore.DebugField('$.debug.paused', { Kind: 'bool', Value: true }),
                TaskClaimStore.DebugField('$.debug.pausedReason', { Kind: 'string', Value: 'user' }),
                TaskClaimStore.DebugField('$.debug.pausedBy', pausedBy ? { Kind: 'string', Value: pausedBy } : { Kind: 'null' }),
                TaskClaimStore.DebugField('$.debug.pausedAtTaskID', { Kind: 'null' }),
                TaskClaimStore.DebugField('$.debug.step', { Kind: 'null' }),
                TaskClaimStore.DebugField('$.debug.skipBreakpointTaskID', { Kind: 'null' }),
            ],
            Next: { ...current, paused: true, pausedBy, pausedReason: 'user', pausedAtTaskID: null, step: undefined, skipBreakpointTaskID: undefined },
        }));
    }

    /** Resumes a paused graph. Breakpoints and edge overrides survive — only the pause clears. */
    public async ResumeGraph(parentTaskID: string, context: TaskGraphSubmitContext) {
        const guard = await this.ensureNotGovernancePaused(parentTaskID, context, 'resume');
        if ('Result' in guard) return guard.Result;
        return this.writeDebugFields(parentTaskID, context, (current) => {
            if (IsGovernanceDebugPause(current)) {
                return { Fields: [], Next: current };
            }
            const next: TaskGraphDebugState = { ...current };
            // Continue from a breakpoint must run the stopped task. Stamping it here so the next
            // poll does not re-hit the same still-eligible breakpoint without claiming.
            const skip = current.pausedReason === 'breakpoint' ? current.pausedAtTaskID : null;
            delete next.paused;
            delete next.pausedBy;
            delete next.pausedReason;
            delete next.pausedAtTaskID;
            delete next.step;
            if (skip) next.skipBreakpointTaskID = skip;
            else delete next.skipBreakpointTaskID;
            return {
                Fields: [
                    TaskClaimStore.DebugField('$.debug.paused', { Kind: 'null' }),
                    TaskClaimStore.DebugField('$.debug.pausedReason', { Kind: 'null' }),
                    TaskClaimStore.DebugField('$.debug.pausedBy', { Kind: 'null' }),
                    TaskClaimStore.DebugField('$.debug.pausedAtTaskID', { Kind: 'null' }),
                    TaskClaimStore.DebugField('$.debug.step', { Kind: 'null' }),
                    skip
                        ? TaskClaimStore.DebugField('$.debug.skipBreakpointTaskID', { Kind: 'string', Value: skip })
                        : TaskClaimStore.DebugField('$.debug.skipBreakpointTaskID', { Kind: 'null' }),
                ],
                Next: next,
            };
        });
    }

    /**
     * Arms a one-shot step allowance on a paused graph: `'one'` releases the next eligible task,
     * `'wave'` releases the current frontier, a task ID releases exactly that task. The dispatcher
     * consumes the allowance CAS-style, so two instances stepping the same graph release work once.
     */
    public async StepGraph(parentTaskID: string, target: StepTarget, context: TaskGraphSubmitContext) {
        const guard = await this.ensureNotGovernancePaused(parentTaskID, context, 'step');
        if ('Result' in guard) return guard.Result;
        if (!guard.Current.paused) {
            return this.controlResult(false, guard.Current, 'Step only applies to a paused workflow — pause it first.');
        }
        return this.writeDebugFields(parentTaskID, context, (state) => ({
            Fields: [TaskClaimStore.DebugField('$.debug.step', { Kind: 'string', Value: target })],
            Next: { ...state, step: target },
        }));
    }

    /**
     * Replaces the graph's breakpoint set. Every ID must name a child of this graph — a breakpoint
     * on a task in some other graph would gate nothing and silently lie to the person who set it.
     */
    public async SetBreakpoints(parentTaskID: string, taskIDs: string[], context: TaskGraphSubmitContext) {
        let children: MJTaskEntity[];
        try {
            children = await this.loadChildren(parentTaskID, context);
        } catch (e) {
            return this.controlResult(false, undefined, e instanceof Error ? e.message : String(e));
        }
        const childIDs = new Set(children.map((c) => c.ID.toLowerCase()));
        const foreign = taskIDs.filter((id) => !childIDs.has(id.toLowerCase()));
        if (foreign.length > 0) {
            return this.controlResult(false, undefined, `Not steps of this workflow: ${foreign.join(', ')}`);
        }
        return this.writeDebugFields(parentTaskID, context, (current) => {
            const next: TaskGraphDebugState = { ...current };
            if (taskIDs.length > 0) next.breakpoints = [...taskIDs];
            else delete next.breakpoints;
            return {
                Fields: [
                    TaskClaimStore.DebugField(
                        '$.debug.breakpoints',
                        taskIDs.length > 0 ? { Kind: 'json', Value: JSON.stringify(taskIDs) } : { Kind: 'null' },
                    ),
                ],
                Next: next,
            };
        });
    }

    /**
     * Overrides one edge's condition verdict — the operator's answer for a path the engine cannot
     * decide (a held graph) or decided wrongly (a broken guard). `'false'` reads as "branch not
     * taken" and cascades skips; `'true'` opens the gate; `null` removes the override.
     */
    public async SetEdgeOverride(
        parentTaskID: string,
        edgeID: string,
        verdict: EdgeOverrideVerdict | null,
        context: TaskGraphSubmitContext,
    ) {
        // Prove the edge belongs to this graph before writing anything about it.
        const edge = await context.Provider.GetEntityObject<MJTaskDependencyEntity>('MJ: Task Dependencies', context.ContextUser);
        if (!(await edge.Load(edgeID))) return this.controlResult(false, undefined, 'No such path.');
        const target = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', context.ContextUser);
        if (!(await target.Load(edge.TaskID)) || !UUIDsEqual(target.ParentID ?? '', parentTaskID)) {
            return this.controlResult(false, undefined, 'That path does not belong to this workflow.');
        }

        // AN UNCONDITIONAL PATH CANNOT BE OVERRIDDEN — refused here so the two dialects agree.
        //
        // The engine reads overrides at different depths: an ordinary edge only consults one when
        // it HAS a condition, while the exclusive evaluator consults it before its no-condition
        // early return. Left open, the same override would force an unconditional exclusive edge to
        // lose while doing nothing at all to an unconditional ordinary one — the operator's answer
        // meaning two different things depending on a property of the graph they cannot see.
        // Refusing is the conservative reading, and it costs nothing: "don't take this branch" is
        // already expressible, precisely, as SkipTask on the step itself.
        if (verdict !== null && !edge.Condition?.trim()) {
            return this.controlResult(
                false,
                undefined,
                'That path has no condition to answer — it is always taken. To stop the branch, skip its step instead.',
            );
        }

        return this.writeDebugFields(parentTaskID, context, (current) => {
            const overrides = { ...(current.edgeOverrides ?? {}) };
            if (verdict === null) delete overrides[edgeID];
            else overrides[edgeID] = verdict;
            const next: TaskGraphDebugState = { ...current };
            if (Object.keys(overrides).length > 0) next.edgeOverrides = overrides;
            else delete next.edgeOverrides;
            return {
                // Scoped to THIS edge's key, not the whole map: two operators answering two
                // different held paths at once must not overwrite each other's answer.
                Fields: [
                    TaskClaimStore.DebugField(
                        `$.debug.edgeOverrides."${edgeID}"`,
                        verdict === null ? { Kind: 'null' } : { Kind: 'string', Value: verdict },
                    ),
                ],
                Next: next,
            };
        });
    }

    /**
     * Declares a Pending step not-taken. Downstream dependents proceed — `Skipped` satisfies a
     * prerequisite — and any open human request for the step is withdrawn so nobody keeps seeing an
     * ask for work the operator decided against.
     */
    public async SkipTask(taskID: string, context: TaskGraphSubmitContext): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const typeID = await this.ensureTaskType(context);
        const ok = await this.debugWrites.TrySkipPending(context.Provider, taskID, typeID, context.ContextUser);
        if (!ok) {
            return { Success: false, ErrorMessage: 'Only a step that has not started can be skipped.' };
        }
        await this.cancelOpenRequests([taskID], context);
        KickTaskGraphDispatchers(); // stored-procedure write: see writeDebugFields
        return { Success: true };
    }

    /**
     * Marks a step Complete with an operator-supplied output.
     *
     * Human steps are refused here on purpose: they already have a first-class completion path
     * (`TaskGraph.CompleteTask`) with the assignee/elevation check, and this verb must not become
     * the door that bypasses it.
     */
    public async ForceCompleteTask(
        taskID: string,
        outputPayload: unknown,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const task = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', context.ContextUser);
        if (!(await task.Load(taskID))) return { Success: false, ErrorMessage: 'No such step.' };
        if (task.UserID) {
            return { Success: false, ErrorMessage: 'A human step completes through its assignee — use CompleteTask.' };
        }
        const json = outputPayload == null
            ? null
            : typeof outputPayload === 'string' ? outputPayload : JSON.stringify(outputPayload);
        const typeID = await this.ensureTaskType(context);
        const ok = await this.debugWrites.TryForceComplete(context.Provider, taskID, json, typeID, context.ContextUser);
        if (!ok) {
            return {
                Success: false,
                ErrorMessage: 'The step is running with a live claim, or already finished. Cancel it or wait for the claim to lapse.',
            };
        }
        KickTaskGraphDispatchers(); // stored-procedure write: see writeDebugFields
        return { Success: true };
    }

    /**
     * Replaces a Pending step's input — the "edit the brief before stepping" move at a breakpoint.
     * Applies to this run only; the step must not have started.
     *
     * **A guarded statement, not load-check-save.** The in-memory `Status === 'Pending'` check plus
     * `task.Save()` is an unconditional full-row UPDATE: a task claimed in the window between the
     * load and the save has its claim columns reverted to the pre-claim snapshot *while its body
     * runs*, and a second instance then claims it again — the step executes twice. See
     * {@link TaskClaimStore.TryUpdateInputPayload}, which makes the check and the write one atomic
     * operation whose rowcount is the answer.
     */
    public async UpdateTaskInput(
        taskID: string,
        inputPayload: unknown,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        try {
            const typeID = await this.ensureTaskType(context);
            const json = typeof inputPayload === 'string' ? inputPayload : JSON.stringify(inputPayload);
            const ok = await this.debugWrites.TryUpdateInputPayload(
                context.Provider, taskID, json, 'Pending', typeID, context.ContextUser,
            );
            if (!ok) {
                return {
                    Success: false,
                    ErrorMessage: 'Only a workflow step that has not started can have its input edited.',
                };
            }
            KickTaskGraphDispatchers(); // stored-procedure write: see writeDebugFields
            return { Success: true };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    // ────────────────────────────────────────────────────────────────────────
    // internals
    // ────────────────────────────────────────────────────────────────────────

    /**
     * Maps every referenced agent name to its ID, resolving only `Status = 'Active'` agents that
     * `context.ContextUser` has permission to run (`AIAgentPermissionHelper.FilterRunnableAgents`).
     * Reports all refused names at once, split into "unknown or inactive" (including agents the user
     * cannot `'view'`) and "not runnable by you" (agents the user can `'view'` but cannot `'run'`).
     */
    private async resolveAgents(
        spec: TaskGraphSpec,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; Map?: Map<string, string>; ErrorMessage?: string }> {
        // A loop's repeated sub-agent counts as a referenced agent. Collecting only the Agent nodes
        // left a loop body pointing at a name nothing had resolved, so the row got no AgentID and
        // the loop had nothing to run.
        const names = [...new Set(spec.tasks.flatMap(agentNamesIn))];
        if (names.length === 0) return { Success: true, Map: new Map() };

        const engineLoaded = (AIEngine.Instance?.Agents?.length ?? 0) > 0;
        const resolved = await ResolveRecordsByNameOrToolName({
            EntityName: 'MJ: AI Agents',
            Names: names,
            Provider: context.Provider,
            ContextUser: context.ContextUser,
            ActiveOnly: true,
            StripSubAgentPrefix: true,
            FilterCandidates: (rows) =>
                AIAgentPermissionHelper.FilterRunnableAgents(
                    rows as Array<Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Status'>>,
                    context.ContextUser,
                ),
            AllowCandidate: async (r) => {
                if (engineLoaded && context.ContextUser && typeof AIEngine.Instance.CanUserRunAgent === 'function') {
                    return AIEngine.Instance.CanUserRunAgent(r.ID, context.ContextUser);
                }
                return true;
            },
        });
        if (!resolved.Success || !resolved.Map) {
            return { Success: false, ErrorMessage: resolved.ErrorMessage };
        }
        const missing = resolved.Missing ?? [];
        if (missing.length > 0) {
            const rejected = resolved.Rejected ?? new Map();
            const unknownOrInactive: string[] = [];
            const notRunnable: string[] = [];
            for (const name of missing) {
                const row = rejected.get(name);
                if (!row) {
                    unknownOrInactive.push(name);
                    continue;
                }
                let canView = false;
                try {
                    canView = await AIAgentPermissionHelper.HasPermission(row.ID, context.ContextUser, 'view');
                } catch (error) {
                    LogError(
                        `TaskGraphService.resolveAgents: view permission check failed for agent '${row.ID}': ${error instanceof Error ? error.message : String(error)}`,
                    );
                }
                if (!canView) {
                    unknownOrInactive.push(name);
                } else {
                    notRunnable.push(name);
                }
            }
            const parts: string[] = [];
            if (unknownOrInactive.length > 0) {
                parts.push(
                    `${unknownOrInactive.length} unknown or inactive agent(s): ${unknownOrInactive.join(', ')}`,
                );
            }
            if (notRunnable.length > 0) {
                parts.push(
                    `${notRunnable.length} agent(s) not runnable by you: ${notRunnable.join(', ')}`,
                );
            }
            return {
                Success: false,
                ErrorMessage:
                    `Task graph "${spec.workflowName}" references ${parts.join('; ')}. ` +
                    `Submitting would execute the graph with holes where those tasks should be.`,
            };
        }
        return { Success: true, Map: resolved.Map };
    }

    /**
     * Validates that every Agent node specifying a `presetName` references an Active preset of its
     * resolved agent (`Name` then `DisplayName`, trimmed and case-insensitive), reporting all invalid
     * `(node, preset)` pairs in a single error message.
     */
    private validateAgentPresets(
        spec: TaskGraphSpec,
        agentIDsByName: Map<string, string>,
    ): { Success: boolean; ErrorMessage?: string } {
        const invalid: Array<{ nodeLabel: string; agentName: string; presetName: string }> = [];
        for (const node of spec.tasks) {
            const agent = ConfigOf(node, 'Agent');
            const presetName = agent?.presetName?.trim();
            if (!presetName) continue;
            const agentID = agentIDsByName.get(agent!.agentName);
            if (!agentID) continue;

            const matched = AIEngine.Instance.FindActiveAgentConfigurationPreset(agentID, presetName);
            if (!matched) {
                invalid.push({
                    nodeLabel: node.name || node.tempId,
                    agentName: agent!.agentName,
                    presetName,
                });
            }
        }

        if (invalid.length > 0) {
            const pairs = invalid
                .map((item) => `"${item.nodeLabel}" (agent "${item.agentName}", preset "${item.presetName}")`)
                .join(', ');
            return {
                Success: false,
                ErrorMessage:
                    `Task graph "${spec.workflowName}" references ${invalid.length} unknown agent preset(s): ${pairs}.`,
            };
        }
        return { Success: true };
    }

    /**
     * Maps every referenced prompt name to its ID.
     *
     * A prompt is addressed by name in the spec and stored as a foreign key on the row, exactly like
     * agents and actions — a name in JSON cannot be joined, checked, or survive a rename.
     */
    private async resolvePrompts(
        spec: TaskGraphSpec,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; Map?: Map<string, string>; ErrorMessage?: string }> {
        const names = [...new Set(spec.tasks.flatMap(promptNamesIn))];
        if (names.length === 0) return { Success: true, Map: new Map() };

        const quoted = names.map((n) => `'${EscapeSQLString(n)}'`).join(',');
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string; Name: string }>(
            { EntityName: 'MJ: AI Prompts', ExtraFilter: `Name IN (${quoted})`, Fields: ['ID', 'Name'], ResultType: 'simple', IgnoreMaxRows: true },
            context.ContextUser,
        );
        const validated = ValidateDecisionReadResult(result, {
            EntityName: 'MJ: AI Prompts',
            OperationName: 'TaskGraphService.resolvePrompts',
        });
        if ('Error' in validated) {
            const reason = validated.ErrorMessage || 'RunView on "MJ: AI Prompts" failed';
            LogError(`[TaskGraph] Failed to resolve "MJ: AI Prompts" by name: ${reason}`);
            return { Success: false, ErrorMessage: reason };
        }

        const found = new Map(validated.Results.map((r) => [r.Name, r.ID]));
        const missing = names.filter((n) => !found.has(n));
        if (missing.length > 0) {
            return {
                Success: false,
                ErrorMessage:
                    `Task graph "${spec.workflowName}" references ${missing.length} unknown prompt(s): ${missing.join(', ')}. ` +
                    `Submitting would execute the graph with holes where those steps should be.`,
            };
        }
        return { Success: true, Map: found };
    }

    /**
     * Refuses a graph whose node names a compensation action by an ID that is not an action (S7).
     *
     * The ID is written by the model and stays in the node's JSON until a rollback inserts the
     * compensation task — the first point a foreign key sees it. There an unknown ID failed the insert
     * on every pass, so the step was never undone. Checked here, as the caller, before anything is written.
     */
    private async validateCompensationActionIDs(
        spec: TaskGraphSpec,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const ids = uniqueIDs(spec.tasks.map((node) => ConfigOf(node, 'Action')?.compensation?.compensationActionId?.trim() ?? ''));
        if (ids.length === 0) return { Success: true };
        const notIDs = ids.filter((id) => !IsValidUUID(id));
        if (notIDs.length > 0) {
            return {
                Success: false,
                ErrorMessage: `Task graph "${spec.workflowName}" was not started: ${notIDs.length} compensationActionId value(s) are not action IDs (${notIDs.join(', ')}). Name the action with compensationActionName instead.`,
            };
        }
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<Pick<MJActionEntity, 'ID'>>(
            {
                EntityName: 'MJ: Actions',
                ExtraFilter: `ID IN (${ids.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            context.ContextUser,
        );
        const validated = ValidateDecisionReadResult(result, {
            EntityName: 'MJ: Actions',
            OperationName: 'TaskGraphService.validateCompensationActionIDs',
        });
        if ('Error' in validated) {
            return { Success: false, ErrorMessage: `Task graph "${spec.workflowName}" was not started: its compensation actions could not be checked (${validated.ErrorMessage}).` };
        }
        const found = new UUIDSet(validated.Results.map((row) => row.ID));
        const missing = ids.filter((id) => !found.Has(id));
        if (missing.length > 0) {
            return {
                Success: false,
                ErrorMessage:
                    `Task graph "${spec.workflowName}" was not started: it names ${missing.length} compensation action(s) that do not exist (${missing.join(', ')}). ` +
                    `Its rollback could never run them.`,
            };
        }
        return { Success: true };
    }

    /**
     * Refuses a graph that names an action the submitter may not run: by name, as a compensation
     * action of a node, or as the compensation action in an action's metadata. An action bound to the
     * submitting agent or to the durable entity-action binding passes. See `ActionRunAuthorizer`.
     */
    private async authorizeActions(
        spec: TaskGraphSpec,
        actionIDsByName: Map<string, string>,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const nodeCompensationIDs = spec.tasks.map((node) => ConfigOf(node, 'Action')?.compensation?.compensationActionId?.trim() ?? '');
        const namedIDs = uniqueIDs([...actionIDsByName.values(), ...nodeCompensationIDs]);
        const metadataCompensationIDs = await this.metadataCompensationIDs(namedIDs, context);
        if (!metadataCompensationIDs) {
            return { Success: false, ErrorMessage: `Task graph "${spec.workflowName}" was not started: its actions could not be read.` };
        }
        const authorizer = new ActionRunAuthorizer(
            { AgentRunID: context.AgentRunID, EntityActionID: context.EntityActionID },
            context.ContextUser,
            context.Provider,
        );
        const refusal = await authorizer.Refusal(uniqueIDs([...namedIDs, ...metadataCompensationIDs]));
        if (!refusal) return { Success: true };
        return {
            Success: false,
            ErrorMessage: `Task graph "${spec.workflowName}" was not started: you are not authorized to run action ${refusal.ActionID}. ${refusal.Reason}`,
        };
    }

    /** The `CompensationActionID` of each action, or null when the actions cannot be read. */
    private async metadataCompensationIDs(actionIDs: readonly string[], context: TaskGraphSubmitContext): Promise<string[] | null> {
        const valid = actionIDs.filter((id) => IsValidUUID(id));
        if (valid.length === 0) return [];
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<Pick<MJActionEntity, 'ID' | 'CompensationActionID'>>(
            {
                EntityName: 'MJ: Actions',
                ExtraFilter: `ID IN (${valid.map((id) => `'${id}'`).join(', ')})`,
                Fields: ['ID', 'CompensationActionID'],
                ResultType: 'simple',
            },
            context.ContextUser,
        );
        if (!result.Success) return null;
        return (result.Results ?? []).map((row) => row.CompensationActionID).filter((id): id is string => !!id);
    }

    private async resolveActions(
        spec: TaskGraphSpec,
        context: TaskGraphSubmitContext,
    ): Promise<{ Success: boolean; Map?: Map<string, string>; ErrorMessage?: string }> {
        // Includes a loop's repeated action(s) — see the note in resolveAgents.
        const names = [...new Set(spec.tasks.flatMap(actionNamesIn))];
        if (names.length === 0) return { Success: true, Map: new Map() };

        const resolved = await ResolveRecordsByNameOrToolName({
            EntityName: 'MJ: Actions',
            Names: names,
            Provider: context.Provider,
            ContextUser: context.ContextUser,
        });
        if (!resolved.Success || !resolved.Map) {
            return { Success: false, ErrorMessage: resolved.ErrorMessage };
        }
        const missing = resolved.Missing ?? [];
        if (missing.length > 0) {
            return {
                Success: false,
                ErrorMessage:
                    `Task graph "${spec.workflowName}" references ${missing.length} unknown action(s): ${missing.join(', ')}. ` +
                    `Submitting would execute the graph with holes where those tasks should be.`,
            };
        }
        return { Success: true, Map: resolved.Map };
    }

    /**
     * Finds or creates the task type used for orchestrated graphs — exactly one of it, ever.
     *
     * **This resolves the engine's discriminator, not a label** (R2-7). Round 1 scoped every sweep
     * arm and both payload-writing guards to this type, so a second row sharing the name lets
     * different processes bind different IDs — and a graph stamped with the other one is invisible
     * to the sweep, never claimed, never settled, its submitting run `Paused` forever, with no
     * error anywhere.
     *
     * Race-safe by INSERT-then-reselect rather than by checking harder. Two concurrent first-ever
     * submissions both read "not there" and both insert; the unique index added in this round makes
     * the loser's insert fail, and the loser then re-reads and finds the winner's row. Checking
     * first is what created the window, so the fix cannot be a better check.
     */
    private async ensureTaskType(context: TaskGraphSubmitContext): Promise<string> {
        const persistenceUser = this.servicePersistenceUser(context);
        const found = await this.findTaskTypeID(context, persistenceUser);
        if (found) return found;

        const tt = await context.Provider.GetEntityObject<MJTaskTypeEntity>('MJ: Task Types', persistenceUser);
        tt.NewRecord();
        tt.Name = TASK_TYPE_NAME;
        tt.Description = 'Tasks created by agent-orchestrated workflows.';
        if (await tt.Save()) return tt.ID;

        // The insert lost. Almost certainly to the unique index and another process that got there
        // first — so re-read before treating it as a failure. Any other cause falls through to the
        // throw below with its own message intact.
        const winner = await this.findTaskTypeID(context, persistenceUser);
        if (winner) return winner;

        throw new Error(`Could not create task type: ${tt.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }

    /**
     * The `AI Workflow` task type's ID, resolved deterministically.
     *
     * `ORDER BY` is not decoration: two rows sharing the name come back in whatever order the engine
     * chooses, so an unordered `MaxRows: 1` lets two processes bind different IDs from the same
     * data. The index this round adds makes duplicates impossible going forward; the ordering makes
     * the resolution deterministic on a database that still has some, and the warning makes the
     * situation visible rather than merely survivable.
     */
    private async findTaskTypeID(context: TaskGraphSubmitContext, user: UserInfo = context.ContextUser): Promise<string | null> {
        const existing = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Task Types',
                ExtraFilter: `Name='${TASK_TYPE_NAME}'`,
                Fields: ['ID'],
                OrderBy: '__mj_CreatedAt ASC, ID ASC',
                ResultType: 'simple',
                MaxRows: 2,
            },
            user,
        );
        const rows = existing.Results ?? [];
        if (rows.length > 1) {
            LogError(
                `[TaskGraphService] More than one '${TASK_TYPE_NAME}' task type exists. Binding the oldest ` +
                `(${rows[0].ID}), but graphs stamped with the other are invisible to the dispatcher's ` +
                `sweep and will never settle. Merge them.`,
            );
        }
        return rows[0]?.ID ?? null;
    }

    /** Why the submitted envelope cannot be stored and enforced, or null when it can (or there is none). */
    private envelopeRefusal(envelope: TaskSecurityEnvelope | undefined): string | null {
        if (envelope === undefined) return null;
        let serialized: string | null;
        try {
            serialized = SerializeTaskSecurityEnvelope(envelope);
        } catch (e) {
            return `The task's security envelope cannot be enforced: it cannot be serialized (${e instanceof Error ? e.message : String(e)}).`;
        }
        const parsed = ParseTaskSecurityEnvelope(serialized);
        return parsed.Status === 'Invalid' ? parsed.Reason : null;
    }

    /**
     * Writes the starting breakpoints into the parent's `$.debug` after the children exist. Inside the Submit
     * transaction, so a graph never becomes visible to a dispatcher without them.
     */
    private async seedBreakpoints(parentID: string, taskIDs: string[], context: TaskGraphSubmitContext): Promise<void> {
        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.servicePersistenceUser(context));
        if (!(await parent.Load(parentID))) {
            throw new Error(`Could not load parent task ${parentID} to seed breakpoints`);
        }
        const bag = SafeParseObject(parent.InputPayload);
        const debug = bag.debug && typeof bag.debug === 'object' && !Array.isArray(bag.debug) ? bag.debug as Record<string, unknown> : {};
        bag.debug = { ...debug, breakpoints: taskIDs };
        parent.InputPayload = JSON.stringify(bag);
        if (!(await this.saveAsService(parent, 'MJ: Tasks', context))) {
            throw new Error(`Could not seed breakpoints on parent task ${parentID}: ${parent.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /** Writes the parent task that represents the graph as a whole. */
    private async persistParent(spec: TaskGraphSpec, taskTypeID: string, context: TaskGraphSubmitContext): Promise<string> {
        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.servicePersistenceUser(context));
        const child = context.ChildGraph;
        const rootID = child?.RootID ?? context.RootTaskID;
        if (rootID !== undefined && !IsValidUUID(rootID)) throw new Error('Invalid workflow root ID.');
        parent.NewRecord();
        if (rootID) parent.ID = rootID;
        if (spec.templateRef?.releaseId && context.AgentID && UUIDsEqual(spec.templateRef.flowAgentId, context.AgentID)) {
            parent.AgentID = context.AgentID;
        }
        if (child) parent.CorrelationKey = `child:${child.StepID.toLowerCase()}:${child.Iteration}`;
        parent.Name = spec.workflowName;
        parent.Description = spec.reasoning || 'Orchestrated workflow';
        parent.TypeID = taskTypeID;
        parent.EnvironmentID = context.EnvironmentID;
        parent.ConversationDetailID = context.ConversationDetailID ?? null;
        parent.Status = 'In Progress';
        parent.PercentComplete = 0;
        // The run that submitted this graph, in the COLUMN and not only in the metadata JSON below.
        // A json field cannot be joined, so provenance that lives only there is unavailable to any
        // query — which is how a human step ended up with no agent to ask on behalf of, and how a
        // dispatched run had no parent to roll its cost up to.
        parent.AgentRunID = context.AgentRunID ?? null;
        // The parent row carries what happens AFTER the graph settles. It lives here rather than in
        // dispatcher memory because the dispatcher that finishes a graph is frequently not the
        // process that accepted it — a restart, a second instance, or simply a long-running graph
        // all break that assumption. Anything the completion path needs has to be durable too.
        // Done before the write, and reported: a value that silently left the envelope becomes a
        // condition reading absent-data and taking the other branch, with nothing saying why.
        const sanitized = SanitizeInvocationEnvelope(context.Invocation);
        if (sanitized.DroppedPaths.length > 0) {
            LogStatus(
                `[TaskGraphService] Invocation envelope for '${spec.workflowName}' dropped ` +
                `${sanitized.DroppedPaths.length} non-persistable value(s): ` +
                `${sanitized.DroppedPaths.join(', ')}. Conditions referencing them will read as ` +
                `absent data. Pass plain JSON values for anything a condition needs.`,
            );
        }
        // Only written when the caller supplied one, so a graph with no invocation envelope
        // carries no key at all rather than a misleading empty object. SANITIZED first: the
        // agent's `context` is documented as possibly a class instance holding connections and
        // credentials, and carrying it verbatim threw `Converting circular structure to JSON`
        // on any context with a socket in it — killing the run at submit time — while a context
        // that happened to serialize would have written its credentials to this row.
        const requestedBudget = context.WorkflowBudget ?? spec.workflowBudget;
        const effectiveWorkflowBudget: WorkflowBudgetCapsConfig | undefined =
            requestedBudget && (requestedBudget.MaxCostUsd !== undefined || requestedBudget.MaxWallClockMs !== undefined)
                ? {
                    ...(requestedBudget.MaxCostUsd !== undefined ? { MaxCostUsd: requestedBudget.MaxCostUsd } : {}),
                    ...(requestedBudget.MaxWallClockMs !== undefined ? { MaxWallClockMs: requestedBudget.MaxWallClockMs } : {}),
                    StartedAtMs:
                        typeof requestedBudget.StartedAtMs === 'number' && Number.isFinite(requestedBudget.StartedAtMs)
                            ? requestedBudget.StartedAtMs
                            : Date.now(),
                }
                : undefined;

        parent.InputPayload = JSON.stringify(BuildTaskGraphParentInputPayload({
            continuation: spec.continuation ?? 'message',
            reinvokeDepth: context.ReinvokeDepth ?? 0,
            failureSemantics: spec.failureSemantics ?? 'block',
            failurePolicy: spec.failurePolicy ?? 'Halt',
            submittedByAgentRunID: context.AgentRunID ?? null,
            submittedByEntityActionID: context.EntityActionID ?? null,
            submittedByUserID: context.ContextUser?.ID ?? null,
            submittedByAgentID: context.AgentID ?? null,
            routineID: context.RoutineID ?? spec.routineId ?? null,
            workflowMetadata: context.WorkflowMetadata ?? undefined,
            userPolicyLimitsOverride: context.UserPolicyLimitsOverride,
            parentAgentHierarchy: context.ParentAgentHierarchy,
            invocation: sanitized.Envelope
                ? { data: sanitized.Envelope.Data, context: sanitized.Envelope.Context }
                : null,
            startPaused: context.Debug?.paused === true,
            limitsOverride: context.LimitsOverride ?? spec.limitsOverride,
            workflowBudget: effectiveWorkflowBudget,
            templateRef: spec.templateRef,
            governanceEnabled: context.EnableGovernance,
            isolation:
                context.Isolation ??
                spec.isolation ??
                LimitsConfigResolver.Resolve({
                    AgentOrWorkflowMetadata: context.LimitsOverride ?? spec.limitsOverride,
                }).Limits.Isolation.DefaultIsolation,
        }));
        parent.SecurityEnvelope = SerializeTaskSecurityEnvelope(context.SecurityEnvelope);
        if (!(await this.saveAsService(parent, 'MJ: Tasks', context))) {
            throw new Error(`Could not create parent task: ${parent.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return parent.ID;
    }

    /**
     * Writes each child task in parallel, returning the `tempId -> real ID` mapping edges will need.
     *
     * Child tasks only reference `parentTaskID` (`ParentID = parentTaskID`) — inter-step edges live
     * in `MJ: Task Dependencies`, so child rows have no foreign-key ordering dependencies on each
     * other. `NewRecord()` assigns each child task's UUID synchronously in memory, allowing all
     * child rows to be persisted concurrently via `Promise.all`.
     */
    private async persistChildren(
        spec: TaskGraphSpec,
        parentTaskID: string,
        taskTypeID: string,
        agentIDsByName: Map<string, string>,
        actionIDsByName: Map<string, string>,
        promptIDsByName: Map<string, string>,
        context: TaskGraphSubmitContext,
    ): Promise<Map<string, string>> {
        const map = new Map<string, string>();
        // Resolved ONCE over the whole graph: a rank is a node's position in the topology, so it
        // cannot be computed per node without seeing all of them.
        const ranks = RankGraphNodes(
            spec.tasks.map((t) => t.tempId),
            spec.tasks.flatMap((t) =>
                (t.dependsOn ?? []).map((d) => ({ From: NormalizeDependency(d).tempId, To: t.tempId })),
            ),
        );
        const persistenceUser = this.servicePersistenceUser(context);
        await Promise.all(
            spec.tasks.map(async (node) => {
                const task = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', persistenceUser);
                task.NewRecord();
                if (task.ID) {
                    map.set(node.tempId, task.ID);
                }
                task.Name = node.name;
                task.Description = node.description;
                task.TypeID = taskTypeID;
                task.EnvironmentID = context.EnvironmentID;
                task.ParentID = parentTaskID;
                task.ConversationDetailID = context.ConversationDetailID ?? null;
                task.Status = 'Pending';
                task.PercentComplete = 0;

                // The discriminator the dispatcher routes on. Written first because everything below —
                // and everything the dispatcher later does with this row — reads it.
                task.StepType = node.kind === 'Enqueue' ? 'External' : node.kind;

                // Switching on `kind` rather than on which config field happens to be populated. The
                // old shape — "agentName? then agent; actionName? then action; ELSE human" — turned
                // every kind it did not know about into a Human task assigned to the submitter, so a
                // ForEach step became an approval request that nobody had asked for and nothing would
                // ever complete. A graph that stalls forever while LOOKING like it is waiting on a
                // person is the worst available failure. `findUnrunnableKinds` refuses unsupported
                // kinds before anything is written; this switch is what keeps the two in step.
                switch (node.kind) {
                    case 'Agent':
                        task.AgentID = agentIDsByName.get(ConfigOf(node, 'Agent')!.agentName)!;
                        break;
                    case 'Action':
                        task.ActionID = actionIDsByName.get(ConfigOf(node, 'Action')!.actionName)!;
                        break;
                    case 'Human':
                        task.UserID = ConfigOf(node, 'Human')?.assignToUserID || context.ContextUser.ID;
                        break;
                    case 'Prompt':
                        task.PromptID = promptIDsByName.get(ConfigOf(node, 'Prompt')!.promptName)!;
                        break;
                    case 'Decision':
                        // The decision prompt, as a real foreign key like a Prompt step's. The row stays a
                        // machine task for claiming and reclamation; `StepType` is what routes it to the
                        // decision runner rather than the prompt runner.
                        task.PromptID = promptIDsByName.get(DecisionPromptNameOf(node)!)!;
                        break;
                    case 'External':
                        // Nothing runs it, so no executor column. A literal correlation key is stamped
                        // now so an early signal can find the step and be held on it.
                        task.CorrelationKey = SubmitTimeCorrelationKey(node);
                        break;
                    case 'Enqueue':
                        // Persisted on External Waiting Step semantics with deterministic correlation key.
                        task.StepType = 'External';
                        task.CorrelationKey = this.enqueueCorrelationKeyForPersist(parentTaskID, task.ID, ConfigOf(node, 'Enqueue')?.correlationKey);
                        break;
                    case 'Wait':
                        // Nothing runs it either: the dispatcher stamps its DueAt when it is reached.
                        break;
                    case 'ForEach':
                    case 'While': {
                        // A loop's key points at what it REPEATS, not at the loop itself. That keeps the
                        // reference a real foreign key — joinable, constrained, rename-proof — instead
                        // of a name buried in JSON, and CK_Task_Assignment still holds because a loop
                        // body is exactly one thing (for multi-step action bodies, steps[0]'s ActionID
                        // anchors the FK while stepActionIds in Configuration carries the full step map).
                        const op = LoopOperationOf(node);
                        if (op?.action) task.ActionID = actionIDsByName.get(op.action.name)!;
                        else if (op?.steps?.length) task.ActionID = actionIDsByName.get(op.steps[0].name)!;
                        else if (op?.subAgent) task.AgentID = agentIDsByName.get(op.subAgent.name)!;
                        else if (op?.prompt) task.PromptID = promptIDsByName.get(op.prompt.name)!;
                        else if ('enqueue' in op! && op.enqueue) {
                            task.CorrelationKey = this.enqueueCorrelationKeyForPersist(parentTaskID, task.ID, op.enqueue.correlationKey);
                        } else {
                            throw new Error(
                                `Task "${node.name}" is a loop with nothing to repeat. Choose an action, ` +
                                `steps, a prompt, enqueue, or a sub-agent for it to run on each pass.`,
                            );
                        }
                        break;
                    }
                    default:
                        // Unreachable: findUnrunnableKinds rejected these before any write. Throwing
                        // rather than falling through means a kind added later fails loudly here
                        // instead of quietly becoming somebody's to-do item.
                        throw new Error(
                            `Task "${node.name}" has kind "${node.kind}", which cannot be persisted for dispatch.`,
                        );
                }

                // Everything about the step that has no column of its own. Dropping this is what used
                // to lose the input/output mappings — and with them the payload values every branch
                // condition downstream reads.
                //
                // The step's rank in the graph's own order rides along. `Task` has no sequence column,
                // so without it every consumer listing a graph's steps falls back to creation order —
                // the compiler's walk, which is neither the order they were drawn in nor the order they
                // run in. A graph that has not started yet has no timestamps to sort by, so its
                // structure is the only order available, and it is available from the moment it is
                // compiled.
                const loopOp = LoopOperationOf(node);
                const stepActionIds = loopOp?.steps?.length
                    ? Object.fromEntries(
                        loopOp.steps
                            .map((s) => [s.name, actionIDsByName.get(s.name)])
                            .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0),
                    )
                    : undefined;
                const builtConfig = buildStepConfiguration(node);
                const resolvedCompensation = builtConfig?.compensation
                    ? {
                        ...builtConfig.compensation,
                        ...(
                            !builtConfig.compensation.compensationActionId &&
                            builtConfig.compensation.compensationActionName &&
                            actionIDsByName.get(builtConfig.compensation.compensationActionName)
                                ? { compensationActionId: actionIDsByName.get(builtConfig.compensation.compensationActionName) }
                                : {}
                        ),
                    }
                    : undefined;
                const configuration: TaskStepConfiguration = {
                    ...builtConfig,
                    ...(resolvedCompensation ? { compensation: resolvedCompensation } : {}),
                    ...(stepActionIds && Object.keys(stepActionIds).length > 0 ? { stepActionIds } : {}),
                    sequence: ranks.get(node.tempId),
                    // The step's identity across runs of the same workflow (task IDs are per run), so a
                    // person's remembered breakpoints can find this step next time (#3798).
                    stepId: node.tempId,
                };
                task.Configuration = JSON.stringify(configuration);
                // Every child carries the envelope, not only the parent: a node is enforced from its
                // own row too, so losing the parent row can never run it unconstrained.
                task.SecurityEnvelope = SerializeTaskSecurityEnvelope(context.SecurityEnvelope);

                // Input rides in its own column; Description stays human-readable.
                task.InputPayload = node.inputPayload ? JSON.stringify(node.inputPayload) : null;

                if (!(await this.saveAsService(task, 'MJ: Tasks', context))) {
                    throw new Error(`Could not create task "${node.name}": ${task.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                map.set(node.tempId, task.ID);
            }),
        );
        return map;
    }

    /**
     * Reports the node kinds this dispatcher cannot yet execute, or `null` when the graph is
     * entirely runnable.
     *
     * **Why this is a submit-time check and not a validation rule.** `ValidateTaskGraphSpec` is a
     * pure function over the spec: it answers "is this a well-formed graph?", and its answer must be
     * the same in a browser, a CLI and a server. "Can it run *here*?" is a different question whose
     * answer changes as runners are added, so it belongs to the runtime that owns the runners.
     *
     * **Why refuse rather than persist-and-stall.** `Prompt`, `ForEach`, `While` and `External`
     * are legitimate parts of the spec, but the `Task` row has nowhere to carry a node's `kind` or
     * its typed `configuration` — so a persisted one could not be dispatched even if a runner
     * existed. Refusing at the door tells the author which step is the problem while the graph is
     * still theirs to edit. The alternative is a graph that submits successfully and then never
     * finishes, which costs an operator an afternoon to diagnose.
     */
    private findUnrunnableKinds(spec: TaskGraphSpec): string | null {
        return FindUnrunnableKinds(spec);
    }

    /** Writes the dependency edges in parallel, translating tempIds to persisted IDs. */
    private async persistDependencies(
        spec: TaskGraphSpec,
        taskIDMap: Map<string, string>,
        context: TaskGraphSubmitContext,
    ): Promise<void> {
        const persistenceUser = this.servicePersistenceUser(context);
        const edgeWrites: Promise<void>[] = [];
        for (const node of spec.tasks) {
            const taskID = taskIDMap.get(node.tempId);
            if (!taskID) continue;
            for (const raw of node.dependsOn ?? []) {
                const edge = NormalizeDependency(raw);
                const dependsOnTaskID = taskIDMap.get(edge.tempId);
                if (!dependsOnTaskID) continue; // validation already rejected unknown refs

                edgeWrites.push(
                    (async () => {
                        const dep = await context.Provider.GetEntityObject<MJTaskDependencyEntity>('MJ: Task Dependencies', persistenceUser);
                        dep.NewRecord();
                        dep.TaskID = taskID;
                        dep.DependsOnTaskID = dependsOnTaskID;
                        dep.DependencyType = edge.dependencyType ?? 'Prerequisite';
                        // NULL for an unconditional edge, matching AIAgentStepPath — so a graph authored in
                        // the flow editor and one emitted by an agent store the same thing.
                        dep.Condition = edge.condition ?? null;

                        // The exclusive-choice fields. Dropping these was silent and severe: without an
                        // ExclusiveGroup the dispatcher sees a plain fan-out and runs EVERY branch, so a
                        // workflow that should pick one route would take all of them — doing work its author
                        // never intended and, in the Demo workflow's case, calling two different APIs where
                        // the flow calls one. Priority and Sequence are what decide which branch wins, so a
                        // group without them resolves arbitrarily.
                        dep.ExclusiveGroup = edge.exclusiveGroup ?? null;
                        dep.Priority = edge.priority ?? 0;
                        dep.Sequence = edge.sequence ?? 0;
                        if (!(await this.saveAsService(dep, 'MJ: Task Dependencies', context))) {
                            throw new Error(
                                `Could not create dependency ${node.tempId} -> ${edge.tempId}: ${dep.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    })(),
                );
            }
        }
        await Promise.all(edgeWrites);
    }

    private async loadChildren(parentTaskID: string, context: TaskGraphSubmitContext, user: UserInfo = context.ContextUser): Promise<MJTaskEntity[]> {
        if (!IsValidUUID(parentTaskID)) {
            throw new Error('The workflow run ID is not a valid UUID.');
        }
        // `BypassCache` for the reason the dispatcher documents at every one of its reads (C4): task
        // status is written by the claim protocol's direct SQL, which fires no cache invalidation.
        // A cached read here returns PRE-EXECUTION state, and both callers act on status — Cancel's
        // "leave terminal work alone" guard would pass for a task that has since completed, and
        // write `Cancelled` over a `Complete` row. That is precisely the history-rewriting the guard
        // exists to prevent, performed by the guard itself.
        // Type-scoped for the same reason the sub-graph walk is (R3-10): these rows are about to be
        // written, and `MJ: Tasks` holds conversation tasks and users' own to-dos too.
        const typeID = await this.findTaskTypeID(context, user);
        const ofType = typeID ? `TypeID='${typeID}' AND ` : '';
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJTaskEntity>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `${ofType}ParentID='${EscapeSQLString(parentTaskID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            user,
        );
        // A FAILED read is never "no children". Every caller acts on emptiness — Cancel would take its
        // childless-graph branch and report `Cancelled: true` while the graph's tasks kept running
        // (and a goal-exit caller would then clear its durable cancel intent); materialization would
        // persist the graph a second time. Throwing lets each caller fail (and its caller retry).
        if (!result.Success) {
            throw new Error(`Loading the tasks of workflow run ${parentTaskID} failed: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        return result.Results ?? [];
    }

    private enqueueCorrelationKeyForPersist(parentTaskID: string, taskID: string | undefined, configured: string | undefined): string | null {
        const key = configured?.trim();
        if (key && key.startsWith('payload.')) {
            return null;
        }
        return BuildEnqueueCorrelationKey(parentTaskID, taskID || parentTaskID, key);
    }

    private async persistQueuedParent(
        spec: TaskGraphSpec,
        taskTypeID: string,
        topic: string,
        isolation: TaskGraphIsolationLevel,
        submittedAt: string,
        context: TaskGraphSubmitContext,
    ): Promise<string> {
        const parent = await context.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.servicePersistenceUser(context));
        const child = context.ChildGraph;
        const rootID = child?.RootID ?? context.RootTaskID;
        if (rootID !== undefined && !IsValidUUID(rootID)) throw new Error('Invalid workflow root ID.');
        parent.NewRecord();
        if (rootID) parent.ID = rootID;
        if (spec.templateRef?.releaseId && context.AgentID && UUIDsEqual(spec.templateRef.flowAgentId, context.AgentID)) {
            parent.AgentID = context.AgentID;
        }
        if (child) parent.CorrelationKey = `child:${child.StepID.toLowerCase()}:${child.Iteration}`;
        parent.Name = spec.workflowName;
        parent.Description = spec.reasoning || 'Queued orchestrated workflow';
        parent.TypeID = taskTypeID;
        parent.EnvironmentID = context.EnvironmentID;
        parent.ConversationDetailID = context.ConversationDetailID ?? null;
        parent.Status = 'Pending';
        parent.PercentComplete = 0;
        parent.AgentRunID = context.AgentRunID ?? null;

        const sanitized = SanitizeInvocationEnvelope(context.Invocation);
        const queuedSnapshot: TaskGraphQueuedSubmissionSnapshot = {
            Spec: spec,
            EnvironmentID: context.EnvironmentID,
            ConversationDetailID: context.ConversationDetailID ?? null,
            AgentRunID: context.AgentRunID ?? null,
            AgentID: context.AgentID ?? null,
            RoutineID: context.RoutineID ?? spec.routineId ?? null,
            ReinvokeDepth: context.ReinvokeDepth ?? 0,
            SubmittedByUserID: context.ContextUser?.ID ?? '',
            Topic: topic,
            Isolation: isolation,
            SubmittedAt: submittedAt,
        };
        parent.Configuration = JSON.stringify({ queuedSubmission: queuedSnapshot });

        const requestedBudget = context.WorkflowBudget ?? spec.workflowBudget;
        const effectiveWorkflowBudget: WorkflowBudgetCapsConfig | undefined =
            requestedBudget && (requestedBudget.MaxCostUsd !== undefined || requestedBudget.MaxWallClockMs !== undefined)
                ? {
                    ...(requestedBudget.MaxCostUsd !== undefined ? { MaxCostUsd: requestedBudget.MaxCostUsd } : {}),
                    ...(requestedBudget.MaxWallClockMs !== undefined ? { MaxWallClockMs: requestedBudget.MaxWallClockMs } : {}),
                    StartedAtMs:
                        typeof requestedBudget.StartedAtMs === 'number' && Number.isFinite(requestedBudget.StartedAtMs)
                            ? requestedBudget.StartedAtMs
                            : Date.now(),
                }
                : undefined;

        parent.InputPayload = JSON.stringify(BuildTaskGraphParentInputPayload({
            continuation: spec.continuation ?? 'message',
            reinvokeDepth: context.ReinvokeDepth ?? 0,
            failureSemantics: spec.failureSemantics ?? 'block',
            failurePolicy: spec.failurePolicy ?? 'Halt',
            submittedByAgentRunID: context.AgentRunID ?? null,
            submittedByEntityActionID: context.EntityActionID ?? null,
            submittedByUserID: context.ContextUser?.ID ?? null,
            submittedByAgentID: context.AgentID ?? null,
            routineID: context.RoutineID ?? spec.routineId ?? null,
            workflowMetadata: context.WorkflowMetadata ?? undefined,
            userPolicyLimitsOverride: context.UserPolicyLimitsOverride,
            parentAgentHierarchy: context.ParentAgentHierarchy,
            invocation: sanitized.Envelope
                ? { data: sanitized.Envelope.Data, context: sanitized.Envelope.Context }
                : null,
            startPaused: context.Debug?.paused === true,
            limitsOverride: context.LimitsOverride ?? spec.limitsOverride,
            workflowBudget: effectiveWorkflowBudget,
            templateRef: spec.templateRef,
            governanceEnabled: context.EnableGovernance,
            isolation,
            dispatchMode: 'Queue',
            queuedTopic: topic,
            callerNotification: {
                NotificationID: `${parent.ID}:initial`,
                ParentTaskID: parent.ID,
                WorkflowName: spec.workflowName,
                Status: 'Pending',
                CreatedAt: submittedAt,
            },
        }));
        parent.SecurityEnvelope = SerializeTaskSecurityEnvelope(context.SecurityEnvelope);
        if (!(await this.saveAsService(parent, 'MJ: Tasks', context))) {
            throw new Error(`Could not create queued parent task: ${parent.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return parent.ID;
    }
}

function readQueuedSubmissionSnapshot(rawConfig: string | null | undefined): TaskGraphQueuedSubmissionSnapshot | null {
    if (!rawConfig) return null;
    try {
        const parsed: unknown = JSON.parse(rawConfig);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const snapshot = (parsed as { queuedSubmission?: unknown }).queuedSubmission;
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
        return snapshot as TaskGraphQueuedSubmissionSnapshot;
    } catch {
        return null;
    }
}
