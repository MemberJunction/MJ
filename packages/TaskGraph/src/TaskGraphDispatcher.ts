import { DeepMergePayload, ApplyStepOutputMapping, MergedPayload } from './preview/preview-dispatcher-helpers';
/**
 * @fileoverview Durable, host-agnostic execution of submitted task graphs.
 *
 * The dispatcher is what makes task graphs survive things the old client-driven path could not: a
 * page reload, the submitting agent run ending, a server restart, or a second server instance
 * running the same table. It polls for claimable work, claims atomically, executes with a fresh
 * provider per task, and reconciles orphaned state on a timer.
 *
 * **What it deliberately does not do.** It does not decide graph semantics. Eligibility, failure
 * propagation, parent rollup and stall detection all come from the pure algorithms in
 * `@memberjunction/ai-core-plus` — the same functions the in-run executor consumes. That is
 * the whole reason those were factored out dependency-free: the in-run executor and the durable
 * executor cannot drift apart if neither owns the rules.
 *
 * **Host-agnostic by construction.** Provider minting and agent execution arrive as injected
 * dependencies (`ProviderFactory`, `TaskAgentRunner`), so this package never imports MJServer. The
 * dependency runs MJServer -> task-graph, never the reverse.
 *
 * @module @memberjunction/task-graph
 */
import {
    ComputeEligibleTasks,
    ComputeParentRollup,
    type ParentRollup,
    ComputeTasksToBlock,
    IsGraphStalled,
    type TaskGraphEdge,
    type TaskGraphNode,
    type TaskGraphNodeStatus,
    ResolveExclusiveGroups,
    type EdgeConditionOutcome,
    ComputeSkipCascade,
    ConfirmSkipSeeds,
    LayoutGraphNodes,
    type GraphLayoutEdge,
} from '@memberjunction/graph';
import {
    ApplyOutputMapping,
    BuildMappedInput,
    ResolveLoopBodyParams,
    type ForEachOperation,
    type LoopBodyActionStep,
    type LoopStepFold,
    type WhileOperation,

    LoadAgentRunTree,
    SumAgentRunTreeCost,
    WalkAgentRunTree,
    type AgentRunTreeNode,
    type WorkflowBudgetBreachDiagnostic,

    FinalizeAgentRunStep,
    InitAgentRunStep,
    type GraphDecisions,
    DecisionReferencesIn,
    ResolveDecisionState,
    type TaskGraphDecisionAnswer,
    ApplyTaskSecurityEnvelopeToParams,
    SerializeTaskSecurityEnvelope,
    TAINTED_EGRESS_BLOCKED,
    TASK_GRAPH_RUNTIME_SECURITY_OPERATION,
    type BudgetCostEvent,
    type TaskSecurityEnvelope,
    type HumanTaskRaiseResult,
} from '@memberjunction/ai-core-plus';
import { AssertRunViewNotTruncated, BaseEntity, type BaseEntityEvent, DatabaseProviderBase, type EntityTransactionScope, IMetadataProvider, IRunQueryProvider, IsAccessDenied, IsConstraintViolation, IsTaskGraphIsolationLevel, LimitsConfigResolver, LogError, LogStatus, LogWarning, type MJLimitsOverride, RunInEntityTransaction, RunView, ServerOperationScopeManager, type TaskGraphIsolationLevel, UserInfo, ValidateDecisionReadResult } from '@memberjunction/core';
import { EscapeSQLString, GroupByUUID, IShutdownable, IndexByUUID, IsValidUUID, MJEventType, MJGlobal, NormalizeUUID, ShutdownRegistry, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { createHash } from 'node:crypto';
import { RunAuthorizedTaskAction } from './action-context';
import { AdvanceChildFlow } from './child-flow';
import { Subject, takeUntil } from 'rxjs';
import { MJTaskEntity, MJTaskDependencyEntity, MJAIAgentRunEntity, MJAIAgentRequestEntity, MJAIAgentRunStepEntity } from '@memberjunction/core-entities';
import { ActionRunAuthorizer } from './ActionRunAuthorizer';
import type { MJActionExecutionLogEntity, MJRecordChangeEntity } from '@memberjunction/core-entities';
import type { MJTaskEntity_ITaskStepConfiguration, MJTaskEntity_ITaskLoopIteration } from '@memberjunction/core-entities';
import { TaskClaimStore, TERMINAL_PARENT_STATUSES, TERMINAL_PARENT_STATUS_SQL } from './TaskClaimStore';

/**
 * Maximum attempts for a guarded transition transaction when `spTaskGraphHeartbeat` fails with a
 * transient SQL/connection error (e.g. PostgreSQL `40P01` deadlock or `40001` serialization failure).
 */
const MAX_CLAIM_VERIFICATION_TX_ATTEMPTS = 3;

/**
 * Base backoff delay (milliseconds) between guarded transition retries after a transient
 * `spTaskGraphHeartbeat` SQL error; scaled linearly by attempt number.
 */
const CLAIM_VERIFICATION_RETRY_BASE_DELAY_MS = 25;

/**
 * Thrown when `spTaskGraphHeartbeat` inside a guarded transition encounters a transient SQL or
 * connectivity error (as opposed to genuine claim loss). Caught by retry logic and, if exhausted,
 * handled in `executeClaimed` by leaving the task `In Progress` for lease-expiry reclaim rather
 * than permanently marking a healthy or retryable task `Failed`.
 */
class TransientClaimVerificationError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'TransientClaimVerificationError';
    }
}
import { TaskGraphGovernanceCoordinator } from './TaskGraphGovernanceCoordinator';
import {
    BuildConditionContext,
    DecideGate,
    EvaluateCondition,
    IsBrokenGuard,
    ParseConditionOutput,
    type ConditionInvocation,
} from './condition-gate';
import {
    BuildDecisionStepOutput,
    DecisionStepOutputAnswers,
    DecisionsPayloadConflict,
    FailedDecisionIDs,
    KeptDecisionAnswers,
    PassOverFailedDecisionPaths,
    QuestionsToAsk,
    ReadsFailedDecision,
    ReadDecisionStepConfiguration,
    ResolveGraphDecisions,
    StillHoldingDecisionOutput,
    type TaskDecisionStepConfiguration,
    type TaskRuntimeAttemptBilling,
    type TaskStepConfiguration,
} from './decision-node';
import { ResolveRecordsByNameOrToolName } from './resolve-by-tool-name';
import { AIDecisionTaskRunner } from './AIDecisionTaskRunner';
import { HumanTaskSQL, IsHumanTask } from './task-predicates';
import { WaitingStepRunner } from './WaitingStepRunner';
import { IsProviderHumanTask, WAITING_STEP_MARKER, WaitingStepKindOf } from './waiting-steps';
import { TaskGraphCallerNotificationService, TerminalOutcomeFromTaskStatus } from './queue-dispatch';
import {
    IsSettlementExpired,
    IsSubmittingRunReady,
    SelectUnsettledGraphIDs,
    SweepCutoff,
    UNSETTLED_SWEEP_WINDOW_HOURS,
    UNSETTLED_STARTUP_WINDOW_HOURS,
} from './settlement-rescue';
import { DispatcherConditionEvaluator } from './DispatcherConditionEvaluator';
import {
    DecideClaimGate,
    IsGovernanceDebugPause,
    IsGovernancePausedReason,
    OverrideVerdictFor,
    ParseTaskGraphDebugState,
    type TaskGraphDebugState,
} from './debug-state';
import {
    RunForEachLoop,
    RunWhileLoop,
    type LoopBodyInvoker,
    type LoopExecutionOptions,
    type LoopIterationOutcome,
} from './TaskLoopExecutor';
import { RegisterTaskGraphKick } from './task-graph-kick';
import { IdleGraphBackoff } from './idle-graph-backoff';
import {
    BuildCompensationEscalationSummary,
    BuildCompensationInputPayload,
    type CompensatableActionRow,
    IndexCompensationRows,
    IsCompensationTask,
    IsFinallyAction,
    NextSagaStep,
    ReadActionCompensationMetadata,
    ReadTaskCompensationMetadata,
    RetryBackoffMs,
    type SagaExecutionState,
    SelectTasksToCompensate,
    type TaskCompensationStepMetadata,
} from './saga-compensation';
import {
    ExecutionUserForEnvelope,
    ComputeNodeInputTaint,
    EnvelopeConstrains,
    ResolveStoredNodeSecurity,
    UpstreamCarriesTaint,
    WithInputTaint,
    type NodeSecurity,
    type UpstreamTaintLookup,
} from './task-security';
import { NotificationEngine } from '@memberjunction/notifications';

/** Metadata-seeded notification type for human tasks (metadata/notifications/.task-assignment-type.json). */
const HUMAN_TASK_NOTIFICATION_TYPE = 'Task Assignment';

/**
 * Statuses a graph parent has stopped moving from.
 *
 * Shared by the guarded terminal write and the unsettled-graph sweep, so "terminal" means exactly
 * one thing in both — the two disagreeing is how a graph becomes invisible to the machinery that is
 * supposed to rescue it.
 */
const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set<string>(TERMINAL_PARENT_STATUSES);

/**
 * How long `Stop()` waits for in-flight tasks and timer passes before giving up and saying so.
 *
 * Generous, because the alternative to waiting is a dispatcher that writes after its host believes
 * it has shut down — settling graphs onto a connection somebody else now owns.
 */
const STOP_DRAIN_TIMEOUT_MS = 30_000;

/**
 * How long this instance leaves a graph alone after processing it threw (S6) — an inactive submitter,
 * a row that will not read. Long enough that a graph that cannot be processed is not re-attempted and
 * re-reported every poll; short enough that one that recovers (the user reactivated) moves on its own.
 */
const FAILED_GRAPH_BACKOFF_MS = 5 * 60 * 1000;

/**
 * The delay before a Human step's second raise attempt; it doubles from there, up to 30 times this
 * ({@link RetryBackoffMs}). One default poll interval, so the first retry is as prompt as before. With the
 * default `MaxHumanRequestRaiseAttempts` the attempts span about twelve minutes: long enough to ride out a
 * failover or a deploy, short enough that a lasting fault is on the step while somebody can still act on it.
 */
const HUMAN_RAISE_BACKOFF_BASE_MS = 5_000;

/**
 * How trying to raise a Human step's request ended. `no-asker` is apart from the failures because
 * nothing failed: the workflow has no agent to ask on behalf of, so the step waits in the Tasks UI,
 * where a person can still complete it, without an inbox request.
 */
type HumanRequestRaiseResult = HumanTaskRaiseResult | { Outcome: 'no-asker' };

/**
 * How many passes in a row may fail to write one saga row (a compensation, or the Human step escalating a
 * failed one) for a reason that may not repeat before that row is recorded as failed (T5). A deadlock, a
 * timeout or a dropped connection fails one insert or lookup and the next pass usually succeeds, so one
 * failure must not end a compensation for good. A cause that cannot change (the action does not exist, the
 * envelope cannot be read) is recorded at once.
 */
const SAGA_ROW_WRITE_ATTEMPTS = 3;

/**
 * What the cost rollup managed to do.
 *
 * `refused-permanent` is a decision the next pass would repeat identically — a truncated tree, a
 * graph the tree cannot see — so the settlement proceeds without a number. `failed-transient` is a
 * condition that may clear, so the pass defers rather than claiming the marker and locking the
 * wrong answer in.
 */
type RollupVerdict = 'landed' | 'refused-permanent' | 'failed-transient';

/** Whether the submitting run's half may proceed, and whether anyone is still waiting for it. */
type SubmittingRunReadiness = {
    Verdict: 'ready' | 'defer';
    /** The submitter was cancelled: settle the graph, announce nothing. */
    SubmitterCancelled: boolean;
};

/**
 * Written to a human task's `ClaimedBy` once its assignee has been told it is ready.
 *
 * A human task has no executor, so the claim column is otherwise unused — which makes it the natural
 * place to record a fact that must survive a restart. Reconciliation already exempts human tasks
 * from reclamation, so this value is never mistaken for a live claim.
 */
export const HUMAN_TASK_NOTIFIED_MARKER = '__human-notified__';

/**
 * Whether `WaitingStepRunner.Reach` actually PARKED the step — the only case a `TaskWaiting` frame
 * may announce. `Reach` returns `true` when the step's status changed at once (it failed, or a held
 * signal completed it: not a wait), and returns `false` WITHOUT setting the marker when another
 * instance won the claim (that instance announces it). Exported for tests.
 */
export function IsConfirmedWaitingPark(reachChangedStatus: boolean, claimedByAfterReach: string | null | undefined): boolean {
    return !reachChangedStatus && claimedByAfterReach === WAITING_STEP_MARKER;
}

/**
 * The run-query capability of a provider, when it has one.
 *
 * `IMetadataProvider` does not extend `IRunQueryProvider`, but every provider that ships implements
 * both. Narrowing by CAPABILITY rather than casting states that honestly: a provider that genuinely
 * cannot run queries returns undefined and the caller reports it, instead of the call failing later
 * behind a type assertion that claimed it could.
 */
function asRunQueryProvider(provider: IMetadataProvider): IRunQueryProvider | undefined {
    const candidate = provider as unknown as Partial<IRunQueryProvider>;
    return typeof candidate.RunQuery === 'function' ? (candidate as IRunQueryProvider) : undefined;
}

type SqlProbeProvider = IMetadataProvider &
    Pick<DatabaseProviderBase, 'PlatformKey' | 'MJCoreSchemaName' | 'ExecuteSQL'>;

function isSqlProbeProvider(provider: IMetadataProvider): provider is SqlProbeProvider {
    return (
        'PlatformKey' in provider &&
        typeof provider.PlatformKey === 'string' &&
        'MJCoreSchemaName' in provider &&
        typeof provider.MJCoreSchemaName === 'string' &&
        'ExecuteSQL' in provider &&
        typeof provider.ExecuteSQL === 'function'
    );
}

type SqlExecutableProvider = SqlProbeProvider & Pick<DatabaseProviderBase, 'Dialect'>;

function isSqlExecutableProvider(provider: IMetadataProvider): provider is SqlExecutableProvider {
    return (
        isSqlProbeProvider(provider) &&
        'Dialect' in provider &&
        provider.Dialect !== null &&
        typeof provider.Dialect === 'object'
    );
}

type TransactionCapableProvider = IMetadataProvider & {
    SupportsEntityTransactions: true;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
};

function asTransactionCapableProvider(provider: IMetadataProvider): TransactionCapableProvider | undefined {
    if (
        'SupportsEntityTransactions' in provider &&
        provider.SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider &&
        typeof provider.BeginEntityTransaction === 'function'
    ) {
        return provider as TransactionCapableProvider;
    }
    return undefined;
}

/** Continuation delivery deferred until the pass/sweep provider has been released (M5). */
type PendingContinuationDelivery = {
    ParentID: string;
    Mode: 'message' | 'reinvoke';
    ReinvokeRefusal: string | null;
    Params: TaskContinuationParams;
};

/** Guard coordinating claim liveness & heartbeat drain around pause/retry transitions (H4). */
type ClaimTransitionGuard = {
    IsStillAuthorized: () => boolean;
    StopAndDrainHeartbeat: () => Promise<void>;
};

/**
 * True when a task's `InputPayload` is a well-formed name → value object, or absent entirely.
 *
 * A type predicate rather than a plain boolean check so `runTaskBody`'s `if (!isNameValuePayload(...))
 * return ...` narrows `inputPayload` for the rest of the method — including the call into
 * `mergedPayload` — instead of leaving it `unknown` and inviting a second, possibly-divergent
 * array/scalar check downstream (MJ#4794 was exactly that: a shape decision duplicated in two
 * places that disagreed).
 */
function isNameValuePayload(inputPayload: unknown): inputPayload is Record<string, unknown> | null {
    return inputPayload == null || (typeof inputPayload === 'object' && !Array.isArray(inputPayload));
}

/**
 * The submitting run's `data` as template variables, so a prompt step reads `{{ region }}` where an
 * input mapping reads `data.region`. An in-run prompt sees the same names
 * (`AgentPromptCatalogAndNarrowingHelper.GatherPromptTemplateData`), less the same two keys, which
 * configure an agent's own prompt and are not its input.
 *
 * Without it a workflow a record trigger starts has no way to show the record to its first prompt:
 * the trigger's mapped fields arrive in `data`, and nowhere else.
 */
function runDataVariables(invocation: { data?: unknown }): Record<string, unknown> {
    if (!isNameValuePayload(invocation.data) || !invocation.data) return {};
    const { __agentTypePromptParams: _promptParams, appContext: _appContext, ...variables } = invocation.data;
    return variables;
}

/**
 * Parses a task's stored `InputPayload`, telling an ABSENT input apart from an UNREADABLE one.
 *
 * Both used to come out as `null`, and `null` is a legitimate "this node takes no input" — so a row
 * whose payload could not be parsed ran with none of its inputs, the same silent outcome the shape
 * guard in `runTaskBody` refuses for an array. A string that is not JSON reaches here through
 * `TaskGraph.RetryTask` / `UpdateTaskInput`, which store a string payload verbatim.
 */
export function ParseTaskInputPayload(taskID: string, raw: string | null | undefined): { Payload: unknown } | { ErrorMessage: string } {
    if (!raw) {
        return { Payload: null };
    }
    try {
        return { Payload: JSON.parse(raw) };
    } catch (e) {
        return {
            ErrorMessage:
                `Task ${taskID} has an InputPayload that is not valid JSON (${e instanceof Error ? e.message : String(e)}). ` +
                `Its inputs cannot be mapped to parameters, so it was not run.`,
        };
    }
}
import { IsReinvokeCapReached, MAX_REINVOKE_DEPTH, ParseTaskGraphParentMetadata, TASK_TYPE_NAME, type TaskGraphParentMetadata } from './TaskGraphService';
import {
    DEFAULT_DISPATCHER_CONFIG,
    ProviderFactory,
    type ReconciliationEvent,
    TaskActionRunner,
    type TaskActionRunParams,
    type TaskActionRunResult,
    TaskAgentRunner,
    TaskPromptRunner,
    TaskGraphDispatcherConfig,
    type TaskDecisionRunner,
    type TaskDecisionRunResult,
    type TaskContinuationDeliverer,
    type TaskContinuationParams,
    type TaskGraphFrame,
    type TaskGraphObserver,
    type TaskRunProgressCallback,
} from './types';

/**
 * What running one task body produced.
 *
 * `ChatMessage` is the odd one out and belongs here rather than in a runner-specific type: a prompt
 * node can decide the workflow is finished and say so, and the dispatcher has to act on that after
 * the body returns — skipping what remains rather than treating an early finish as abandoned work.
 */
type TaskBodyOutcome = {
    ChildGraphRootTaskIDs?: Record<string, string>;
    RetryAfterMs?: number;
    TransientFailure?: boolean;
    Success: boolean;
    Paused?: boolean;
    PauseReason?: string;
    LoopCursorState?: NonNullable<TaskStepConfiguration['runtime']>['loopCursor'];
    Output?: unknown;
    ErrorMessage?: string;
    AgentRunID?: string | null;
    ChatMessage?: string;
    /**
     * The prompt run a Prompt step produced.
     *
     * An Agent step's cost is reachable through `AgentRunID`; a Prompt step has no agent run, so
     * without this its spend has no path back from the Task and a run-tree cost rollup silently
     * omits it. Recorded into the step's `Configuration.runtime` when the outcome is written.
     */
    PromptRunID?: string;
    /** The action execution log an Action step produced — the action's answer to PromptRunID. */
    ActionLogID?: string;
    /**
     * One entry per pass, for a loop step.
     *
     * A loop's passes are the only work in a graph that produces runs nothing links back to: the
     * run tree traverses six relationships and an iteration is none of them, and `ParentRunID`
     * records parentage without being a link the tree follows. Recorded into the step's
     * `Configuration.runtime` so the passes become reachable — for the timeline, and for the
     * settlement rollup that was under-counting every loop-bearing workflow.
     */
    Iterations?: MJTaskEntity_ITaskLoopIteration[];
    /**
     * The resolved payload this step STARTED from — dependencies' outputs merged with its authored
     * input.
     *
     * Returned from the body rather than recomputed at the call site because the body is the only
     * place that knows it: the merge happens inside `runTaskBody`, and a caller reconstructing it
     * would be a second implementation of the same rule, free to drift.
     */
    PayloadAtStart?: Record<string, unknown>;
    /** Structured result code returned by the action runner or security gate (e.g. `AUDIENCE_UNSUPPORTED`, `TAINTED_EGRESS_BLOCKED`). */
    ResultCode?: string;
    /**
     * Whether the step's output is tainted: its input was, or what it ran returned untrusted content.
     * Set for every step that ran (`false` included) and recorded as `runtime.isOutputTainted`.
     */
    IsOutputTainted?: boolean;
    /** The parameters an Action step's action was given, recorded as `runtime.actionInput` for its compensation. */
    ActionInput?: NonNullable<TaskStepConfiguration['runtime']>['actionInput'];
    /** Optional USD cost incurred by executing this task body for budget governance accounting. */
    CostUsd?: number;
    /** Optional token count consumed by executing this task body. */
    TokensUsed?: number;
    /** Optional timestamped USD spend deltas incurred across loop iterations. */
    CostEvents?: BudgetCostEvent[];
    /** Structured workflow budget breach diagnostic when execution stopped due to a whole-workflow limit. */
    LimitExceeded?: WorkflowBudgetBreachDiagnostic;
};

interface GlobalUserCacheLookup {
    Users: UserInfo[];
    FindUser(criteria: { ID?: string; Email?: string }): Promise<UserInfo | undefined>;
}

/** What a task's position in its graph tells the runner: how deep, and who submitted it. */
type GraphContext = {
    Depth: number;
    SubmittingAgentRunID: string | null;
    ParentAgentHierarchy?: string[];
    /**
     * The submitting invocation's `data` / `context` — an input mapping's roots of the same names,
     * as in the in-run walker (R3-3). Empty when the graph was submitted without one.
     */
    Invocation: { data?: unknown; context?: unknown };
    /**
     * The resolved `UserInfo` of the user who submitted the graph (or owns the task), falling back
     * to the dispatcher's `this.contextUser` when no distinct submitting user is recorded.
     */
    ExecutionUser: UserInfo;
    /**
     * The node's stored constraints — the parent's and the node's `SecurityEnvelope` columns merged —
     * or why they cannot be enforced. When they carry the caller's tenant context, `ExecutionUser` is
     * a per-task clone stamped with it (never the shared user itself).
     */
    Security: NodeSecurity;
    /** The graph's steps record their taint (`TaskGraphParentMetadata.recordsTaint`); true when its parent cannot be read. */
    RecordsTaint: boolean;
    /**
     * Decides which actions `ExecutionUser` may run in this graph: the ones the user is authorized for,
     * and the ones bound to the submitting agent run or durable entity-action binding.
     */
    ActionAuthorizer: ActionRunAuthorizer;
    /** Effective isolation level resolved from the parent graph metadata or `LimitsConfigResolver` defaults. */
    Isolation: TaskGraphIsolationLevel;
    /** Optional per-graph Tier-3/Tier-5 limits override carried on parent metadata for isolation resource limits. */
    LimitsOverride?: MJLimitsOverride;
};

/**
 * How much of a loop's per-pass payloads may be kept, and what happens when that runs out.
 *
 * **Why a budget exists at all.** A loop's trace lives inside one `Configuration` column, and its
 * size is the product of two things nobody bounds: how many passes the loop runs, and how large the
 * body's input and output are. A hundred-pass loop over documents would put megabytes in a column
 * that the run tree, the timeline, the canvas and the Workflows list all read — punishing every
 * reader of the row for a detail only someone inspecting one pass will ever open.
 *
 * **What it protects.** Only the payloads. `promptRunID` / `agentRunID` / `actionLogID` / `success`
 * are always recorded: those point at the durable rows where the real forensics live, and they are
 * what cost roll-up and the timeline traverse. Losing a payload costs a reader some detail; losing a
 * pointer would lose the pass.
 *
 * **Omission is stated, never silent.** Once the budget is spent, further passes record a marker
 * saying so and how large the value was, because a pass showing nothing is indistinguishable from a
 * pass that produced nothing — and that ambiguity is exactly the failure this whole area keeps
 * hitting.
 */
const ITERATION_PAYLOAD_BUDGET_BYTES = 128 * 1024;

/** Per-value cap, so one enormous pass cannot consume the whole budget by itself. */
const ITERATION_PAYLOAD_VALUE_BYTES = 16 * 1024;

class IterationPayloadBudget {
    private spent = 0;

    /**
     * The value if it fits, or a marker describing what was left out.
     *
     * @returns the value, a marker object, or undefined when there was nothing to record
     */
    public Take(value: unknown): Record<string, unknown> | undefined {
        if (value == null) return undefined;
        const asRecord = value && typeof value === 'object' && !Array.isArray(value)
            ? value as Record<string, unknown>
            : { value };

        let size: number;
        try {
            size = JSON.stringify(asRecord)?.length ?? 0;
        } catch {
            // Circular or otherwise unserializable. It could not be persisted anyway, and saying so
            // is better than a pass that silently shows nothing.
            return { __omitted: 'unserializable' };
        }

        if (size > ITERATION_PAYLOAD_VALUE_BYTES) {
            return { __omitted: 'too-large', __bytes: size, __limit: ITERATION_PAYLOAD_VALUE_BYTES };
        }
        if (this.spent + size > ITERATION_PAYLOAD_BUDGET_BYTES) {
            return { __omitted: 'budget-exhausted', __bytes: size, __limit: ITERATION_PAYLOAD_BUDGET_BYTES };
        }
        this.spent += size;
        return asRecord;
    }
}

/** A graph's children + edges, in both algorithm shape and mutable-entity shape. */
/** One gating edge's decided verdict, queued for a change-only `GateDecision` frame. */
type GateDecisionRecord = {
    edge: MJTaskDependencyEntity;
    verdict: 'satisfied' | 'notTaken' | 'held';
    reason?: string;
};

/** One saga pass: the graph as it now stands, and whether the rollback still has work to do. */
type SagaPass = { Graph: GraphState; Pending: boolean };

type GraphState = {
    parentTaskID: string;
    parent: MJTaskEntity | null;
    parentMetadata: TaskGraphParentMetadata;
    rawDependencies: MJTaskDependencyEntity[];
    /**
     * `rawDependencies` grouped by the task that depends (`TaskID`), built once on first use by
     * `dependencyRowsOf`, so finding one task's prerequisites inside a per-task loop is a lookup, not
     * a scan of every edge.
     */
    dependenciesByTask?: UUIDMap<MJTaskDependencyEntity[]>;
    nodes: TaskGraphNode[];
    edges: TaskGraphEdge[];
    entityById: Map<string, MJTaskEntity>;
    /**
     * Tasks whose only route in was a condition that evaluated definitively false — the branch was
     * not taken, so they can never legitimately run.
     */
    unreachableTaskIDs: Set<string>;
    /**
     * Everything this pass will write `Skipped` — the confirmed seeds, the unreachable targets, AND
     * the cascade's descendants.
     *
     * Held on the graph state rather than recomputed at skip time so the claim filter and the
     * propagation pass read the SAME set. The skip writes are sequential per-entity saves, so a
     * descendant is briefly eligible between its ancestor's write and its own — `Skipped` satisfies
     * prerequisites — and another instance loading in that window would claim and execute a branch
     * that was never taken (R2-14).
     */
    cascadeSkipTaskIDs: Set<string>;
    /**
     * Targets of a LOSING exclusive edge. These become `Skipped`, not `Blocked` — a branch that was
     * not taken is a normal outcome, and blocking it would poison the parent rollup.
     */
    skipSeedTaskIDs: Set<string>;
    /**
     * Targets of an UNDECIDED exclusive group (some condition could not be evaluated). Neither run
     * nor skipped: held, so a typo stalls visibly instead of firing every branch of a fork.
     */
    holdTaskIDs: Set<string>;
    /**
     * Failed tasks whose failure was HANDLED — they have a satisfied outgoing edge, so the workflow
     * drew a route out of the failure and that route should be followed.
     *
     * Only populated under `failureSemantics: 'edges'`. Empty under `'block'`, where a failure is
     * terminal for everything downstream regardless of what was drawn.
     */
    handledFailureIDs: Set<string>;
};

/**
 * Pre-hydrated candidate returned by {@link TaskGraphDispatcher.findClaimableTasks} so
 * {@link TaskGraphDispatcher.executeClaimed} can execute a claimed task with zero pre-execution
 * database queries (reusing the in-memory task entity, parent metadata, and dependency outputs
 * already loaded during the poll pass).
 */
export type ClaimedTaskCandidate = {
    /** The task's ID (convenience alias for `taskEntity.ID`). */
    ID: string;
    /** The task's ID. */
    taskId?: string;
    /** The task's name. */
    Name?: string;
    /** The task's parent graph ID, if any. */
    ParentID: string | null;
    /** The pre-loaded `MJTaskEntity` from the active graph's state. */
    taskEntity: MJTaskEntity;
    /** The pre-loaded parent `MJTaskEntity` for the graph, if loaded. */
    parentTask?: MJTaskEntity | null;
    /** The parsed parent graph metadata from the parent task. */
    parentMetadata?: TaskGraphParentMetadata | null;
    /**
     * Pre-extracted parsed `OutputPayload`s of this task's dependencies, keyed by `DependsOnTaskID`.
     * Accepts either a `Map` or a plain `Record` when supplied by callers/tests.
     */
    dependencyOutputs?: Map<string, unknown> | Record<string, unknown>;
    /**
     * The task rows this task depends on, from the same graph load, so its input taint is computed
     * without another query (see `ComputeNodeInputTaint`).
     */
    upstreamTasks?: MJTaskEntity[];
    /**
     * Every task's prerequisites in the same graph load, so the taint check can look past a
     * prerequisite that recorded no taint (see `UpstreamCarriesTaint`). Absent: such a prerequisite
     * reads as tainted.
     */
    upstreamOf?: UpstreamTaintLookup;
};

/**
 * Per-task-execution cache of action run authorization results, scoped to the lifetime of the
 * task's `ActionRunAuthorizer`. Deduplicates authorization reads across loop iterations while
 * letting every later task dispatch re-check live authorizations.
 */
const actionRefusalsByAuthorizer = new WeakMap<
    ActionRunAuthorizer,
    Map<string, Promise<Awaited<ReturnType<ActionRunAuthorizer['Refusal']>>>>
>();

export class TaskGraphDispatcher implements IShutdownable {
    private readonly config: TaskGraphDispatcherConfig;
    private readonly claims: TaskClaimStore;
    /** Production budget and runaway governance coordinator evaluated during dispatch and settlement. */
    private readonly governance: TaskGraphGovernanceCoordinator;
    /** Reaches and settles External, Wait and provider-Human steps — the steps no runner executes. */
    private readonly waitingSteps: WaitingStepRunner;

    /**
     * Edges already reported as unevaluable, so the report is once per transition and not once per
     * poll. Per-instance and in-memory by design: a restart re-reports, which is the right amount of
     * noise for a condition that is still broken after a restart.
     */
    private readonly reportedUnevaluableConditions = new Set<string>();

    /**
     * Decision run-step logs in flight, by agent run.
     *
     * A logged step takes the run's next step number, which is read and then written, so two
     * Decision steps logging on one run at once would take the same number. Chaining them per run
     * closes that on this instance. Instances do not share it; the column has no unique constraint,
     * so a collision across instances only misorders the run's timeline.
     */
    private readonly runStepLogs = new Map<string, Promise<void>>();

    /** Resolved once it EXISTS; null while it does not, so a fresh install is not cached blind. */
    private cachedWorkflowTaskTypeID: string | null = null;

    /**
     * Graphs this instance is still trying to settle, with how many passes it has spent trying.
     *
     * **The sweep's window is on `__mj_UpdatedAt`, and a failing pass writes nothing** — the terminal
     * write returns rowcount 0 because the row is already terminal, the layout pass touches only
     * children, a refused CAS writes nothing at all. So a graph that fails to settle stops advancing
     * its own timestamp and, after 24h of futile retries, ages out of the steady-state window while
     * the process is up. The doc comment claimed the bound was "on abandonment, not age"; for this
     * case it was on age, and R2-2's deferral made the case ordinary rather than exotic.
     *
     * In memory rather than a touch column because the alternative is a write on every failed
     * attempt — more load exactly when something is already wrong — and because a restart is covered
     * by the wide startup sweep, which is the durable backstop this leans on.
     */
    private readonly retryingSettlement = new Map<string, number>();

    /**
     * Graphs whose processing threw on this instance, and when it may try each again (S6). Reported
     * once per failure streak, not once per poll; cleared the first time the graph processes cleanly,
     * or once the graph is no longer active (settled elsewhere).
     */
    private readonly failedGraphs = new UUIDMap<{ RetryAt: number }>();

    /**
     * Human steps whose raise outcome could not be written to their row, and when this instance may
     * try each again. The row is where attempts are counted, so while it cannot be written nothing
     * durable stops the next poll from raising again; this does. Dropped when the time is reached, or
     * once the graph is no longer active.
     */
    private readonly unrecordedRaises = new UUIDMap<{ GraphID: string | null; RetryAt: number }>();

    /**
     * Steps already reported as having no runner and not being a person's. Forgotten once the graph is
     * no longer active; a restart reports them again.
     */
    private readonly reportedNoRunner = new UUIDMap<{ GraphID: string | null }>();

    /**
     * Asked steps already reported as having no request this instance can see. Forgotten once one is
     * seen, or once the graph is no longer active.
     */
    private readonly reportedRequestNotSeen = new UUIDMap<{ GraphID: string | null }>();

    /** Orphaned steps already reported ({@link reportOrphans}); forgotten once they are no longer orphaned. */
    private readonly reportedOrphans = new UUIDSet();

    /**
     * Saga rows this instance failed to write on its last passes, by the task each would compensate
     * (`CompensatesTaskID`), with the graph it belongs to and how many passes in a row failed
     * ({@link SAGA_ROW_WRITE_ATTEMPTS}). Cleared when the row lands, when another dispatcher's row is
     * found, or once the graph is no longer active.
     */
    private readonly sagaRowWriteFailures = new UUIDMap<{ GraphID: string; Passes: number }>();

    /**
     * Graphs whose settled-branch ANNOUNCEMENTS have already been made by this process.
     *
     * Re-entry is the point of the rescue, but only the parts that failed should repeat. Layout and
     * the `GraphSettled` frame are idempotent facts about a finished graph, so a graph stuck in
     * retry was re-persisting geometry and re-emitting the same frame every poll — for the whole
     * 24h window, for as long as it kept failing.
     */
    private readonly announcedSettlements = new UUIDSet();

    /** Graphs already reported as settled-but-undeliverable by this instance. */
    private readonly reportedUndeliverable = new UUIDSet();

    /**
     * Settled graphs whose non-delivery settlement (terminal status, layout, cost rollup, and
     * submitting-run settlement) completed cleanly on this instance, deferred solely because this
     * instance has no {@link continuationDeliverer} and therefore left the continuation marker unset
     * for a capable peer. Stores the completion timestamp so this instance skips redundant per-poll
     * re-settlement until the delivery window expires or pending work reappears.
     */
    private readonly undeliverableDeferredToPeer = new UUIDMap<{ CompletedAt: Date }>();

    /** Live claim heartbeats by task ID and owning generation, so timed-out drain cleanup silences only retired generations. */
    private readonly heartbeats = new Map<string, { handle: ReturnType<typeof setInterval>; generation: number }>();

    /** Generation at or below which timed-out tasks must keep their heartbeats silenced (-1 = none). */
    private purgedBeforeGeneration = -1;
    private readonly conditionEvaluator: DispatcherConditionEvaluator;

    private running = false;
    /** Monotonic run generation incremented on each Start(); retired only after a timed-out Stop() drain. */
    private lifecycleGeneration = 0;
    /** Monotonic stop sequence incremented synchronously on EVERY Stop() call to cancel queued Start()s. */
    private stopSeq = 0;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private reconcileTimer: ReturnType<typeof setInterval> | null = null;
    private unregisterKick: (() => void) | null = null;
    /** Ends the subscription {@link subscribeToWakeEvents} opened in `Start()`. */
    private unsubscribeWakeEvents: (() => void) | null = null;
    /**
     * Which active graphs a poll may skip because their last two passes loaded identical rows. See
     * {@link IdleGraphBackoff} for why: a graph waiting on a person was otherwise re-read every poll
     * for as long as it waited, which in production was most of the database's load.
     */
    private readonly idleGraphs: IdleGraphBackoff;
    /** Tasks this instance is currently executing — bounds concurrency and drives heartbeats. */
    private readonly inFlight = new Set<string>();
    /** Unique token for the currently active poll pass in the current generation, or null when idle. */
    private activePollToken: symbol | null = null;
    /** Guards against a slow poll overlapping the next tick (mirrors activePollToken !== null). */
    private polling = false;

    /**
     * Timer-driven passes currently running — poll and reconcile alike.
     *
     * A counter rather than a boolean because the two timers overlap by design, and `Stop()` has to
     * wait for BOTH. Neither pass is held by anything else: they are launched `void`-ed from
     * `setInterval`, so without this they are unobservable from the outside and a stopped dispatcher
     * keeps writing.
     */
    private activePasses = 0;

    /** In-flight startup sequence tracked so `Stop()` can await startup completion before returning. */
    private startupPromise: Promise<void> | null = null;
    /** In-flight stop sequence tracked so `Start()` serializes after an overlapping `Stop()`. */
    private stopPromise: Promise<void> | null = null;
    /** Auxiliary drain callbacks (e.g. startup notification recovery) awaited during `Stop()`. */
    private readonly shutdownParticipants = new Set<() => Promise<void>>();

    /** True while the dispatcher is actively running (false once `Stop()` has been invoked). */
    public get IsRunning(): boolean {
        return this.running;
    }

    /**
     * Registers an auxiliary async cleanup/drain callback tied directly to this dispatcher's
     * {@link Stop} lifecycle so callers (such as background startup recovery) cannot miss a
     * `ShutdownRegistry.ShutdownAll()` snapshot. Returns an unregister function.
     */
    public RegisterShutdownParticipant(drain: () => Promise<void>): () => void {
        this.shutdownParticipants.add(drain);
        return () => {
            this.shutdownParticipants.delete(drain);
        };
    }

    /**
     * Releases a minted provider safely: catches BOTH synchronous throws and async rejections from
     * custom `ProviderFactory.ReleaseProvider` implementations so `finally` blocks never skip
     * dispatcher state cleanup (`polling`, `activePasses`, `heartbeats`).
     */
    private async safeReleaseProvider(provider: IMetadataProvider | null | undefined): Promise<void> {
        if (!provider || typeof this.providerFactory.ReleaseProvider !== 'function') {
            return;
        }
        try {
            await this.providerFactory.ReleaseProvider(provider);
        } catch {
            // Best-effort cleanup: provider release failures are isolated from caller cleanup.
        }
    }

    /** Graph → owning user, from the parent's durable metadata. Ownership never changes, so this never goes stale. */
    private readonly ownerByParentID = new Map<string, string | null>();

    /** Monotonic pass counter for `PassCompleted` frames, so a viewer can order and gap-detect ticks. */
    private passCounter = 0;

    /**
     * Debug state per graph, cached for ONE pass. `pollOnce` clears it at entry, so within a pass
     * the claim filter and the propagation loop read the same state (loading it twice could see a
     * pause land between them and gate half a pass), and across passes a control verb written by any
     * instance is picked up within one poll interval.
     */
    private readonly debugStateByGraph = new Map<string, TaskGraphDebugState>();

    /**
     * The pause state last announced per graph, so `GraphPaused`/`GraphResumed` are emitted on the
     * TRANSITION rather than every pass — the verbs write durable state, not events, and it is this
     * instance's job to notice the change and say so exactly once.
     */
    private readonly announcedPaused = new Map<string, boolean>();

    /**
     * The verdict last emitted per gating edge. `GateDecision` frames announce CHANGES: edges are
     * re-resolved every pass, and an unconditional emission would repeat every few seconds for as
     * long as the graph lives — the frame-topic version of the log flood
     * `logUnevaluableConditionOnce` exists to prevent.
     *
     * Nested by graph so a settled run's entries go in one delete. Flat per-edge maps in a process
     * that runs for weeks are a slow leak with no upper bound but the table's size.
     */
    private readonly emittedGateVerdicts = new Map<string, Map<string, string>>();

    /** Last `NodeProgress` emission per task, for rate limiting chatty runners. Nested by graph. */
    private readonly nodeProgressLastEmit = new Map<string, Map<string, number>>();

    /** Minimum interval between `NodeProgress` frames for one task. */
    private static readonly NODE_PROGRESS_MIN_INTERVAL_MS = 1_000;

    constructor(
        private readonly providerFactory: ProviderFactory,
        private readonly agentRunner: TaskAgentRunner,
        private readonly contextUser: UserInfo,
        config: Partial<TaskGraphDispatcherConfig> & Pick<TaskGraphDispatcherConfig, 'InstanceID'>,
        /**
         * Optional. Absent means a host that cannot post messages or start agent turns — a worker,
         * a test. The dispatcher still records and logs every completion, so a graph's outcome is
         * never lost; it simply is not announced.
         */
        private readonly continuationDeliverer?: TaskContinuationDeliverer,
        /**
         * Optional. Absent means nobody is watching — the dispatcher behaves identically, it just
         * announces nothing.
         */
        private readonly observer?: TaskGraphObserver,
        /**
         * Optional. Absent means this host cannot run action nodes; they stay Pending and visible
         * rather than being failed, because "nobody here can run this" is not "this ran and broke".
         */
        private readonly actionRunner?: TaskActionRunner,
        /**
         * Optional. Absent means this host cannot run prompt nodes; they stay Pending and visible
         * rather than being failed, for the same reason action nodes do.
         */
        private readonly promptRunner?: TaskPromptRunner,
        /**
         * Answers Decision nodes. Defaults to {@link AIDecisionTaskRunner}, one `AIDecisionRunner`
         * call per node, so every host that runs the dispatcher can run a Decision; supply one to
         * decide differently, or to test without a model.
         */
        private readonly decisionRunner: TaskDecisionRunner = new AIDecisionTaskRunner(),
    ) {
        this.config = { ...DEFAULT_DISPATCHER_CONFIG, ...config };
        this.claims = new TaskClaimStore(this.config.InstanceID, this.config.ClaimTTLSeconds);
        this.governance = new TaskGraphGovernanceCoordinator(this.claims, this.config.Governance);
        this.waitingSteps = new WaitingStepRunner(this.claims, () => this.contextUser);
        this.conditionEvaluator = new DispatcherConditionEvaluator();
        this.idleGraphs = new IdleGraphBackoff(this.config.PollIntervalSeconds * 1000, this.config.IdleGraphMaxBackoffSeconds * 1000);
    }

    /** Exposes this dispatcher's production {@link TaskGraphGovernanceCoordinator}. */
    public get Governance(): TaskGraphGovernanceCoordinator {
        return this.governance;
    }

    /**
     * Announce something that happened, and never let the announcement matter.
     *
     * A frame is commentary on work, never a step of it, so an observer that throws must not be able
     * to fail a task or stall a graph. Swallowing here rather than asking every implementation to be
     * careful means one place enforces it.
     */
    private emit(frame: TaskGraphFrame): void {
        if (!this.observer) return;
        try {
            this.observer.OnFrame(frame);
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Observer threw on ${frame.Kind} (ignored): ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * A progress sink for one task's runner, rate-limited into `NodeProgress` frames.
     *
     * Rate-limited HERE rather than asking every runner to be polite, for the same reason `emit`
     * swallows observer throws in one place: a chatty runner (an agent streaming token-level
     * updates) must not be able to flood the topic, and the limit belongs to the announcement, not
     * the work. A 100% report always passes — the terminal update is the one a viewer must not lose.
     */
    private nodeProgressEmitter(
        graphID: string,
        ownerUserID: string | null,
        taskID: string,
        taskName: string,
    ): TaskRunProgressCallback {
        return (message: string, percent?: number) => {
            const now = Date.now();
            let perTask = this.nodeProgressLastEmit.get(graphID);
            if (!perTask) { perTask = new Map<string, number>(); this.nodeProgressLastEmit.set(graphID, perTask); }
            const last = perTask.get(taskID) ?? 0;
            if (percent !== 100 && now - last < TaskGraphDispatcher.NODE_PROGRESS_MIN_INTERVAL_MS) return;
            perTask.set(taskID, now);
            this.emit({
                Kind: 'NodeProgress',
                ParentTaskID: graphID,
                OwnerUserID: ownerUserID,
                TaskID: taskID,
                TaskName: taskName,
                ProgressMessage: message,
                ProgressPercent: percent,
            });
        };
    }

    /**
     * Who a graph belongs to, memoized for the process's lifetime.
     *
     * Read from the parent's durable metadata rather than a column, because `Task.UserID` means
     * "the person this task is waiting on" — setting it on a parent would make every graph look
     * like a human task. Memoized because frames are emitted per step: without the cache, watching
     * a run would cost one query per event, and observability that scales with work is the thing a
     * push mechanism exists to avoid. Ownership never changes for a given graph, so the cache can
     * never go stale.
     *
     * Skipped entirely when nobody is observing — the lookup exists only to address frames.
     */
    private async resolveOwner(provider: IMetadataProvider, parentTaskID: string): Promise<string | null> {
        if (!this.observer) return null;

        const cached = this.ownerByParentID.get(parentTaskID);
        if (cached !== undefined) return cached;

        try {
            const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (!(await parent.Load(parentTaskID))) {
                // NOT CACHED (C1). A failed load is not an answer, and caching it as one is
                // permanent for the life of the process: the delivery filter fails closed on a null
                // owner, so every frame for this graph reaches nobody until a restart. One
                // transient blip, and a viewer watches a workflow that never appears to move.
                LogError(`[TaskGraphDispatcher] Could not load graph ${parentTaskID} to resolve its owner; frames for it are unaddressed this pass.`);
                return null;
            }
            const owner = this.readParentMetadata(parent).submittedByUserID ?? null;
            // A successfully-read graph with no owner IS an answer — a scheduled or remote-triggered
            // graph legitimately has none — so that one caches.
            this.ownerByParentID.set(parentTaskID, owner);
            return owner;
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not resolve owner for graph ${parentTaskID}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * A graph's debug state, cached for the current pass.
     *
     * Read fresh (BypassCache) because the state is written by direct `JSON_MODIFY` statements that
     * fire no cache invalidation — the same reason every row read in this class bypasses the cache.
     */
    private async readDebugState(provider: IMetadataProvider, parentTaskID: string): Promise<TaskGraphDebugState> {
        const cached = this.debugStateByGraph.get(parentTaskID);
        if (cached !== undefined) return cached;
        await this.primeDebugStates(provider, [parentTaskID]);
        return this.debugStateByGraph.get(parentTaskID) ?? {};
    }

    /**
     * Reads the debug bag for a set of graphs in ONE query, priming the per-pass cache.
     *
     * Batched because both loops in a pass — propagation and claiming — walk every active graph, so
     * a per-graph read made observability cost scale with the number of live workflows on a path
     * that is meant to be flat. One `ID IN (…)` per pass costs the same whether a server is running
     * one workflow or fifty.
     *
     * Already-cached graphs are skipped, so calling this from both loops is free the second time.
     */
    private async primeDebugStates(provider: IMetadataProvider, parentTaskIDs: readonly string[]): Promise<void> {
        const missing = parentTaskIDs.filter((id) => !this.debugStateByGraph.has(id));
        if (missing.length === 0) return;

        try {
            const idList = missing.map((id) => `'${id}'`).join(',');
            const rows = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; InputPayload: string | null }>(
                {
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `ID IN (${idList})`,
                    Fields: ['ID', 'InputPayload'],
                    ResultType: 'simple',
                    // The bag is written by direct JSON_MODIFY statements, which fire no cache
                    // invalidation — a cached read here would gate on state a verb already changed.
                    BypassCache: true,
                },
                this.contextUser,
            );
            const byID = new Map((rows.Success ? rows.Results ?? [] : []).map((r) => [r.ID, r.InputPayload]));
            for (const id of missing) {
                this.debugStateByGraph.set(id, ParseTaskGraphDebugState(byID.get(id) ?? null));
            }
        } catch (e) {
            // "Not being debugged" is the safe reading of "could not read": gating real work on a
            // transient read failure would turn a database hiccup into a paused workflow. Cached as
            // empty for this pass only, so the next pass tries again.
            LogError(`[TaskGraphDispatcher] Could not read debug state for ${missing.length} graph(s): ${e instanceof Error ? e.message : String(e)}`);
            for (const id of missing) this.debugStateByGraph.set(id, {});
        }
    }

    /**
     * Announces a graph's pause-state TRANSITION, once, whichever instance notices first in its own
     * frame stream.
     *
     * Per-instance dedup rather than a CAS: frames are advisory commentary, and a viewer receiving
     * the transition from two instances is a duplicate line, not a duplicate execution — the price
     * of a cross-instance guard here would be a write on every pass for a purely cosmetic guarantee.
     */
    private async announcePauseTransition(
        provider: IMetadataProvider,
        parentTaskID: string,
        debug: TaskGraphDebugState,
    ): Promise<void> {
        const paused = debug.paused === true || IsGovernanceDebugPause(debug);
        if (paused && (debug.checkpointPersisted === false || this.governance.HasPendingPausePersistence(parentTaskID))) {
            return;
        }
        const previous = this.announcedPaused.get(parentTaskID);
        if (previous === paused) return;
        this.announcedPaused.set(parentTaskID, paused);
        // First sighting of an unpaused graph needs no announcement — "running" is the default a
        // viewer already assumes; only a transition is information.
        if (previous === undefined && !paused) return;

        this.emit({
            Kind: paused ? 'GraphPaused' : 'GraphResumed',
            ParentTaskID: parentTaskID,
            OwnerUserID: await this.resolveOwner(provider, parentTaskID),
            TaskID: debug.pausedAtTaskID ?? undefined,
            Reason: paused
                ? (debug.pausedReason === 'breakpoint'
                    ? 'breakpoint'
                    : IsGovernancePausedReason(debug.pausedReason) || debug.governancePauseActive === true
                        ? 'governance'
                        : 'paused by user')
                : 'resumed',
        });
    }

    /**
     * Says, once per episode, that this dispatcher cannot claim anything.
     *
     * Once per episode rather than once per task: the failure repeats on every task of every poll,
     * and a line per attempt buries the one fact an operator needs. `TaskClaimStore` resets its
     * counter on the first write that actually runs, so a later episode announces itself again.
     */
    private reportClaimsUnavailable(): void {
        if (this.claims.ConsecutiveWriteFailures !== 1) return;
        LogError(
            `[TaskGraphDispatcher] Cannot claim tasks — the guarded write was refused, not lost to ` +
            `another instance. Nothing in any graph will execute on this instance until it succeeds. ` +
            `If this is a permission error, the database principal needs EXECUTE on the task-graph ` +
            `procedures (the cdp_Developer or cdp_Integration role grants them). ` +
            `${this.claims.LastWriteError ?? ''}`,
        );
    }

    /**
     * Warns at boot when this process cannot execute the claim procedure.
     *
     * The same check the scheduling engine runs for its lock sproc, and for the same reason: the
     * alternative is discovering it one refused claim at a time, in a log line that reads like a lost
     * race. Never throws — a dispatcher that cannot probe should still start and try.
     */
    private isGenerationRetired(generation: number): boolean {
        return generation <= this.purgedBeforeGeneration;
    }

    private async probeClaimPermission(): Promise<void> {
        let provider: IMetadataProvider | null = null;
        try {
            provider = await this.providerFactory.CreateProvider();
            // sys.fn_my_permissions is SQL Server-only; on other platforms a real problem still
            // surfaces at the first claim rather than as an error-shaped line at boot.
            if (!isSqlProbeProvider(provider) || provider.PlatformKey !== 'sqlserver') return;
            const rows = await provider.ExecuteSQL<{ permission_name: string }>(
                `SELECT permission_name FROM sys.fn_my_permissions(` +
                `'${provider.MJCoreSchemaName}.spTaskGraphClaimTask', 'OBJECT') WHERE permission_name = 'EXECUTE'`,
                [],
                { isMutation: false, description: 'TaskGraph claim permission probe' },
                this.contextUser,
            );
            if (!rows || rows.length === 0) {
                LogError(
                    `[TaskGraphDispatcher] The database principal lacks EXECUTE on ` +
                    `${provider.MJCoreSchemaName}.spTaskGraphClaimTask, so NO task will ever be claimed. ` +
                    `Grant the cdp_Developer or cdp_Integration role to the principal and restart.`,
                );
            }
        } catch {
            // A probe that cannot run is not itself a fault; the claim path reports the real thing.
        } finally {
            await this.safeReleaseProvider(provider);
        }
    }

    /**
     * Begins dispatching.
     *
     * Runs reconciliation FIRST, before accepting any new work. On a restart this instance may be
     * looking at tasks its own previous incarnation claimed and never released — reclaiming those
     * up front is what turns a crash from "work stranded forever" into "work resumes".
     */
    public async Start(): Promise<void> {
        // Capture stopSeq BEFORE waiting on an in-flight Stop() so a subsequent Stop() (e.g.
        // ShutdownRegistry.ShutdownAll() joining the same stopPromise) cancels this queued Start().
        const requestedStopSeq = this.stopSeq;
        while (this.stopPromise) {
            await this.stopPromise;
        }
        if (this.stopSeq !== requestedStopSeq || ShutdownRegistry.Instance.IsShuttingDown) {
            return;
        }
        if (this.running) {
            if (this.startupPromise) {
                await this.startupPromise;
            }
            return;
        }
        const generation = ++this.lifecycleGeneration;
        const startStopSeq = this.stopSeq;
        // Clear any polling latch left behind by a hung pass from a previous timed-out generation
        // so the restarted generation can poll immediately, while token-scoped cleanup prevents the
        // old pass's `finally` from clearing this generation's active poll (M4).
        this.activePollToken = null;
        this.polling = false;
        this.running = true;

        // Self-register rather than make each host remember to stop us. A dispatcher that keeps
        // polling through a graceful shutdown would claim work the process is about to abandon,
        // which is exactly the orphaned-claim state reconciliation exists to clean up.
        ShutdownRegistry.Instance.Register(this);

        const isCurrentGeneration = (): boolean =>
            this.running &&
            this.lifecycleGeneration === generation &&
            this.stopSeq === startStopSeq &&
            !ShutdownRegistry.Instance.IsShuttingDown;

        const startup = (async () => {
            LogStatus(`[TaskGraphDispatcher] Starting as instance '${this.config.InstanceID}'.`);
            await this.probeClaimPermission();
            if (!isCurrentGeneration()) {
                LogStatus(`[TaskGraphDispatcher] Stopped during startup probe; skipping reconciliation and sweep.`);
                return;
            }
            await this.Reconcile();
            if (!isCurrentGeneration()) {
                LogStatus(`[TaskGraphDispatcher] Stopped during startup reconciliation; skipping startup sweep.`);
                return;
            }
            // One wide pass over graphs that reached terminal without settling, mirroring what claim
            // reconciliation above already does for tasks. The realistic producer of a >24h-stale
            // unsettled graph is this process having been DOWN — an outage, a long deploy — which the
            // steady-state window cannot see and which would otherwise leave those runs parked forever.
            // Counted as a pass (R2-13). It settles graphs, delivers continuations and can start fresh
            // reinvoke turns, and it runs AFTER this instance registers for shutdown — so a `Stop()`
            // landing during it used to return immediately while the sweep carried on doing all of that
            // against a host that believed the dispatcher had stopped.
            this.activePasses++;
            try {
                // Server work, like every pass: see `pollOnce`.
                await ServerOperationScopeManager.Instance.RunAsServerWork(() => this.sweepUnsettledGraphs(UNSETTLED_STARTUP_WINDOW_HOURS));
            } finally {
                this.activePasses--;
            }

            // A `Stop()` (or a newer Start generation) LANDING DURING THE BOOT AWAITS MUST NOT BE
            // UNDONE HERE (R3-4 / M20).
            if (!isCurrentGeneration()) {
                LogStatus(`[TaskGraphDispatcher] Stopped during startup; not installing timers.`);
                return;
            }

            if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
            if (this.reconcileTimer) { clearInterval(this.reconcileTimer); this.reconcileTimer = null; }
            this.unregisterKick?.();
            this.unsubscribeWakeEvents?.();

            this.pollTimer = setInterval(() => {
                if (isCurrentGeneration()) void this.pollOnce();
            }, this.config.PollIntervalSeconds * 1000);
            this.unregisterKick = RegisterTaskGraphKick(() => {
                if (isCurrentGeneration()) this.Kick();
            });
            this.unsubscribeWakeEvents = this.subscribeToWakeEvents();
            // Do not wait a full interval for work that already exists (or is about to be submitted).
            this.Kick();
            this.reconcileTimer = setInterval(
                // Guarded HERE rather than inside `Reconcile` (R3-4). The defect is a stopped
                // instance's TIMER executing `ReleaseExpiredClaims` — a real UPDATE — forever; the
                // public method itself stays callable, because reconciling on demand before starting is
                // a legitimate use (IT74's crash-recovery check does exactly that) and a guard there
                // would silently no-op it, which is the class of failure this whole effort is about.
                () => { if (isCurrentGeneration()) void this.Reconcile(); },
                this.config.ReconciliationIntervalSeconds * 1000,
            );
            // Belt and suspenders: `Stop()` remains the real teardown, but an un-`unref`'d interval
            // keeps the event loop alive on its own, so a leaked instance can prevent process exit.
            this.pollTimer.unref?.();
            this.reconcileTimer.unref?.();
        })().finally(() => {
            if (this.startupPromise === startup) {
                this.startupPromise = null;
            }
        });
        this.startupPromise = startup;
        await startup;
    }

    /**
     * Stops accepting new work and waits for everything already started to finish.
     *
     * **"Everything" includes the timer passes, and that is the fix.** This waited only on
     * `inFlight` — the task executions — while a poll pass is a `void`-ed promise nothing held. So
     * `Stop()` returned while a pass was mid-flight, and that pass went on to settle graphs, emit
     * lifecycle frames and CLAIM NEW TASKS afterwards. Three consequences, all of them quiet:
     *
     *  - a `GraphSettled` frame arrived after every subscriber had gone, so the settlement was
     *    invisible to exactly the viewer watching for it;
     *  - a process shutting down claimed work it was about to abandon, leaving claims to expire —
     *    the orphaned-claim state reconciliation exists to clean up, manufactured by the shutdown;
     *  - the host reused the connection the moment `Stop()` resolved, and the still-running pass's
     *    statements collided with it (`Requests can only be made in the LoggedIn state`).
     *
     * A pass is bookkeeping for work that already happened, so it is DRAINED rather than cancelled:
     * abandoning one halfway is the crash window the unsettled sweep exists to rescue, and choosing
     * to open it on every clean shutdown would be perverse.
     *
     * Deliberately does NOT release the claims of running tasks on the way out: an abandoned claim
     * expires on its own, and releasing eagerly would hand a still-running task to another instance
     * mid-execution. Letting the TTL do it is the safer failure mode. A task claimed just as the stop
     * landed never started, so the pass that claimed it gives it back.
     */
    public async Stop(): Promise<void> {
        // Increment stopSeq synchronously on EVERY Stop() call (even when joining an active stopPromise)
        // so any Start() queued behind the first Stop() is invalidated by global shutdown.
        this.stopSeq++;
        if (this.stopPromise) {
            await this.stopPromise;
            return;
        }
        // Stop accepting new work immediately, while preserving lifecycleGeneration so in-flight
        // tasks keep renewing their leases throughout the graceful drain window (H8). Only tasks
        // still running AFTER the drain deadline expires have their generation retired (H9).
        const stopGeneration = this.lifecycleGeneration;
        this.running = false;
        this.unregisterKick?.();
        this.unregisterKick = null;
        this.unsubscribeWakeEvents?.();
        this.unsubscribeWakeEvents = null;
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        if (this.reconcileTimer) { clearInterval(this.reconcileTimer); this.reconcileTimer = null; }

        const stopWork = (async () => {
            // Short poll interval: a pass is usually milliseconds from done, and the old 250ms granularity
            // was most of the cost of stopping a dispatcher that had nothing left to do.
            const deadline = Date.now() + STOP_DRAIN_TIMEOUT_MS;
            if (this.startupPromise) {
                const remaining = Math.max(0, deadline - Date.now());
                let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
                try {
                    await Promise.race([
                        this.startupPromise.catch(() => undefined),
                        new Promise<void>((resolve) => {
                            timeoutHandle = setTimeout(resolve, remaining);
                        }),
                    ]);
                } finally {
                    if (timeoutHandle) clearTimeout(timeoutHandle);
                }
            }
            while ((this.activePasses > 0 || this.inFlight.size > 0) && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 25));
            }
            if (this.inFlight.size > 0) {
                // Retire ONLY tasks from stopGeneration or earlier; a subsequent Start() advances
                // lifecycleGeneration past purgedBeforeGeneration so new tasks keep heartbeating (H9).
                this.purgedBeforeGeneration = Math.max(this.purgedBeforeGeneration, stopGeneration);
                for (const [hbTaskID, entry] of [...this.heartbeats.entries()]) {
                    if (entry.generation <= stopGeneration) {
                        clearInterval(entry.handle);
                        this.heartbeats.delete(hbTaskID);
                    }
                }
                LogError(`[TaskGraphDispatcher] Stopped with ${this.inFlight.size} task(s) still in flight; their claims will now expire.`);
            }
            if (this.activePasses > 0) {
                // Loud, because from here on this instance writes to a database the host believes it has
                // finished with — the precise shape that produced connection-state errors downstream.
                LogError(`[TaskGraphDispatcher] Stopped with ${this.activePasses} pass(es) still running; their writes may land after shutdown.`);
            }
            // Drain auxiliary shutdown participants tied to this dispatcher (e.g. startup notification recovery).
            if (this.shutdownParticipants.size > 0) {
                const participants = [...this.shutdownParticipants];
                const remaining = Math.max(0, deadline - Date.now());
                let participantTimeout: ReturnType<typeof setTimeout> | null = null;
                try {
                    await Promise.race([
                        Promise.all(
                            participants.map((drain) =>
                                Promise.resolve()
                                    .then(() => drain())
                                    .catch((err) => {
                                        LogError(
                                            `[TaskGraphDispatcher] Shutdown participant threw (ignored): ${
                                                err instanceof Error ? err.message : String(err)
                                            }`,
                                        );
                                    }),
                            ),
                        ).then(() => undefined),
                        new Promise<void>((resolve) => {
                            participantTimeout = setTimeout(resolve, remaining);
                        }),
                    ]);
                } finally {
                    if (participantTimeout) clearTimeout(participantTimeout);
                }
            }
            // Drain any observer with async per-graph work (e.g. WorkflowEnrollmentTaskGraphObserver)
            // so queued TaskStarted/GraphSettled enrollment writes finish before shutdown returns.
            // Wrap in Promise.resolve().then(...) so synchronous throws inside Drain() are caught too.
            if (typeof this.observer?.Drain === 'function') {
                const observerRef = this.observer;
                const remaining = Math.max(0, deadline - Date.now());
                let drainTimeout: ReturnType<typeof setTimeout> | null = null;
                try {
                    await Promise.race([
                        Promise.resolve()
                            .then(() => observerRef.Drain?.())
                            .catch((err) => {
                                LogError(
                                    `[TaskGraphDispatcher] Observer Drain threw (ignored): ${
                                        err instanceof Error ? err.message : String(err)
                                    }`,
                                );
                            }),
                        new Promise<void>((resolve) => {
                            drainTimeout = setTimeout(resolve, remaining);
                        }),
                    ]);
                } finally {
                    if (drainTimeout) clearTimeout(drainTimeout);
                }
            }
            LogStatus(`[TaskGraphDispatcher] Stopped.`);
        })().finally(() => {
            if (this.stopPromise === stopWork) {
                this.stopPromise = null;
            }
        });
        this.stopPromise = stopWork;
        await stopWork;
    }

    /** Name shown in the shutdown drain log. */
    public readonly ShutdownName = 'TaskGraphDispatcher';

    /** {@link IShutdownable} — idempotent by way of `Stop`'s `running` guard. */
    public async Shutdown(): Promise<void> {
        await this.Stop();
    }

    /**
     * Reclaims expired claims and reports anomalies.
     *
     * Also enforces the two schema promises that previously had no enforcer anywhere: agent tasks
     * left `In Progress` with no claim are surfaced loudly rather than silently corrected, since
     * that shape indicates tampering or a bug and Record Changes already carries the audit trail.
     */
    public async Reconcile(): Promise<void> {
        this.activePasses++;
        try {
            // Server work, like every pass: see `pollOnce`.
            await ServerOperationScopeManager.Instance.RunAsServerWork(() => this.reconcileOnce());
        } finally {
            this.activePasses--;
        }
    }

    /**
     * Announces expired claims the sweep just released, so a viewer watching the graph sees "the
     * step's worker vanished and the engine requeued it" as it happens.
     *
     * Best-effort by contract: the release already succeeded and is the durable truth; a frame that
     * cannot be addressed (row unloadable, no parent) is dropped, never retried.
     */
    private async announceReclaims(provider: IMetadataProvider, released: readonly ReconciliationEvent[]): Promise<void> {
        if (!this.observer || released.length === 0) return;
        try {
            const idList = released.map((r) => `'${r.TaskID}'`).join(',');
            const rows = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; ParentID: string | null; Name: string }>(
                {
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `ID IN (${idList})`,
                    Fields: ['ID', 'ParentID', 'Name'],
                    ResultType: 'simple',
                    BypassCache: true,
                },
                this.contextUser,
            );
            for (const row of (rows.Success ? rows.Results : []) ?? []) {
                const graphID = row.ParentID ?? row.ID;
                this.emit({
                    Kind: 'ClaimChanged',
                    ParentTaskID: graphID,
                    OwnerUserID: await this.resolveOwner(provider, graphID),
                    TaskID: row.ID,
                    TaskName: row.Name,
                    ClaimEvent: 'reclaimed',
                });
            }
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not announce reclaimed task(s) (ignored): ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** The reconciliation body. Wrapped by {@link Reconcile} so `Stop()` can drain it. */
    private async reconcileOnce(): Promise<void> {
        let provider: IMetadataProvider | null = null;
        try {
            provider = await this.providerFactory.CreateProvider();
            const released = await this.claims.ReleaseExpiredClaims(provider, this.contextUser);
            // A released claim makes its step claimable again with no event in this process. The
            // release reports which tasks, not reliably which graphs, so every resting graph is read.
            if (released.length > 0) this.idleGraphs.WakeAll();
            const typeID = await this.workflowTaskTypeID(provider);
            const orphans = typeID ? await this.claims.FindOrphanedInProgress(provider, typeID, this.contextUser) : null;
            const orphansReported = this.reportOrphans(orphans);
            if (released.length > 0 || orphansReported > 0) {
                LogStatus(
                    `[TaskGraphDispatcher] Reconciliation: ${released.length} expired claim(s) released, ` +
                    `${orphansReported} orphaned task(s) reported.`,
                );
            }
            await this.announceReclaims(provider, released);
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Reconciliation failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            await this.safeReleaseProvider(provider);
        }
    }

    /**
     * Says once per orphaned step that it needs a person. Reconciliation finds the same orphans on
     * every pass until somebody resolves them, so repeating the line would only bury it.
     *
     * @param orphans this pass's orphans, or null when they could not be read, which changes nothing
     * @returns how many were reported for the first time
     */
    private reportOrphans(orphans: readonly ReconciliationEvent[] | null): number {
        if (!orphans) return 0;
        const current = new UUIDSet(orphans.map((o) => o.TaskID));
        for (const id of [...this.reportedOrphans]) {
            if (!current.Has(id)) this.reportedOrphans.Delete(id);
        }
        const unreported = orphans.filter((o) => !this.reportedOrphans.Has(o.TaskID));
        for (const orphan of unreported) {
            this.reportedOrphans.Add(orphan.TaskID);
            LogError(`[TaskGraph reconciliation] ${orphan.Action}: ${orphan.Detail}`);
        }
        return unreported.length;
    }

    /**
     * Run a pass now instead of waiting for the next poll tick.
     *
     * Submit calls this (via {@link KickTaskGraphDispatchers}) so a just-written graph is claimed
     * in milliseconds rather than up to {@link TaskGraphDispatcherConfig.PollIntervalSeconds}.
     */
    public Kick(): void {
        // A kick means something here just changed a graph — a submit, a retry, a resume, a waiting
        // step's signal. Which graph is not passed down, so every resting graph is read again.
        this.idleGraphs.WakeAll();
        void this.pollOnce();
    }

    /**
     * Wakes resting graphs when this process saves something a pass reads: a task (its own graph, or
     * the graph it heads) or a dependency, and any agent request — a person answering a Human step
     * changes nothing in `MJ: Tasks` until a pass settles it, so the request save is the only signal.
     * Saves in other processes raise no event here; the backoff cap bounds how late those are seen.
     *
     * @returns the unsubscribe function, called by `Stop()`.
     */
    private subscribeToWakeEvents(): () => void {
        const stop$ = new Subject<void>();
        MJGlobal.Instance.GetEventListener(false)
            .pipe(takeUntil(stop$))
            .subscribe((event) => {
                if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) return;
                this.wakeForEntityEvent(event.args as BaseEntityEvent);
            });
        return () => {
            stop$.next();
            stop$.complete();
        };
    }

    private wakeForEntityEvent(event: BaseEntityEvent | null | undefined): void {
        if (!event || (event.type !== 'save' && event.type !== 'delete' && event.type !== 'remote-invalidate')) return;
        const entityName = (event.baseEntity?.EntityInfo?.Name ?? event.entityName ?? '').trim().toLowerCase();
        if (entityName === 'mj: tasks' && event.baseEntity instanceof MJTaskEntity) {
            this.idleGraphs.Wake(event.baseEntity.ID);
            if (event.baseEntity.ParentID) this.idleGraphs.Wake(event.baseEntity.ParentID);
        } else if (entityName === 'mj: tasks' || entityName === 'mj: task dependencies' || entityName === 'mj: ai agent requests') {
            this.idleGraphs.WakeAll();
        }
    }

    /**
     * One dispatch pass: find claimable work, claim what fits under the concurrency cap, execute.
     *
     * Overlap-guarded — a pass that runs long simply skips the next tick rather than stacking, which
     * would otherwise let a slow database multiply in-flight work past the cap.
     *
     * Always server work (`ServerOperationScopeManager.RunAsServerWork`). {@link Kick} runs a pass in its
     * caller's async scope, and a caller inside a client's own CRUD request (a graph submitted from one)
     * would otherwise hand that request's boundary to every node the pass runs, so a node's save of a
     * Human step or an agent request would read as that person's own act.
     */
    private pollOnce(): Promise<void> {
        return ServerOperationScopeManager.Instance.RunAsServerWork(() => this.runPass());
    }

    private async runPass(): Promise<void> {
        if (!this.running || this.polling) return;

        // Capture generation, stop sequence, and a per-pass token BEFORE the first await so a
        // slow pre-stop scan resolving after restart cannot capture the new generation, claim
        // stale candidates, or clear the new generation's `polling` latch (M4).
        const pollGeneration = this.lifecycleGeneration;
        const pollStopSeq = this.stopSeq;
        const pollToken = Symbol('TaskGraphDispatcher.poll');
        const isCurrentPoll = (): boolean =>
            this.running &&
            this.lifecycleGeneration === pollGeneration &&
            this.stopSeq === pollStopSeq &&
            this.activePollToken === pollToken;

        this.activePollToken = pollToken;
        this.polling = true;
        this.activePasses++;
        // One pass, one read of each graph's debug state — see `readDebugState`.
        this.debugStateByGraph.clear();
        const passNumber = ++this.passCounter;
        let provider: IMetadataProvider | null = null;
        const pendingDeliveries: PendingContinuationDelivery[] = [];
        try {
            provider = await this.providerFactory.CreateProvider();
            // `isCurrentPoll()` is re-checked after every await from here on. The entry check above
            // only proves this generation was live when the tick fired; each await is a point where
            // `Stop` (and even a subsequent `Start`) can land.
            if (!isCurrentPoll()) return;

            // SETTLEMENT IS NOT GATED ON CAPACITY (R2-11).
            //
            // This used to return at `capacity <= 0` before reaching the rollup, so a handful of
            // wedged long-running tasks froze EVERYTHING for the whole instance: no settlement, no
            // skip or block propagation, no human-task settlement, no continuation delivery — for
            // graphs that had nothing to do with the tasks holding the slots. A per-task hang is an
            // accepted limitation; "one hung task stops every workflow on this host" is not, and the
            // two were the same line of code.
            //
            // Only CLAIMING consumes capacity, because only claiming starts work.
            const activeGraphs = await this.propagateAndRollup(provider, undefined, pendingDeliveries);
            if (!isCurrentPoll()) return;

            const capacity = this.config.MaxConcurrentTasks - this.inFlight.size;
            if (capacity <= 0) {
                this.observeIdleGraphs(activeGraphs, null);
                return;
            }

            const { tasks: candidates, stats } = await this.findClaimableTasks(provider, capacity, activeGraphs);
            if (!isCurrentPoll()) return;

            const claimedByGraph = new Map<string, number>();
            // The claim scan stops at `capacity`, so a full wave may have left eligible work unscanned.
            let claimScanFinished = candidates.length < capacity;
            for (const candidate of candidates) {
                const task = candidate.taskEntity;
                // Re-checked EVERY iteration, not once before the loop (R2-13 / M4). Claiming is
                // itself awaited, so a multi-task wave can straddle a `Stop` or restart.
                if (!isCurrentPoll()) break;
                if (this.inFlight.size >= this.config.MaxConcurrentTasks) break;
                const candidateGraphID = task.ParentID ?? task.ID;
                if (this.governance.IsLocallyPaused(candidateGraphID) && !IsFinallyAction(task)) continue;
                if (!(await this.claims.TryClaim(provider, task.ID, this.contextUser))) {
                    // A write that was REFUSED is not a lost race (#4575). Both return false, and
                    // reading the first as the second is what let a dispatcher skip every task in
                    // the table, forever, while logging nothing but "normal". Stop the wave: if this
                    // process cannot write claims, the next task will not go better either.
                    if (this.claims.LastWriteFailed) {
                        this.reportClaimsUnavailable();
                        claimScanFinished = false;
                        break;
                    }
                    // Another instance won the race, or the task is no longer Pending. Normal.
                    continue;
                }
                // Guard against a delayed TryClaim resolving after Stop() began (or after restart):
                // never launch execution for a stale claim. Nothing is running under it, so give it back
                // rather than leave the task unavailable until the lease runs out.
                if (!isCurrentPoll()) {
                    const released = await this.claims.ReleaseUnstartedClaim(provider, task.ID, this.contextUser);
                    LogStatus(
                        `[TaskGraphDispatcher] Stopped while claiming task ${task.ID}; ` +
                        (released ? 'returned it to Pending without running it.' : 'not running it, and its claim will expire.'),
                    );
                    break;
                }
                const graphID = task.ParentID ?? task.ID;
                claimedByGraph.set(graphID, (claimedByGraph.get(graphID) ?? 0) + 1);
                this.inFlight.add(task.ID);
                // Intentionally not awaited — the poll loop must keep dispatching while this runs.
                void this.executeClaimed(task.ID, candidate, pollGeneration).finally(() => {
                    this.inFlight.delete(task.ID);
                    // The step's outcome is what the graph was waiting for — read it on the next poll.
                    this.idleGraphs.Wake(graphID);
                });
            }

            if (!isCurrentPoll()) return;
            this.observeIdleGraphs(activeGraphs, claimScanFinished ? stats : null);

            // The engine's heartbeat, per watched graph: what was ready, what was held, what this
            // instance took. A stuck run is a strip of these ticking with nothing moving, which is
            // the honest visual of a stall — and the reason this frame exists.
            for (const [graphID, s] of stats) {
                if (!isCurrentPoll()) break;
                const ownerUserID = await this.resolveOwner(provider, graphID);
                if (!isCurrentPoll()) break;
                this.emit({
                    Kind: 'PassCompleted',
                    ParentTaskID: graphID,
                    OwnerUserID: ownerUserID,
                    PassNumber: passNumber,
                    EligibleCount: s.eligible,
                    HeldCount: s.held,
                    ClaimedCount: claimedByGraph.get(graphID) ?? 0,
                    InstanceInFlightCount: this.inFlight.size,
                });
            }
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Poll failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            try {
                await this.safeReleaseProvider(provider);
                provider = null;
                // Deliver continuations claimed during this pass AFTER releasing the pass provider
                // so a 1-lease ProviderFactory cannot deadlock when the deliverer mints its own
                // provider (M5). Kept inside activePasses so Stop() still drains them.
                await this.executePendingContinuationDeliveries(pendingDeliveries);
            } finally {
                if (this.activePollToken === pollToken) {
                    this.activePollToken = null;
                    this.polling = false;
                }
                this.activePasses--;
            }
        }
    }

    /**
     * Executes one claimed task on its own provider, heartbeating until it settles.
     *
     * A fresh provider per task is the point of `ProviderFactory`: parallel tasks must not share a
     * transaction scope or entity instances, or one task's work becomes visible inside another's.
     *
     * When `prehydrated` is supplied by `findClaimableTasks`, the task entity, parent graph metadata,
     * and upstream dependency outputs are already in memory from the poll pass — eliminating $3 + D$
     * redundant pre-execution database queries per claimed node.
     */
    private async executeClaimed(
        taskOrID: string | ClaimedTaskCandidate,
        prehydrated?: Partial<ClaimedTaskCandidate>,
        authorizedGeneration?: number,
    ): Promise<void> {
        const hydrated: Partial<ClaimedTaskCandidate> | undefined =
            typeof taskOrID === 'string' ? prehydrated : taskOrID;
        const taskID = typeof taskOrID === 'string'
            ? taskOrID
            : (taskOrID.taskId ?? taskOrID.ID ?? taskOrID.taskEntity.ID);
        const taskGeneration = authorizedGeneration ?? this.lifecycleGeneration;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let heartbeatStopped = false;
        let claimLost = false;
        let inFlightHeartbeat: Promise<void> | null = null;
        const stopHeartbeatTimer = (): void => {
            heartbeatStopped = true;
            if (heartbeat) {
                clearInterval(heartbeat);
                heartbeat = null;
            }
            const registered = this.heartbeats.get(taskID);
            if (registered && registered.generation === taskGeneration) {
                this.heartbeats.delete(taskID);
            }
        };
        const awaitInFlightHeartbeat = async (): Promise<void> => {
            if (inFlightHeartbeat) {
                const pending = inFlightHeartbeat;
                await pending.catch(() => undefined);
                if (inFlightHeartbeat === pending) {
                    inFlightHeartbeat = null;
                }
            }
        };
        const stopAndDrainHeartbeat = async (): Promise<void> => {
            stopHeartbeatTimer();
            await awaitInFlightHeartbeat();
        };
        const isStillAuthorized = (): boolean => !this.isGenerationRetired(taskGeneration) && !claimLost;
        const claimGuard: ClaimTransitionGuard = {
            IsStillAuthorized: isStillAuthorized,
            StopAndDrainHeartbeat: stopAndDrainHeartbeat,
        };
        if (this.isGenerationRetired(taskGeneration)) {
            LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} already retired before starting task ${taskID}; aborting.`);
            return;
        }
        let provider: IMetadataProvider | null = null;
        try {
            provider = await this.providerFactory.CreateProvider();
            if (this.isGenerationRetired(taskGeneration)) {
                LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired while acquiring provider for task ${taskID}; releasing provider.`);
                return;
            }

            let task: MJTaskEntity;
            const loadedFromDB = !hydrated?.taskEntity;
            if (hydrated?.taskEntity) {
                task = hydrated.taskEntity;
                if (task.ClaimedBy != null && task.ClaimedBy !== this.config.InstanceID) {
                    LogStatus(`[TaskGraphDispatcher] Task ${taskID} is claimed by '${task.ClaimedBy}', not '${this.config.InstanceID}'; aborting.`);
                    return;
                }
            } else {
                task = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
                if (!(await task.Load(taskID))) {
                    LogError(`[TaskGraphDispatcher] Claimed task ${taskID} could not be loaded.`);
                    return;
                }
                if (this.isGenerationRetired(taskGeneration)) {
                    LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired while loading task ${taskID}; aborting.`);
                    return;
                }
                if (task.Status !== 'In Progress' || task.ClaimedBy !== this.config.InstanceID) {
                    LogStatus(
                        `[TaskGraphDispatcher] Lost claim ownership on task ${taskID} before execution ` +
                        `(Status=${task.Status}, ClaimedBy=${task.ClaimedBy ?? 'null'}); aborting.`,
                    );
                    return;
                }
            }

            // Emitted after the claim is held, not before: a frame saying "started" for work another
            // instance actually took would be a lie a viewer cannot detect.
            const graphID = task.ParentID ?? taskID;
            const ownerUserID = await this.resolveOwner(provider, graphID);
            if (this.isGenerationRetired(taskGeneration)) {
                LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired while resolving owner for task ${taskID}; aborting.`);
                return;
            }

            heartbeat = setInterval(() => {
                if (
                    heartbeatStopped ||
                    inFlightHeartbeat ||
                    !provider ||
                    this.isGenerationRetired(taskGeneration)
                ) {
                    return;
                }
                const hbProvider = provider;
                const hbPromise = this.claims.HeartbeatWithOutcome(hbProvider, taskID, this.contextUser)
                    .then((outcome) => {
                        if (
                            heartbeatStopped ||
                            this.isGenerationRetired(taskGeneration)
                        ) {
                            return;
                        }
                        if (outcome === 'lost') {
                            claimLost = true;
                            stopHeartbeatTimer();
                            // Lost ownership — reconciliation reclaimed it, or a human intervened.
                            LogError(`[TaskGraphDispatcher] Lost claim on task ${taskID} while executing; another instance may take it over.`);
                            // Announced so a viewer sees "this step's worker lost its lease" the moment
                            // it happens instead of discovering it in a forensic query later — the R2-1
                            // wedge class, made visible.
                            this.emit({
                                Kind: 'ClaimChanged', ParentTaskID: graphID, OwnerUserID: ownerUserID,
                                TaskID: taskID, TaskName: task.Name,
                                ClaimEvent: 'heartbeat-lost', ClaimedBy: this.config.InstanceID,
                            });
                        } else if (outcome === 'error') {
                            // Transient SQL failure (deadlock, timeout, connection hiccup) — do NOT
                            // latch claimLost or stop renewing; keep the timer alive for the next tick.
                            LogWarning(
                                `[TaskGraphDispatcher] Transient heartbeat error on task ${taskID}; ` +
                                `keeping lease renewal active for next tick (${this.claims.LastWriteError ?? 'SQL error'}).`,
                            );
                        }
                    })
                    .catch((err) => {
                        if (
                            heartbeatStopped ||
                            this.isGenerationRetired(taskGeneration)
                        ) {
                            return;
                        }
                        LogWarning(
                            `[TaskGraphDispatcher] Heartbeat renewal threw on task ${taskID}; ` +
                            `keeping lease renewal active for next tick: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    })
                    .finally(() => {
                        if (inFlightHeartbeat === hbPromise) {
                            inFlightHeartbeat = null;
                        }
                    });
                inFlightHeartbeat = hbPromise;
            }, this.config.HeartbeatIntervalSeconds * 1000);
            // Registered so `Stop()` can silence timers belonging to timed-out generations — while
            // allowing draining tasks to keep renewing their leases until the drain deadline expires (H8/H9).
            // If this generation is already retired, stop the timer and return immediately through cleanup (H3).
            if (this.isGenerationRetired(taskGeneration)) {
                stopHeartbeatTimer();
                LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired before executing task ${taskID}; aborting.`);
                return;
            }
            this.heartbeats.set(taskID, { handle: heartbeat, generation: taskGeneration });

            this.emit({ Kind: 'TaskStarted', ParentTaskID: graphID, OwnerUserID: ownerUserID, TaskID: taskID, TaskName: task.Name, Status: 'In Progress' });
            this.emit({
                Kind: 'ClaimChanged', ParentTaskID: graphID, OwnerUserID: ownerUserID,
                TaskID: taskID, TaskName: task.Name,
                ClaimEvent: 'claimed', ClaimedBy: this.config.InstanceID,
                ClaimExpiresAt: new Date(Date.now() + this.config.ClaimTTLSeconds * 1000).toISOString(),
            });

            const dependencies = hydrated?.dependencyOutputs
                ? {
                    Outputs: hydrated.dependencyOutputs instanceof Map
                        ? hydrated.dependencyOutputs
                        : new Map(Object.entries(hydrated.dependencyOutputs)),
                    Upstream: hydrated.upstreamTasks ?? [],
                }
                : await this.loadDependencies(provider, taskID);
            // Recheck retirement and claim ownership after async hydration and right before running the task body (H3).
            if (!isStillAuthorized()) {
                LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired or claim lost during hydration for task ${taskID}; aborting before execution.`);
                return;
            }
            if (loadedFromDB && !hydrated?.dependencyOutputs) {
                if (!(await task.Load(taskID)) || task.Status !== 'In Progress' || task.ClaimedBy !== this.config.InstanceID) {
                    LogStatus(
                        `[TaskGraphDispatcher] Lost claim ownership on task ${taskID} during dependency hydration ` +
                        `(Status=${task.Status}, ClaimedBy=${task.ClaimedBy ?? 'null'}); aborting before execution.`,
                    );
                    return;
                }
                if (!isStillAuthorized()) {
                    LogStatus(`[TaskGraphDispatcher] Generation ${taskGeneration} retired after ownership recheck for task ${taskID}; aborting.`);
                    return;
                }
            }
            const dependencyOutputs = dependencies.Outputs;
            const nodeHydration = { ...hydrated, upstreamTasks: dependencies.Upstream };
            const parsed = ParseTaskInputPayload(taskID, task.InputPayload);
            let result: TaskBodyOutcome;
            if ('ErrorMessage' in parsed) {
                // Refused through the normal Failed path below, like runTaskBody's shape guard — never
                // run as though the node had no input.
                LogError(`[TaskGraphDispatcher] ${parsed.ErrorMessage}`);
                result = { Success: false, ErrorMessage: parsed.ErrorMessage };
            } else {
                const onProgress = this.nodeProgressEmitter(graphID, ownerUserID, taskID, task.Name);
                result = await this.runTaskBody(task, provider, parsed.Payload, dependencyOutputs, onProgress, nodeHydration);
            }

            // ONLY THE CONFIRMED OWNER MUTATES THE GRAPH (R2-10).
            //
            // The early-finish skips used to run BEFORE this, so a lapsed claim produced the worst
            // possible pair: the siblings were terminally Skipped and satisfying dependents, while
            // the completion was refused and the task re-ran on another instance — where it might
            // not end early at all. The graph would then be missing steps nobody decided to skip.
            //
            // Recording first costs a poll: the skips now land after the completion, so a rollup
            // that lands in between sees work still Pending and settles one pass later. That is a
            // delay; the other order was a wrong graph.
            //
            // A retryable failure is not an outcome yet. It goes back to Pending with its next
            // attempt on the row, so the retry survives this process and runs on whichever instance
            // is free once its moment comes — and nothing downstream reacts to a failure that may
            // still succeed.
            if (result.Paused) {
                // Keep lease renewal running throughout asynchronous pause accounting; drain
                // immediately before the guarded Pending transition inside persistPausedLoopTask (H4).
                await this.persistPausedLoopTask(provider, taskID, result, claimGuard);
                return;
            }
            const attemptAccounting = await this.buildAttemptAccounting(
                provider,
                graphID,
                hydrated?.parentTask ?? null,
                task,
                result,
            );
            const maxCost = this.parseConfiguration(task)?.policy?.maxCostUsd;
            const byteLimit = this.config.MaxTaskPayloadBytes ?? DEFAULT_DISPATCHER_CONFIG.MaxTaskPayloadBytes!;
            const output = result.Output == null ? null : JSON.stringify(result.Output);
            if (output && Buffer.byteLength(output, 'utf8') > byteLimit) {
                result = { ...result, Success: false, ResultCode: 'TASK_PAYLOAD_TOO_LARGE', Output: undefined,
                    ErrorMessage: `Output exceeds ${byteLimit} bytes. Store the result as an artifact and return its ID.` };
            } else if (maxCost !== undefined && attemptAccounting.CumulativeCostUsd > maxCost) {
                result = { ...result, Success: false, ResultCode: 'TASK_COST_EXCEEDED',
                    ErrorMessage: `Step cost ${attemptAccounting.CumulativeCostUsd} USD exceeded ${maxCost} USD.` };
            }
            if (!result.Success) {
                // Keep lease renewal running throughout asynchronous retry accounting & governance;
                // drain immediately before TryScheduleRetry inside scheduleRetryWithBillingAndGovernance (H4).
                const retryOutcome = await this.scheduleRetryWithBillingAndGovernance(
                    provider,
                    task,
                    hydrated?.parentTask ?? null,
                    result,
                    ownerUserID,
                    attemptAccounting,
                    claimGuard,
                );
                if (retryOutcome === 'scheduled' || retryOutcome === 'lost-ownership') {
                    return;
                }
            }
            const settledCostUsd = attemptAccounting.ShouldPersistGovernanceMetrics
                ? attemptAccounting.CumulativeCostUsd
                : undefined;
            const settledTokensUsed = attemptAccounting.ShouldPersistGovernanceMetrics
                ? attemptAccounting.CumulativeTokensUsed
                : undefined;
            const settledCostEvents = attemptAccounting.CumulativeCostEvents.length > 0
                ? attemptAccounting.CumulativeCostEvents
                : result.CostEvents;
            // Stop and drain any in-flight heartbeat BEFORE clearing the claim via CompleteClaimed
            // so a heartbeat tick cannot overlap completion / governance settlement and falsely
            // announce `heartbeat-lost` for the worker's own completed task.
            await stopAndDrainHeartbeat();
            const recorded = await this.claims.CompleteClaimed(
                provider,
                taskID,
                {
                    Status: result.Success ? 'Complete' : 'Failed',
                    OutputPayload: result.Output != null ? output : null,
                    ErrorMessage: result.ErrorMessage ?? null,
                    AgentRunID: result.AgentRunID ?? null,
                    Configuration: this.configurationWithRuntime(
                        task, result.PromptRunID, result.ActionLogID, result.Iterations, result.PayloadAtStart, result.IsOutputTainted,
                        result.ActionInput,
                        settledCostUsd,
                        settledTokensUsed,
                        null,
                        settledCostEvents,
                        attemptAccounting.ShouldPersistAttempts ? attemptAccounting.UpdatedAttempts : undefined,
                        attemptAccounting.PriorPromptRunIDs,
                        attemptAccounting.PriorAgentRunIDs,
                    ),
                },
                this.contextUser,
            );
            if (!recorded) {
                // The guarded write refused: the row changed underneath us (cancelled, reassigned,
                // or reclaimed). Deferring to whoever owns it now is correct — overwriting would
                // undo a newer, deliberate decision.
                LogError(`[TaskGraphDispatcher] Could not record outcome for ${taskID}; the task is no longer owned by this instance.`);
            } else {
                // Only announced when the guarded write actually landed. Announcing an outcome we
                // failed to persist would show a viewer a completion the database never recorded.
                this.emit({
                    Kind: result.Success ? 'TaskCompleted' : 'TaskFailed',
                    ParentTaskID: graphID,
                    OwnerUserID: ownerUserID,
                    TaskID: taskID,
                    TaskName: task.Name,
                    Status: result.Success ? 'Complete' : 'Failed',
                    ErrorMessage: result.Success ? undefined : (result.ErrorMessage ?? undefined),
                });

                // A prompt can end the workflow early and say why — honoured only now that this
                // instance is the confirmed owner of the outcome. The remaining tasks are Skipped
                // here so the graph settles Complete rather than looking abandoned with work left
                // Pending; a rollup that lands between the two simply settles one pass later.
                if (result.ChatMessage) {
                    await this.endGraphEarly(provider, task, result.ChatMessage);
                }

                await this.governance.RecordNodeSettlementAndEvaluate({
                    Provider: provider,
                    ContextUser: this.contextUser,
                    Parent: hydrated?.parentTask ?? null,
                    Task: task,
                    Success: result.Success,
                    CostUsd: settledCostUsd,
                    TokensUsed: settledTokensUsed,
                    AgentRunID: result.AgentRunID ?? task.AgentRunID ?? null,
                    PromptRunID: result.PromptRunID ?? null,
                    Iterations: result.Iterations,
                    CostEvents: settledCostEvents,
                    Observer: this.observer,
                    DebugStateCache: this.debugStateByGraph,
                });
            }
        } catch (e) {
            if (e instanceof TransientClaimVerificationError) {
                // Transient SQL error while verifying claim ownership during a guarded pause or
                // retry transition (after bounded retries rolled back cleanly). Do NOT call
                // CompleteClaimed({ Status: 'Failed' }): leave the task `In Progress` so its lease
                // expires and another worker reclaims it without destroying a healthy loop or
                // skipping remaining retries.
                LogError(`[TaskGraphDispatcher] ${e.message}; leaving task ${taskID} In Progress for lease-expiry reclaim.`);
                stopHeartbeatTimer();
                if (provider) {
                    const failedProvider = provider;
                    provider = null;
                    await this.safeReleaseProvider(failedProvider);
                }
                await awaitInFlightHeartbeat();
                return;
            }
            LogError(`[TaskGraphDispatcher] Execution failed for ${taskID}: ${e instanceof Error ? e.message : String(e)}`);
            // 1) Stop scheduling new heartbeats immediately.
            // 2) Unwind/release the failed execution provider FIRST (rolling back any abandoned
            //    transaction) so an in-flight heartbeat waiting on a 1-connection pool unblocks (M6).
            // 3) Drain the in-flight heartbeat before acquiring a fresh provider for failure persistence.
            stopHeartbeatTimer();
            if (provider) {
                const failedProvider = provider;
                provider = null;
                await this.safeReleaseProvider(failedProvider);
            }
            await awaitInFlightHeartbeat();
            let failureProvider: IMetadataProvider | null = null;
            try {
                failureProvider = await this.providerFactory.CreateProvider();
                await this.claims.CompleteClaimed(
                    failureProvider, taskID,
                    { Status: 'Failed', ErrorMessage: e instanceof Error ? e.message : String(e) },
                    this.contextUser,
                );
            } catch { /* already logged; nothing further to do */ } finally {
                await this.safeReleaseProvider(failureProvider);
            }
        } finally {
            stopHeartbeatTimer();
            if (provider) {
                const remainingProvider = provider;
                provider = null;
                await this.safeReleaseProvider(remainingProvider);
            }
            await awaitInFlightHeartbeat();
        }
    }

    /**
     * Applies failure propagation and parent rollup across every graph with active work, returning
     * the surviving non-terminal graphs so `findClaimableTasks` can reuse them without re-querying.
     *
     * All four decisions — what is eligible, what must block, what the parent status is, whether the
     * graph is wedged — are delegated to the pure algorithms, unchanged from Phase 1.
     */
    private async propagateAndRollup(
        provider: IMetadataProvider,
        graphIDs?: readonly string[],
        pendingDeliveries?: PendingContinuationDelivery[],
    ): Promise<GraphState[]> {
        const graphs = graphIDs ?? await this.findActiveGraphIDs(provider);
        if (!graphIDs) {
            // A set-aside graph that left the active set (another instance settled it) is never processed
            // here again, so its back-off entry would never clear.
            const active = new UUIDSet(graphs);
            for (const id of [...this.failedGraphs.Keys()]) {
                if (!active.Has(id)) this.failedGraphs.Delete(id);
            }
            for (const [id, failure] of [...this.sagaRowWriteFailures]) {
                if (!active.Has(failure.GraphID)) this.sagaRowWriteFailures.Delete(id);
            }
            for (const remembered of [this.unrecordedRaises, this.reportedNoRunner, this.reportedRequestNotSeen]) {
                for (const [stepID, { GraphID }] of [...remembered]) {
                    if (!active.Has(GraphID)) remembered.Delete(stepID);
                }
            }
            for (const id of this.idleGraphs.TrackedGraphIDs()) {
                if (!active.Has(id)) this.idleGraphs.Forget(id);
            }
        }
        // Only the poll skips resting graphs. An explicit list is a sweep that must look at each one.
        const now = Date.now();
        const survivingGraphs: GraphState[] = [];
        for (const parentID of graphs) {
            // ONE GRAPH'S FAILURE IS ITS OWN (S6). Anything this throws (an inactive submitter in the
            // saga's user resolution, an unreadable row) used to escape the loop and abort the whole
            // pass, on every instance, every poll: no graph anywhere settled, skipped or claimed.
            if (this.isBackingOffFailedGraph(parentID)) continue;
            if (!graphIDs && this.idleGraphs.IsResting(parentID, now)) continue;
            try {
                const live = await this.propagateAndRollupGraph(provider, parentID, pendingDeliveries);
                this.failedGraphs.Delete(parentID);
                if (live) survivingGraphs.push(live);
                else this.idleGraphs.Forget(parentID);
            } catch (e) {
                this.backOffFailedGraph(parentID, e);
            }
        }
        return survivingGraphs;
    }

    /**
     * The graph's waiting steps (External, Wait, provider-Human) that the graph has already reached.
     * One definition for the sweep that settles them and for {@link observeIdleGraphs}, which never
     * rests a graph holding one: their moments come by the clock, which no row change announces.
     */
    private reachedWaitingStepsOf(graph: GraphState): MJTaskEntity[] {
        return [...graph.entityById.values()].filter(
            (t) => t.Status === 'Pending' && t.ClaimedBy === WAITING_STEP_MARKER && WaitingStepKindOf(t) !== null,
        );
    }

    /**
     * Records this pass over each live graph with {@link idleGraphs}, so the next poll can skip the
     * ones nobody has touched.
     *
     * @param claimStats the per-graph stats of a claim scan that finished, or null when the pass did
     * not get to claim everything eligible (no capacity, or claims could not be written). A graph with
     * claimable work only waits for capacity, and capacity frees without any row of it changing, so a
     * graph must never rest on such a pass.
     *
     * A graph also never rests while something the next pass must retry would change no row: a pause
     * checkpoint not yet persisted, or a scheduled retry whose moment has passed on this clock but was
     * not claimed (the claim procedure decides on the DATABASE clock, which may be behind this one).
     * A graph that is settling cannot rest either, but it never gets here: every settlement-retry path
     * leaves it out of the live graphs.
     */
    private observeIdleGraphs(graphs: readonly GraphState[], claimStats: ReadonlyMap<string, unknown> | null): void {
        const now = Date.now();
        for (const graph of graphs) {
            const graphID = graph.parentTaskID;
            const canRest = claimStats !== null
                && claimStats.has(graphID)
                && this.reachedWaitingStepsOf(graph).length === 0
                && !this.governance.HasPendingPausePersistence(graphID)
                && !this.hasUnclaimedDueRetry(graph, now);
            this.idleGraphs.Observe(graphID, {
                Fingerprint: this.fingerprintGraph(graph),
                CanRest: canRest,
                NextDueAt: this.nextRetryDueAt(graph, now),
            }, now);
        }
    }

    /**
     * A digest of every row a pass read for the graph: the parent's status and last write, every field
     * of every child, and the edges. Any write by this dispatcher, another instance or a person changes
     * one of these, so an unchanged digest means an untouched graph.
     *
     * Two child fields are left out on purpose. A claim heartbeat (`spTaskGraphHeartbeat`) writes only
     * `ClaimExpiresAt`, and the update trigger then moves `__mj_UpdatedAt`; with either in the digest,
     * every heartbeat of a step running for an hour restarted the rest from the beginning.
     */
    private fingerprintGraph(graph: GraphState): string {
        const time = (d: Date | string | null | undefined): number => (d ? new Date(d).getTime() : 0);
        const hash = createHash('sha256');
        hash.update(`${graph.parent?.Status ?? ''}|${time(graph.parent?.__mj_UpdatedAt)}\n`);
        const children = [...graph.entityById.values()].sort((a, b) => a.ID.localeCompare(b.ID));
        for (const t of children) {
            const { ClaimExpiresAt: _heartbeat, __mj_UpdatedAt: _touched, ...fields } = t.GetAll();
            hash.update(`${JSON.stringify(fields)}\n`);
        }
        const edges = [...graph.rawDependencies].sort((a, b) => a.ID.localeCompare(b.ID));
        for (const d of edges) {
            hash.update(`${d.ID.toUpperCase()}|${time(d.__mj_UpdatedAt)}\n`);
        }
        return hash.digest('hex');
    }

    /** Whether a Pending, unclaimed step has a scheduled retry whose moment has passed on this clock. */
    private hasUnclaimedDueRetry(graph: GraphState, now: number): boolean {
        for (const t of graph.entityById.values()) {
            if (t.Status === 'Pending' && !t.ClaimedBy && t.NextAttemptAt && new Date(t.NextAttemptAt).getTime() <= now) return true;
        }
        return false;
    }

    /** The earliest future `NextAttemptAt` of the graph's Pending steps (epoch ms), or null. */
    private nextRetryDueAt(graph: GraphState, now: number): number | null {
        let earliest: number | null = null;
        for (const t of graph.entityById.values()) {
            if (t.Status !== 'Pending' || !t.NextAttemptAt) continue;
            const due = new Date(t.NextAttemptAt).getTime();
            if (due > now && (earliest === null || due < earliest)) earliest = due;
        }
        return earliest;
    }

    /** Whether a graph that threw is still inside its back-off on this instance. */
    private isBackingOffFailedGraph(parentID: string): boolean {
        const failed = this.failedGraphs.Get(parentID);
        return failed !== undefined && Date.now() < failed.RetryAt;
    }

    /**
     * Sets a graph whose processing threw aside for {@link FAILED_GRAPH_BACKOFF_MS}, so the other graphs
     * go on settling and claiming. Logged on the first failure of a streak only.
     */
    private backOffFailedGraph(parentID: string, error: unknown): void {
        const alreadyFailing = this.failedGraphs.Has(parentID);
        this.failedGraphs.Set(parentID, { RetryAt: Date.now() + FAILED_GRAPH_BACKOFF_MS });
        if (alreadyFailing) return;
        LogError(
            `[TaskGraphDispatcher] Graph ${parentID} could not be processed and is set aside for ` +
            `${FAILED_GRAPH_BACKOFF_MS / 1000}s; the other graphs continue. ${error instanceof Error ? error.message : String(error)}`,
        );
    }

    /**
     * {@link propagateAndRollup} for one graph: returns the graph when it is still live (so claiming can
     * reuse it), or `undefined` when it settled, emptied or is waiting on a retry.
     */
    private async propagateAndRollupGraph(
        provider: IMetadataProvider,
        parentID: string,
        pendingDeliveries?: PendingContinuationDelivery[],
    ): Promise<GraphState | undefined> {
        // Edge overrides apply to propagation exactly as they apply to claiming — a branch the
        // operator answered 'false' must cascade its skips here, not merely stop being claimed.
        // `loadGraphState` loads the parent row once and populates `debugStateByGraph` and
        // `ownerByParentID` from it, avoiding a separate `primeDebugStates` RunView round-trip.
        let graph = await this.loadGraphState(provider, parentID);
        if (graph.nodes.length === 0) return undefined;
        const debug = await this.readDebugState(provider, parentID);

        // Human steps are only swept when the loaded graph actually contains at least one
        // non-terminal Human task. When a graph has 0 pending human tasks (99% of graphs), this
        // check short-circuits in memory with 0 DB queries instead of running 3 RunViews per graph.
        // A Human step handed to a plugged-in provider is a WAITING step, not an inbox step: it has no
        // request for these sweeps to settle, expire or re-raise.
        const pendingHumanTasks = [...graph.entityById.values()].filter(
            (t) => t.Status === 'Pending' && IsHumanTask(t) && !IsProviderHumanTask(t),
        );
        if (pendingHumanTasks.length > 0) {
            await this.expireOverdueRequests(provider, parentID, pendingHumanTasks);
            const settledHumanCount = await this.settleAnsweredHumanTasks(provider, parentID, pendingHumanTasks);
            await this.reconcileWaitingHumanTasks(provider, parentID, pendingHumanTasks);
            if (settledHumanCount > 0) {
                // Re-evaluate conditional edges and skip/block cascades now that a human step's
                // answer and status have landed, reusing the already-loaded parent task.
                graph = await this.loadGraphState(provider, parentID, debug, graph.parent);
                if (graph.nodes.length === 0) return undefined;
            }
        }

        // Waiting steps (External, Wait, provider-Human) the graph has already reached: complete the
        // waits whose moment has come, apply held signals, fail what is past its deadline. Same
        // in-memory short-circuit as the human sweep — a graph with none costs no query.
        const reachedWaitingSteps = this.reachedWaitingStepsOf(graph);
        if (reachedWaitingSteps.length > 0) {
            const settledWaiting = await this.waitingSteps.Sweep(provider, parentID, reachedWaitingSteps);
            if (settledWaiting > 0) {
                graph = await this.loadGraphState(provider, parentID, debug, graph.parent);
                if (graph.nodes.length === 0) return undefined;
            }
        }

        // SKIPS FIRST — before blocking, before eligibility. A task whose gating predecessors
        // are all Skipped is simultaneously "eligible" (Skipped satisfies a prerequisite) and
        // "to be skipped"; deciding eligibility first would dispatch the branch nobody took.
        //
        // `unreachableTaskIDs` seeds this too, and that is a correction (R6). A target whose only
        // route in was an ordinary conditional edge that evaluated DEFINITELY FALSE is a branch
        // that was not taken — semantically identical to an XOR loser — yet it used to settle
        // `Blocked`. That made `Blocked` mean two unrelated things: "the workflow chose another
        // route" and "something upstream broke". A reader cannot tell those apart, so every
        // conditional workflow looked half-failed and people went hunting for bugs that did not
        // exist. `Blocked` is now reserved for FAILURE-driven unsatisfiability.
        // Computed once in `loadGraphState` so the claim filter sees the same set this pass is
        // about to write — see R2-14 there.
        const toSkip = graph.cascadeSkipTaskIDs;
        const skippedByRoute: string[] = [];
        for (const taskID of toSkip) {
            const entity = graph.entityById.get(taskID);
            if (!entity || entity.Status !== 'Pending') continue;
            // The in-memory check above is a cheap pre-filter; the guard that matters is IN the
            // statement (R3-1's audit item). This snapshot was loaded at the top of the pass and
            // a task can be claimed and started before its skip write lands — R2-14 closed that
            // window for the claim filter, and this closes it for the write itself.
            const skipTypeID = await this.workflowTaskTypeID(provider);
            if (skipTypeID && await this.claims.TrySkipPending(provider, taskID, skipTypeID, this.contextUser)) {
                entity.Status = 'Skipped';
                skippedByRoute.push(taskID);
                LogStatus(`[TaskGraphDispatcher] Skipped '${entity.Name}' (${taskID}) — another branch was taken.`);
                // Announced separately from TaskBlocked because it means something different to
                // a viewer: nothing went wrong, this route simply was not the one chosen.
                this.emit({
                    Kind: 'TaskSkipped',
                    ParentTaskID: parentID,
                    OwnerUserID: await this.resolveOwner(provider, parentID),
                    TaskID: taskID,
                    TaskName: entity.Name,
                    Status: 'Skipped',
                });
                // Keep the in-memory graph consistent so the blocking pass below and the rollup
                // both see the skip rather than a stale Pending.
                const node = graph.nodes.find((n) => n.id === taskID);
                if (node) node.status = 'Skipped';
            }
        }

        // A human step reached by a route the workflow did not take has the same zombie request
        // as one skipped by an early finish (R2-10): notified, `Requested` forever, and invisible
        // to the settle and expiry sweeps because they filter on Pending tasks and this one is
        // not Pending any more. Same treatment, different reason.
        await this.withdrawOpenRequests(
            provider, skippedByRoute, 'The workflow took a different route, so this step is no longer needed.',
        );

        // Only failure-driven unsatisfiability reaches here now; not-taken branches were skipped
        // above. A task already Skipped is left alone rather than overwritten — the two passes
        // must not fight over the same row.
        const toBlock = [...ComputeTasksToBlock(graph.nodes, graph.edges, graph.handledFailureIDs)]
            .filter((id) => !toSkip.has(id));
        for (const taskID of toBlock) {
            const entity = graph.entityById.get(taskID);
            if (!entity) continue;
            entity.Status = 'Blocked';
            // A workflow step's status is the dispatcher's (`MJTaskEntityServer`), so the write runs in its scope.
            if (await this.saveWithRuntimeAuthority(entity)) {
                const node = graph.nodes.find((n) => n.id === taskID);
                if (node) node.status = 'Blocked';
                LogStatus(`[TaskGraphDispatcher] Blocked '${entity.Name}' (${taskID}) — a dependency can never be satisfied.`);
                // Worth announcing on its own: a blocked step is the one outcome a viewer would
                // otherwise see as a task that simply never starts.
                this.emit({
                    Kind: 'TaskBlocked',
                    ParentTaskID: parentID,
                    OwnerUserID: await this.resolveOwner(provider, parentID),
                    TaskID: taskID,
                    TaskName: entity.Name,
                    Status: 'Blocked',
                });
            }
        }

        const saga = await this.coordinateSagaCompensation(provider, parentID, graph, debug);
        graph = saga.Graph;

        // Holds are passed in, or the detector reports a held graph as healthy: a held target's
        // gating edge is still live and its origin Complete, so ComputeEligibleTasks counts it
        // as eligible and "something is eligible" reads as "not stalled". A graph waiting
        // forever on a broken condition then produced no diagnostics at all.
        if (IsGraphStalled(graph.nodes, graph.edges, graph.holdTaskIDs)) {
            LogError(`[TaskGraphDispatcher] Graph ${parentID} is stalled: pending work with no satisfiable path.`);
        }

        // Reuse the in-memory `graph` (whose `nodes` and `entityById` were updated in-place as
        // skips and blocks landed) and its pre-loaded `graph.parent` instead of reloading the
        // graph state and parent task a second time.
        const rollup = this.rollupWhileCompensating(ComputeParentRollup(graph.nodes, graph.handledFailureIDs), saga.Pending);
        let parent = graph.parent;
        if (!parent) {
            const fallbackParent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (!(await fallbackParent.Load(parentID))) return undefined;
            parent = fallbackParent;
            graph.parent = parent;
        }
        // A graph starts when its first step does.
        //
        // `StartedAt` is stamped by the CLAIM, and a parent is never claimed — it is a container,
        // not a unit of work — so the graph row carried no start time even after it completed.
        // A settled workflow therefore reported a CompletedAt with no beginning: it sorted as
        // "not started" in the run tree, showed no timestamp, and no duration could be computed
        // for the thing whose duration people actually ask about.
        //
        // Taken from the earliest child rather than from the clock, because that is when work
        // genuinely began — a graph can sit Pending for a long time between submission (already
        // recorded as CreatedAt) and a dispatcher picking up its first task.
        // Column-scoped for the same reason the terminal write is: a full-row save here would
        // carry this instance's `InputPayload` snapshot and could erase a continuation marker
        // another instance had just claimed. Guarded on `StartedAt IS NULL`, so calling it on
        // every pass is free.
        const earliestChildStart = this.earliestStart(graph.entityById);
        if (parent.StartedAt == null && earliestChildStart != null) {
            await this.claims.TryStampParentStart(provider, parentID, earliestChildStart, this.contextUser);
            parent.StartedAt = earliestChildStart;
        }

        // THE TERMINAL WRITE IS GUARDED AND COLUMN-SCOPED, not a full-row save.
        //
        // `GenerateSaveSQL` sends every updateable column on every save, so a full-row save
        // carries the whole in-memory snapshot — including `InputPayload`, where the continuation
        // marker lives. Two instances both compute the terminal rollup; if one claims the marker
        // and the other then saves its pre-marker snapshot, the marker is ERASED and the
        // settlement delivers twice. For `reinvoke` that is a second billed agent turn.
        //
        // Guarding on "not already terminal" also makes the write idempotent across the
        // re-entrant settle path below, and replaces an unchecked `Save()` whose failure left the
        // graph active — re-emitting frames and recomputing cost every poll, forever.
        if (rollup.outcome === 'settled') {
            const settled = await this.claims.TrySettleParent(
                provider, parentID, rollup.status, rollup.percentComplete, this.contextUser,
            );
            if (!settled && !TERMINAL_TASK_STATUSES.has(parent.Status)) {
                // Neither "already terminal" nor a successful write: the statement failed. Leave
                // the graph active so the next pass retries rather than settling on a status the
                // database never accepted. Re-queued explicitly, because a failed write is
                // exactly the case where the row's own timestamp does not advance.
                LogError(`[TaskGraphDispatcher] Could not write terminal status for graph ${parentID}; leaving it active to retry.`);
                this.keepRetryingSettlement(parentID);
                return undefined;
            }
            parent.Status = rollup.status;
        } else {
            if (parent.Status !== rollup.status || parent.PercentComplete !== rollup.percentComplete) {
                // Guarded and column-scoped for the same reason the terminal write is — and the race
                // here needs no exotic timing. This instance may have computed a non-terminal rollup
                // from a snapshot taken before another instance settled the graph; a full-row save
                // would then REVERT the status and erase the continuation marker with it, and the
                // next pass would settle and deliver a second time. See TryUpdateParentProgress.
                await this.claims.TryUpdateParentProgress(
                    provider, parentID, rollup.status, rollup.percentComplete, this.contextUser,
                );
            }
            return graph;
        }

        if (rollup.outcome === 'settled') {
            if (graph.parentMetadata?.dispatchMode === 'Queue' || graph.parentMetadata?.callerNotification) {
                const outcome = TerminalOutcomeFromTaskStatus(rollup.status);
                if (outcome) {
                    const failedNode = graph.nodes.find((n) => n.status === 'Failed');
                    const firstError = (failedNode ? graph.entityById.get(failedNode.id)?.ErrorMessage : undefined) ?? parent.ErrorMessage ?? undefined;
                    await TaskGraphCallerNotificationService.Instance.RecordTerminalNotification({
                        ParentTaskID: parentID,
                        WorkflowName: parent.Name,
                        TerminalOutcome: outcome,
                        ErrorMessage: firstError,
                        Provider: provider,
                        ContextUser: this.contextUser,
                    });
                }
            }
            // ANNOUNCE ONCE PER PROCESS, RETRY THE REST (R2-12). Layout and the frame are
            // idempotent facts about a finished graph; the cost, lifecycle and delivery writes
            // below are the ones re-entry exists to retry. Without this split, a graph that keeps
            // failing to settle re-persisted geometry and re-emitted the same frame every poll
            // for the whole rescue window.
            if (!this.announcedSettlements.Has(parentID)) {
                // Geometry is settled once, here, so every viewer of this run agrees on it.
                await this.persistComputedLayout(graph);
                // Emitted before the continuation is delivered, and outside its once-only guard: a
                // viewer watching the run should learn it finished whether or not this instance is
                // the one that wins the delivery CAS.
                this.emit({
                    Kind: 'GraphSettled',
                    ParentTaskID: parentID,
                    OwnerUserID: await this.resolveOwner(provider, parentID),
                    Status: rollup.status,
                    CompletedCount: graph.nodes.filter((n) => n.status === 'Complete').length,
                    TotalCount: graph.nodes.length,
                });
                this.announcedSettlements.Add(parentID);
            }
            // READ-ONLY GATE, before any write to the submitting run's half (R2-2).
            //
            // A graph can settle before the run that submitted it has parked at all. `BaseAgent`
            // sets `Paused` in `finalizeAgentRun`, AFTER the graph is durable and dispatchable —
            // so a fast graph finishes first, and both writes below then land wrong: the
            // lifecycle write silently returns (its guard is `Status === 'Paused'`), and the cost
            // write is overwritten moments later by finalize's own full-row save, which carries
            // the in-memory nulls it had before the dispatcher wrote anything.
            //
            // Deferring the whole half — rather than doing the parts that happen to work — is
            // what keeps the marker honest: nothing below claims it, so the graph stays
            // terminal-and-undelivered and the rescue sweep brings it back next pass, by which
            // time finalize has parked the run and both writes land.
            const readiness = await this.submittingRunReadiness(provider, parent);
            if (readiness.Verdict === 'defer') { this.keepRetryingSettlement(parentID); return undefined; }

            // A settled graph will not produce another verdict, claim or progress report, so the
            // per-graph observability caches for it are dead weight from here. Unbounded, they
            // are a slow leak in a process that runs for weeks — one that grows with every
            // workflow the server has ever seen rather than with anything live. (A deferred
            // settlement below repopulates them naturally on the retry pass.)
            this.forgetGraphObservability(parentID);
            // R3-8: the rollup gets a verdict, and a TRANSIENT failure defers exactly as a
            // failed lifecycle write does. Continuing past one would settle the run and claim
            // the marker, which permanently excludes the graph from the rescue sweep — making
            // the rollup's own "retrying on a later settlement" log a promise it could not keep.
            // Permanent refusals (truncated tree, graph not in the tree) proceed as before:
            // those do not clear on their own, and deferring on them would stall forever.
            if (await this.rollUpCostToSubmittingRun(provider, parent) === 'failed-transient') {
                this.keepRetryingSettlement(parentID);
                return undefined;
            }
            // Deliberately AFTER the rollup and OUTSIDE its refusal paths. The rollup declines
            // to write a number it cannot stand behind — a truncated tree, an unreachable graph
            // — and every one of those returns early. If the run's lifecycle were settled in
            // there, a refused rollup would strand the run parked forever, which is a far worse
            // failure than a missing cost figure. Cost and lifecycle are separate concerns with
            // separate failure modes, so they get separate writes.
            if (await this.settleSubmittingRun(provider, parent, rollup.status) === 'defer') {
                // The lifecycle write did not land. Delivering now would claim the marker and
                // make this the LAST pass to look at the graph — leaving the run Paused forever,
                // which is the exact permanence R2-2 removes. Leave the marker unset and retry.
                this.keepRetryingSettlement(parentID);
                return undefined;
            }
            if (await this.deliverContinuation(provider, parent, graph, readiness.SubmitterCancelled, pendingDeliveries)) {
                // Delivered, expired, or lost the CAS to a peer — every one of those means this
                // graph is somebody's finished business and needs nothing further from here.
                this.retryingSettlement.delete(parentID);
                this.announcedSettlements.Delete(parentID);
                this.undeliverableDeferredToPeer.Delete(parentID);
            } else if (!this.continuationDeliverer) {
                // This instance cannot deliver because it has no continuation deliverer. Settlement,
                // cost rollup, and submitting-run lifecycle updates have all completed; leave the
                // marker unset for a capable peer without re-queuing or re-running the cost tree on
                // every poll tick until the delivery window expires.
                this.retryingSettlement.delete(parentID);
                this.undeliverableDeferredToPeer.Set(parentID, { CompletedAt: parent.CompletedAt ?? new Date() });
            } else {
                this.keepRetryingSettlement(parentID);
            }
        }
        return undefined;
    }

    /**
     * Credits a finished graph's spending back to the agent run that submitted it.
     *
     * **Why this cannot happen during the run.** `BaseAgent` totals a run by walking its steps in
     * memory at finalization — but a submitting run *ends at submission*. Submit-and-detach is the
     * point: the run returns as soon as the graph is durable, and the graph executes afterwards,
     * possibly minutes later on a different instance. At the moment the run computes its totals the
     * spending has not happened yet, so there is nothing to count. The only place the number can be
     * known is here, when the graph settles.
     *
     * **Why the `…Rollup` columns and not the plain ones.** `AIAgentRun` has carried six `…Rollup`
     * columns since v3 that nothing has ever written — they exist for exactly this distinction:
     *
     * - `TotalCost` — what the run itself spent. For a Flow agent that is genuinely near zero: it
     *   compiled a graph and handed it off. This value is already final and is never rewritten here,
     *   so nothing that reads it today changes meaning, and no guardrail that already evaluated
     *   against it is retroactively falsified.
     * - `TotalCostRollup` — the run plus everything it caused. Provisional until the graph settles,
     *   which is now.
     *
     * **The tree is the authority; these columns are its settlement-time cache.** The total is a SUM
     * over `GetAgentRunTree`, not arithmetic of its own. The previous version walked the graph's
     * child tasks and added each one's agent run, which was wrong in two ways that no test could
     * see: a `Prompt` task has no agent run at all, so every prompt step's spend was simply missing;
     * and it read each nested run's `…Rollup ?? …Total`, mixing a descendant-inclusive number with an
     * own-spend one and depending on whether that nested graph happened to have settled yet. The
     * tree already models every one of those cases — it reaches prompt runs through
     * `Configuration.runtime.promptRunID`, and it descends into nested runs and their graphs
     * structurally — so summing it cannot disagree with what the run viewer shows, because it IS
     * what the run viewer shows.
     *
     * **This refuses rather than guesses.** A tree that failed to load, hit the depth cap, or does
     * not contain the settling graph would still produce a number — a lower bound. Writing one would
     * put an authoritative-looking total in a column every cost surface reads. Each of those cases
     * logs and leaves the column alone, so `?? TotalCost` keeps its honest meaning: not settled.
     *
     * A graph with no submitting run (a scheduled job, a remote-operation caller) simply has nobody
     * to credit — its own Task rows still carry the truth, and this returns quietly.
     */
    private async rollUpCostToSubmittingRun(
        provider: IMetadataProvider,
        parent: MJTaskEntity,
    ): Promise<RollupVerdict> {
        const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
        if (!meta.submittedByAgentRunID) return 'landed';
        const runID = meta.submittedByAgentRunID;

        try {
            const runQuery = asRunQueryProvider(provider);
            if (!runQuery) {
                // Permanent for this host: a provider that cannot run queries will not grow the
                // ability on the next pass, so deferring would stall the graph forever.
                LogError(`[TaskGraphDispatcher] Cannot roll up cost for run ${runID}: provider cannot run queries.`);
                return 'refused-permanent';
            }

            const tree = await LoadAgentRunTree(runID, runQuery, this.contextUser);

            // Each of these means the sum would be a LOWER BOUND, and the column's whole contract is
            // that it equals the tree. A known-low number presented as a total is worse than no
            // number: the readers all fall back to TotalCost when this is null, which at least
            // *says* it is the run's own spend rather than claiming to be the whole story.
            //
            // Refusing is NOT the same as leaving the column alone. A run that submitted two graphs
            // has a rollup from the first; if the second cannot be summed, the first graph's total
            // sits in the authoritative column excluding work that has since happened — stale, not
            // absent, and `?? TotalCost` cannot save a reader from a non-null wrong number. So a
            // refusal CLEARS it, restoring the fallback's honest meaning: not settled.
            if (tree.ErrorMessage || !tree.Root) {
                // TRANSIENT — nothing cleared (R2-15), and now nothing delivered either (R3-8).
                //
                // R2-15 stopped this path erasing a correct total. What it did not stop was the pass
                // CONTINUING: settlement flipped the run terminal and delivery claimed the marker,
                // which permanently excludes the graph from the rescue sweep — so this function's
                // own promise of "retrying on a later settlement" was structurally impossible to
                // keep. One transient DB error, no interleaving, and a multi-graph run kept a wrong
                // non-null authoritative total forever while a first-graph run stayed null.
                LogError(
                    `[TaskGraphDispatcher] Could not load the run tree for ${runID} to roll up graph ` +
                    `${parent.ID}: ${tree.ErrorMessage ?? 'the run tree came back empty'}. Leaving any ` +
                    `existing rollup alone and deferring settlement so a later pass can retry.`,
                );
                return 'failed-transient';
            }
            if (tree.Truncated) {
                // PERMANENT: the tree is genuinely too deep, and it will be just as deep next pass.
                await this.clearStaleRollup(provider, runID,
                    `the run tree hit the depth cap, so any total would silently under-report ` +
                    `(graph ${parent.ID} still carries its own costs)`);
                return 'refused-permanent';
            }
            // The graph that just settled must appear in the tree. If it does not, the tree stopped
            // at the run — the submitting step never recorded its parentTaskID — and the sum is
            // merely the run's own spend wearing the name of a rollup. That is precisely the silent
            // under-count this rewrite exists to remove, so it is reported rather than written.
            if (!this.treeContainsGraph(tree.Root, parent.ID)) {
                // PERMANENT: a missing parentTaskID link is a fact about how the graph was
                // submitted, not a condition that clears on its own.
                await this.clearStaleRollup(provider, runID,
                    `graph ${parent.ID} is not reachable from it, so the tree cannot see the work. ` +
                    `Did the submitting step record parentTaskID?`);
                return 'refused-permanent';
            }

            const totals = SumAgentRunTreeCost(tree.Root);



            // Assignment, never accumulation. The tree already contains the run's own spend as its
            // ROOT node, and it reads own-cost everywhere, so recomputing from scratch on every
            // settlement lands on the same answer — which is what makes this safe to call again when
            // a second graph settles, or when the terminal check is re-evaluated after a HITL wait.
            //
            // COLUMN-SCOPED (C4). A full-row save here carried a whole snapshot of the run, and two
            // instances entering the settled branch for one graph is by design — so a peer's rollup,
            // loaded before this instance settled the run, would write `Paused` back over
            // `Completed` along with everything else it had read.
            if (!(await this.claims.TrySetRunCostRollup(provider, runID, totals, this.contextUser))) {
                LogError(`[TaskGraphDispatcher] Could not record graph cost against run ${runID}.`);
                return 'failed-transient';
            }

            LogStatus(
                `[TaskGraphDispatcher] Credited graph ${parent.ID} to run ${runID}: ` +
                `${tree.Rows.length} node(s), ${totals.Tokens} token(s), cost ${totals.Cost}.`,
            );
        } catch (e) {
            // A failed rollup must never fail the graph. The work finished; only the accounting for
            // it is missing, and a graph marked Failed because its cost could not be summed would be
            // a far worse lie than a cost of null.
            // A throw is transient by default: nothing here proves the condition will persist, and
            // the cost of being wrong in this direction is one deferred pass rather than a
            // permanently wrong authoritative total.
            LogError(`[TaskGraphDispatcher] Cost rollup failed for graph ${parent.ID}: ${e instanceof Error ? e.message : String(e)}`);
            return 'failed-transient';
        }
        return 'landed';
    }

    /**
     * Clears a rollup that can no longer be trusted, and says why.
     *
     * **Why clear rather than leave.** The four `…Rollup` columns are a cache of the run tree, and
     * every reader treats a value there as the total. When the tree cannot be summed, any value
     * already in the column was computed from an EARLIER settlement — it excludes the graph that
     * just finished, so it is not merely incomplete, it is a wrong total presented as a right one.
     * `?? TotalCost` protects a reader from null, not from stale.
     *
     * Nulling restores the invariant this whole design rests on: **when the column is present, it
     * equals the tree.** Absent means not settled, which is exactly what a reader should conclude.
     * A run with no rollup yet is untouched — there is nothing stale to clear, and writing nulls
     * over nulls would churn Record Changes for nothing.
     */
    private async clearStaleRollup(provider: IMetadataProvider, runID: string, reason: string): Promise<void> {
        LogError(`[TaskGraphDispatcher] Not recording cost for run ${runID}: ${reason}.`);
        try {
            const run = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
            if (!(await run.Load(runID))) return;
            if (run.TotalCostRollup == null && run.TotalTokensUsedRollup == null) return;   // nothing stale

            run.TotalCostRollup = null;
            run.TotalTokensUsedRollup = null;
            run.TotalPromptTokensUsedRollup = null;
            run.TotalCompletionTokensUsedRollup = null;
            if (!(await run.Save())) {
                LogError(
                    `[TaskGraphDispatcher] Could not clear the now-stale rollup on run ${runID}: ` +
                    `${run.LatestResult?.CompleteMessage ?? 'unknown error'}. It still shows a total that ` +
                    `excludes the graph that just settled.`,
                );
                return;
            }
            LogStatus(
                `[TaskGraphDispatcher] Cleared the rollup on run ${runID}: it was computed before this ` +
                `graph settled and can no longer be recomputed, so it would have under-reported.`,
            );
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not clear the rollup on run ${runID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Whether the settling graph is actually reachable from the submitting run's tree.
     *
     * Matched on the graph's parent Task id, which is the node the `TaskGraph` member of the query
     * emits. A run that submitted a graph but recorded no `parentTaskID` produces a tree that stops
     * at the run — structurally indistinguishable, at the SUM, from a run that never dispatched
     * anything. This is the check that tells those two apart.
     */
    private treeContainsGraph(root: AgentRunTreeNode, parentTaskID: string): boolean {
        for (const node of WalkAgentRunTree(root)) {
            if (node.NodeType === 'TaskGraph' && UUIDsEqual(node.NodeID, parentTaskID)) return true;
        }
        return false;
    }

    /**
     * Ends a graph early because a prompt said the work is finished.
     *
     * **Why `Skipped` and not `Cancelled`.** Nothing went wrong and nobody intervened — the workflow
     * reached its own conclusion before running every drawn step, which is exactly what a reasoning
     * step is for. `Cancelled` would tell a reader someone stopped it; `Skipped` says these routes
     * were not taken, which is true and already the vocabulary the fork machinery uses.
     *
     * The message is written to the parent so the graph carries its own answer, rather than the
     * answer living only on the step that produced it.
     */
    private async endGraphEarly(provider: IMetadataProvider, task: MJTaskEntity, message: string): Promise<void> {
        if (!task.ParentID) return;
        try {
            LogStatus(`[TaskGraphDispatcher] '${task.Name}' ended the workflow early: ${message}`);

            // DECLARE BEFORE MUTATING (R3-1).
            //
            // The early finish is decided by one task's result and known to nothing else: skip seeds
            // come from durable condition and exclusive-group state, so no claim filter anywhere —
            // including this instance's own, since `executeClaimed` is not awaited and the poll loop
            // runs concurrently — can tell the remaining steps are about to be skipped. Stamping it
            // first is what lets `loadGraphState` fold them into the filter, which closes the window
            // for every instance instead of narrowing it for one.
            const typeID = await this.workflowTaskTypeID(provider);
            if (typeID) await this.claims.TryDeclareEarlyFinish(provider, task.ParentID, typeID, this.contextUser);

            const skipped: string[] = [];
            const claimedMeanwhile: string[] = [];
            for (const sibling of await this.loadChildTasks(provider, task.ParentID)) {
                if (IsFinallyAction(sibling) || UUIDsEqual(sibling.ID, task.ID) || sibling.Status !== 'Pending') continue;
                // GUARDED, not a full-row save against the snapshot above. A sibling claimed between
                // that load and this write is mid-execution; overwriting it to `Skipped` discards a
                // running step's outcome while its side effects have already fired. Rowcount is the
                // verdict — see TaskClaimStore.TrySkipPending.
                if (!typeID || !(await this.claims.TrySkipPending(provider, sibling.ID, typeID, this.contextUser))) {
                    claimedMeanwhile.push(sibling.Name);
                    continue;
                }
                skipped.push(sibling.ID);
                this.emit({
                    Kind: 'TaskSkipped',
                    ParentTaskID: task.ParentID,
                    OwnerUserID: await this.resolveOwner(provider, task.ParentID),
                    TaskID: sibling.ID,
                    TaskName: sibling.Name,
                    Status: 'Skipped',
                });
            }

            if (claimedMeanwhile.length > 0) {
                // Reported rather than forced. Those steps were already running when the workflow
                // decided to stop; their results are real and are allowed to land. The graph settles
                // once they finish, which is a pass later than it would have and correct.
                LogStatus(
                    `[TaskGraphDispatcher] Early finish left ${claimedMeanwhile.length} step(s) running ` +
                    `(${claimedMeanwhile.join(', ')}) — they were claimed before the skip and their outcomes stand.`,
                );
            }

            // WITHDRAW WHAT WE JUST SKIPPED (R2-10).
            //
            // A skipped human step leaves its `MJ: AI Agent Requests` row `Requested` forever:
            // un-answerable, because answering settles nothing once the task is terminal, and
            // immortal, because the human settle and expiry sweeps both filter on `Status='Pending'`
            // tasks and this one no longer is. The person keeps seeing "a workflow is waiting on
            // you" for a workflow that finished without them. `Cancel` has always done this; the
            // early-finish path skipped exactly the same rows and did not.
            await this.withdrawOpenRequests(provider, skipped, 'The workflow finished before this step was needed.');

            // Column-scoped, because skipping the siblings above just made this graph fully
            // terminal — so another instance can settle it and claim the marker before this line
            // runs. A full-row save from the snapshot we loaded first would undo both. See
            // TaskClaimStore.TrySetParentOutput.
            if (typeID) {
                await this.claims.TrySetParentOutput(
                    provider, task.ParentID, JSON.stringify({ message }), typeID, this.contextUser,
                );
            } else {
                // Surfaced rather than dropped (R2-10). The graph still ends early — the siblings
                // are already Skipped — but the reason it ended goes nowhere, and a workflow that
                // stopped for a stated reason with no stated reason recorded is exactly the kind of
                // silence this round exists to remove.
                LogError(
                    `[TaskGraphDispatcher] Could not resolve the workflow task type, so the early-finish ` +
                    `reason for graph ${task.ParentID} was not recorded: ${message}`,
                );
            }
        } catch (e) {
            // The work itself succeeded; only the early-finish bookkeeping failed. Failing the task
            // over that would discard a completed step's result.
            LogError(`[TaskGraphDispatcher] Could not end graph early for ${task.ID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Makes visible that an Agent task runs with no parent run (#4623).
     *
     * The spawned agent gets no `parentRun`, so a Flow agent in it takes the top-level default and
     * dispatches its own graph: the task then completes when that graph is scheduled, not when its
     * work is done. That is expected for a graph a person, a schedule or MCP submitted, and a defect
     * for one an agent run submitted whose run ID was not recorded. Logged, not refused: routing is
     * unchanged.
     */
    private warnAgentTaskWithoutSubmittingRun(task: MJTaskEntity): void {
        LogWarning(
            `[TaskGraphDispatcher] Agent task ${task.ID} ('${task.Name}'): graph parent ${task.ParentID} has no ` +
            `submitting agent run, so the agent runs with no parent run. A Flow agent there takes the ` +
            `top-level default and dispatches its own steps, completing this task before that work runs.`,
        );
    }

    /**
     * How deep the continuation chain already is, read from the graph's parent metadata, plus
     * the resolved `ExecutionUser` of the user who submitted the graph.
     *
     * A run started by a graph inherits that graph's depth **plus one**. Without this every spawned
     * run begins at zero, so a self-referencing flow — one that dispatches a graph containing itself
     * — recurses without bound while the cap it should be hitting compares against a permanent zero.
     */
    private async graphContext(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        prehydrated?: Pick<ClaimedTaskCandidate, 'parentTask' | 'parentMetadata'>,
    ): Promise<GraphContext> {
        let depth = 0;
        let submittingAgentRunID: string | null = null;
        let entityActionID: string | null = null;
        let invocation: { data?: unknown; context?: unknown } = {};
        let submittedByUserID: string | null | undefined = task.UserID;
        let parentAgentHierarchy: string[] | undefined = undefined;
        let parentRead = false;
        // The parent's stored envelope. Every child carries its own copy too, so a parent that cannot
        // be read still leaves the node constrained by its own row.
        let parentEnvelopeColumn: string | null = null;
        let recordsTaint = true;
        let isolation = LimitsConfigResolver.Resolve().Limits.Isolation.DefaultIsolation;
        let limitsOverride: MJLimitsOverride | undefined = undefined;

        if (task.ParentID && prehydrated && (prehydrated.parentMetadata || prehydrated.parentTask)) {
            parentRead = true;
            const parent = prehydrated.parentTask ?? null;
            const meta = (prehydrated.parentMetadata && typeof prehydrated.parentMetadata.reinvokeDepth === 'number')
                ? prehydrated.parentMetadata
                : ParseTaskGraphParentMetadata(parent?.InputPayload ?? null);
            depth = meta.reinvokeDepth + 1;
            submittingAgentRunID = parent?.AgentRunID ?? meta.submittedByAgentRunID ?? null;
            entityActionID = meta.submittedByEntityActionID ?? null;
            parentAgentHierarchy = meta.parentAgentHierarchy;
            invocation = { data: meta.invocation?.data, context: meta.invocation?.context };
            submittedByUserID = meta.submittedByUserID ?? parent?.UserID ?? task.UserID;
            parentEnvelopeColumn = parent?.SecurityEnvelope ?? null;
            recordsTaint = meta.recordsTaint === true;
            limitsOverride = meta.limitsOverride;
            if (IsTaskGraphIsolationLevel(meta.isolation)) {
                isolation = meta.isolation;
            } else if (meta.limitsOverride?.Isolation?.DefaultIsolation) {
                isolation = LimitsConfigResolver.Resolve({
                    AgentOrWorkflowMetadata: meta.limitsOverride,
                }).Limits.Isolation.DefaultIsolation;
            }
        } else if (task.ParentID && typeof provider?.GetEntityObject === 'function') {
            try {
                const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
                if (!(await parent.Load(task.ParentID))) {
                    LogError(`[TaskGraphDispatcher] Task ${task.ID}: parent ${task.ParentID} could not be loaded; running at depth 0 with no invocation data/context.`);
                } else {
                    parentRead = true;
                    const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
                    depth = meta.reinvokeDepth + 1;
                    submittingAgentRunID = parent.AgentRunID;
                    entityActionID = meta.submittedByEntityActionID ?? null;
                    parentAgentHierarchy = meta.parentAgentHierarchy;
                    invocation = { data: meta.invocation?.data, context: meta.invocation?.context };
                    submittedByUserID = meta.submittedByUserID ?? parent.UserID ?? task.UserID;
                    parentEnvelopeColumn = parent.SecurityEnvelope;
                    recordsTaint = meta.recordsTaint === true;
                    limitsOverride = meta.limitsOverride;
                    if (IsTaskGraphIsolationLevel(meta.isolation)) {
                        isolation = meta.isolation;
                    } else if (meta.limitsOverride?.Isolation?.DefaultIsolation) {
                        isolation = LimitsConfigResolver.Resolve({
                            AgentOrWorkflowMetadata: meta.limitsOverride,
                        }).Limits.Isolation.DefaultIsolation;
                    }
                }
            } catch (e) {
                // An unreadable parent must not stop the work; depth zero is the safe reading, and the
                // submit-time cap still guards the next hop. Logged, because it also blanks `data.*`.
                LogError(`[TaskGraphDispatcher] Task ${task.ID}: reading parent ${task.ParentID} failed; running at depth 0 with no invocation data/context: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        if (parentRead && !submittingAgentRunID && task.StepType === 'Agent') {
            this.warnAgentTaskWithoutSubmittingRun(task);
        }

        const security = ResolveStoredNodeSecurity(parentEnvelopeColumn, task.SecurityEnvelope);
        const submitter = await this.resolveGraphExecutionUser(submittedByUserID, task.ParentID ?? task.ID);
        // The submitter resolves to the process-wide UserCache instance (or this dispatcher's own
        // user), which every other task shares, and which carries NONE of the caller's request-level
        // restrictions: the caller's tenant and API-key scope go on a per-task clone, never on that
        // instance (see ExecutionUserForEnvelope).
        const executionUser = ExecutionUserForEnvelope(submitter, 'Envelope' in security ? security.Envelope : undefined, provider);
        return {
            Depth: depth,
            SubmittingAgentRunID: submittingAgentRunID,
            ParentAgentHierarchy: parentAgentHierarchy,
            Invocation: invocation,
            ExecutionUser: executionUser,
            Security: security,
            RecordsTaint: recordsTaint,
            ActionAuthorizer: new ActionRunAuthorizer(
                { AgentRunID: submittingAgentRunID, EntityActionID: entityActionID },
                executionUser,
                provider,
                this.contextUser,
            ),
            Isolation: isolation,
            ...(limitsOverride ? { LimitsOverride: limitsOverride } : {}),
        };
    }

    /**
     * Resolves the submitting user's `UserInfo` for a task graph so durable node executions
     * (Agent, Action, Prompt, Decision) run under the submitting user's security context
     * rather than the background server daemon's `this.contextUser`.
     */
    protected async resolveGraphExecutionUser(
        submittedByUserID: string | null | undefined,
        graphDescription?: string,
    ): Promise<UserInfo> {
        const targetUserID = submittedByUserID?.trim();
        if (!targetUserID) {
            return this.contextUser;
        }
        if (this.contextUser?.ID && UUIDsEqual(this.contextUser.ID, targetUserID)) {
            return this.contextUser;
        }
        const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheLookup }).___SINGLETON__UserCache;
        if (userCache && typeof userCache.FindUser === 'function') {
            const ownerUser = await userCache.FindUser({ ID: targetUserID });
            if (ownerUser) {
                if (ownerUser.IsActive === false) {
                    throw new Error(
                        `Cannot execute task graph${graphDescription ? ` (${graphDescription})` : ''}: submitting user ${targetUserID} is inactive.`,
                    );
                }
                return ownerUser;
            }
            if (Array.isArray(userCache.Users) && userCache.Users.length > 0) {
                throw new Error(
                    `Cannot execute task graph${graphDescription ? ` (${graphDescription})` : ''}: submitting user ${targetUserID} not found in UserCache.`,
                );
            }
        }
        return this.contextUser;
    }

    /**
     * Which failures the workflow drew a way out of.
     *
     * A Failed task with a **satisfied outgoing edge** is a handled failure: its author drew a
     * recovery route and that route is now live. Downstream work should be released along it, and the
     * parent should not roll up Failed because of a step the workflow explicitly planned around.
     *
     * Scoped to `failureSemantics: 'edges'` on purpose. Under `'block'` — every agent-emitted graph —
     * a failure is terminal for its dependents whatever edges exist, because nobody drew those edges
     * as a recovery path; they are ordinary sequencing, and treating them as recovery would let a
     * graph sail past a failure it never anticipated.
     */
    private computeHandledFailures(
        failureSemantics: TaskGraphParentMetadata['failureSemantics'],
        nodes: TaskGraphNode[],
        edges: TaskGraphEdge[],
        entityById?: ReadonlyMap<string, MJTaskEntity>,
    ): Set<string> {
        const handled = new Set<string>();

        for (const node of nodes) {
            if (node.status !== 'Failed') continue;
            const entity = entityById?.get(node.id);
            if (entity && IsCompensationTask(entity)) {
                const compMeta = ReadTaskCompensationMetadata(entity.Configuration);
                if (compMeta?.onCompensationFailure === 'ContinueCompensation') {
                    handled.add(node.id);
                    continue;
                }
            }
            if (failureSemantics !== 'edges') continue;
            // "Has somewhere to go" is the test. An edge out of a failed step that survived condition
            // evaluation IS the drawn recovery route; a failed step with no outgoing edges has none,
            // and stays terminal.
            if (edges.some((e) => e.dependsOnTaskId === node.id)) handled.add(node.id);
        }
        return handled;
    }

    /** The graph's child tasks, with the fields the rollup needs. */
    private async loadChildTasks(provider: IMetadataProvider, parentID: string): Promise<MJTaskEntity[]> {
        const result = await RunView.FromMetadataProvider(provider).RunView<MJTaskEntity>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ParentID='${parentID}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            this.contextUser,
        );
        return (result.Success ? result.Results : []) ?? [];
    }

    /**
     * Runs the graph's continuation exactly once, now that it has settled.
     *
     * **Why the delivery marker is written before the side effect.** Delivery is at-least-once by
     * nature: the process can die between "the graph is done" and "the user has been told". Marking
     * first and acting second means the worst case is a *missed* notification that shows up in the
     * task record as delivered — recoverable, visible, and inspectable. Marking after would make the
     * worst case a *repeated* notification on every reconciliation sweep, forever, which is both
     * user-visible noise and, for `reinvoke`, an unbounded agent-run loop. Given one of the two has
     * to be chosen, the quiet failure is the safe one.
     *
     * The marker is claimed with a real compare-and-swap (one guarded UPDATE, rowcount as verdict),
     * so two instances reconciling the same completed graph produce one winner rather than two.
     */
    private async deliverContinuation(
        provider: IMetadataProvider,
        parent: MJTaskEntity,
        graph: GraphState,
        submitterCancelled: boolean,
        pendingDeliveries?: PendingContinuationDelivery[],
    ): Promise<boolean> {
        const meta = this.readParentMetadata(parent);
        if (meta.continuationDeliveredAt) return true;

        // Nobody is waiting: the run that submitted this graph was cancelled. Claim the marker so
        // nothing re-offers the graph, and record WHY nothing was announced — "we chose not to" and
        // "we found it too late" are different facts about a settlement, and a reader afterwards
        // should be able to tell them apart.
        if (submitterCancelled) {
            if (await this.claimContinuation(provider, parent.ID, 'cancelled')) {
                LogStatus(
                    `[TaskGraphDispatcher] Graph ${parent.ID} settled, but the run that submitted it was ` +
                    `cancelled — no message posted and no reinvoke started.`,
                );
            }
            return true;
        }

        // At the cap, DOWNGRADE rather than refuse: the results still reach the user, the chain just
        // stops growing. Refusing outright would lose the outcome of work that actually completed.
        //
        // But a downgrade only applies to something that was going to be delivered (C2). Mapping the
        // cap straight onto `'message'` also promoted `continuation: 'none'` — a graph that asked
        // for silence — into a message nobody requested. Latent today because `Submit` refuses to
        // create a graph past the cap, and exactly the kind of latent that stops being latent the
        // moment a producer bypasses that check.
        const mode = meta.continuation !== 'none' && IsReinvokeCapReached(meta) ? 'message' : meta.continuation;
        if (mode !== 'none' && IsReinvokeCapReached(meta) && meta.continuation === 'reinvoke') {
            LogStatus(
                `[TaskGraphDispatcher] Graph ${parent.ID} hit the reinvoke cap (${MAX_REINVOKE_DEPTH}); ` +
                `delivering results as a message instead of starting another turn.`,
            );
        }

        // A SETTLEMENT NOBODY IS WAITING FOR STILL SETTLES — it just does not get announced.
        //
        // Run settlement and cost rollup are status corrections and are always safe to apply late; a
        // run left `Paused` forever is strictly worse than a stale notification skipped. A stale
        // NOTIFICATION is not: posting a day-old "your workflow finished" into a live conversation,
        // or worse starting a fresh billed agent turn for it, is the outcome the age-out exists to
        // avoid. So an aged-out settlement claims the marker as `expired` and logs, which both
        // records what happened and stops any later pass delivering it. Second rung on the ladder
        // the reinvoke cap already established.
        const expired = IsSettlementExpired(parent.CompletedAt, new Date());

        // ONLY AN INSTANCE THAT CAN DELIVER MAY CLAIM THE RIGHT TO (R2-6).
        //
        // The claim ran before the deliverer check, so an instance constructed WITHOUT one — a
        // worker tier, an integration bundle, a second dev session — could observe the settlement
        // first, win the CAS, mark the graph `delivered`, and discard the message or reinvoke a
        // capable peer would have made moments later. Permanently, decided by poll timing.
        //
        // Declining leaves the marker unset, so the rescue sweep keeps offering the graph until an
        // instance that can deliver takes it. Run settlement and cost rollup have already happened
        // above and are not held up by this — what is deferred is the announcement, which is the only
        // part this instance genuinely cannot do.
        //
        // `expired` is exempt: recording "too old to deliver" requires no deliverer, and a graph past
        // its window has nothing left for a capable peer to do.
        if (!expired && mode !== 'none' && !this.continuationDeliverer) {
            this.reportUndeliverableOnce(parent.ID);
            return false;
        }

        if (!(await this.claimContinuation(provider, parent.ID, expired ? 'expired' : 'delivered'))) return true;

        if (expired) {
            LogStatus(
                `[TaskGraphDispatcher] Graph ${parent.ID} settled after its delivery window ` +
                `(${UNSETTLED_SWEEP_WINDOW_HOURS}h); the run and its cost were corrected, but the ` +
                `continuation was NOT delivered. Marked expired.`,
            );
            return true;
        }

        if (mode === 'none') return true;

        const summary = this.buildContinuationSummary(parent, graph);
        LogStatus(`[TaskGraphDispatcher] Graph ${parent.ID} finished — ${summary}`);
        const security = this.continuationEnvelope(parent, graph);

        const params: TaskContinuationParams = {
            ParentTaskID: parent.ID,
            WorkflowName: parent.Name,
            ConversationDetailID: parent.ConversationDetailID ?? null,
            SubmittedByAgentRunID: meta.submittedByAgentRunID,
            SubmittedByUserID: meta.submittedByUserID ?? null,
            ReinvokeDepth: meta.reinvokeDepth,
            ...('Envelope' in security && security.Envelope ? { SecurityEnvelope: security.Envelope } : {}),
            Tasks: [...graph.entityById.values()].map((t) => ({
                TaskID: t.ID,
                Name: t.Name,
                Status: t.Status,
                // A reference, not the payload. Inlining every task's output would swamp the
                // continuation turn's context; the agent pulls what it needs by task ID.
                Summary: t.OutputPayload ? `output available (${t.OutputPayload.length} chars)` : undefined,
                ErrorMessage: t.ErrorMessage ?? undefined,
            })),
            Summary: summary,
        };

        const reinvokeRefusal = mode === 'reinvoke' ? this.reinvokeRefusal(security) : null;
        const delivery: PendingContinuationDelivery = {
            ParentID: parent.ID,
            Mode: mode,
            ReinvokeRefusal: reinvokeRefusal,
            Params: params,
        };
        if (pendingDeliveries) {
            pendingDeliveries.push(delivery);
            return true;
        }
        await this.executePendingContinuationDelivery(delivery);
        // C1: the function is declared `Promise<boolean>` and fell off the end here, so EVERY
        // successfully delivered graph resolved `undefined` — read as "not resolved" by the caller,
        // which then re-queued it and paid another full settle pass (run-tree cost query included)
        // and polluted R2-6's retry accounting. No double delivery, because the CAS holds; just a
        // wasted pass per settlement and a retry counter measuring the wrong thing.
        return true;
    }

    private async executePendingContinuationDeliveries(
        pendingDeliveries: readonly PendingContinuationDelivery[],
    ): Promise<void> {
        for (const delivery of pendingDeliveries) {
            await this.executePendingContinuationDelivery(delivery);
        }
    }

    private async executePendingContinuationDelivery(delivery: PendingContinuationDelivery): Promise<void> {
        if (!this.continuationDeliverer) return;
        try {
            // Reinvoke degrades to a message when the host cannot start agent turns. Degrading is
            // right rather than throwing: the work genuinely ran, and the user losing the results
            // because nobody could start a follow-up turn would be the worse outcome.
            if (delivery.Mode === 'reinvoke' && this.continuationDeliverer.Reinvoke && !delivery.ReinvokeRefusal) {
                await this.continuationDeliverer.Reinvoke(delivery.Params);
            } else {
                if (delivery.ReinvokeRefusal) {
                    LogError(`[TaskGraphDispatcher] Graph ${delivery.ParentID}: not starting a continuation turn (${delivery.ReinvokeRefusal}); delivering as a message.`);
                } else if (delivery.Mode === 'reinvoke') {
                    LogStatus(`[TaskGraphDispatcher] Graph ${delivery.ParentID}: host cannot reinvoke; delivering as a message.`);
                }
                await this.continuationDeliverer.PostMessage(delivery.Params);
            }
        } catch (e) {
            // Already marked delivered, so this will not retry. That is the deliberate trade stated
            // on the marker: a missed notification visible in the record beats one repeated forever.
            LogError(`[TaskGraphDispatcher] Continuation delivery failed for ${delivery.ParentID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * What a `reinvoke` continuation turn runs under (B1): the graph's stored envelope, tainted when the
     * submitting run was or when any step's output carries taint — the turn reads every step's outcome,
     * so a completed Human step clears only what it reviewed. A stored envelope that cannot be read is a
     * refusal: the turn is then not started at all.
     */
    private continuationEnvelope(parent: MJTaskEntity, graph: GraphState): NodeSecurity {
        const stored = ResolveStoredNodeSecurity(parent.SecurityEnvelope, null);
        if ('Refusal' in stored) {
            return stored;
        }
        const graphTainted = stored.Envelope?.IsRunTainted === true;
        const lookup = this.upstreamLookupInGraph(graph);
        const outputsTainted = [...graph.entityById.values()].some((task) => UpstreamCarriesTaint(task, graphTainted, lookup, graph.parentMetadata?.recordsTaint === true));
        return { Envelope: WithInputTaint(stored.Envelope, graphTainted || outputsTainted) };
    }

    /**
     * Why a `reinvoke` turn must not start, or null. A fresh agent turn that ran without the graph's
     * constraints would search without its tenant and readers and post into a shared conversation, so a
     * graph whose envelope cannot be read, or that constrains anything on a host whose deliverer does not
     * enforce envelopes, is delivered as a message instead.
     */
    private reinvokeRefusal(security: NodeSecurity): string | null {
        if ('Refusal' in security) {
            return security.Refusal;
        }
        if (EnvelopeConstrains(security.Envelope) && this.continuationDeliverer?.EnforcesSecurityEnvelope !== true) {
            return 'the graph carries security constraints and this host\'s deliverer does not start a turn under them';
        }
        return null;
    }

    /** Reads the parent's durable continuation metadata through the shared parser. */
    private readParentMetadata(parent: MJTaskEntity): TaskGraphParentMetadata {
        return ParseTaskGraphParentMetadata(parent.InputPayload);
    }

    /**
     * Stamps the delivery marker and confirms this instance won the race.
     *
     * `MJ: Tasks` stays user-writable (D20), so a plain "read, decide, write" is not enough — the
     * read-back is what makes a lost race observable instead of producing a duplicate delivery.
     */
    /**
     * True when this graph finished so long ago that announcing it would surprise rather than inform.
     *
     * Measured from the parent's completion, not from when we noticed: the point is how stale the
     * NEWS is to whoever would receive it.
     */
    private async claimContinuation(
        provider: IMetadataProvider,
        parentID: string,
        deliveredAs: 'delivered' | 'expired' | 'cancelled' = 'delivered',
    ): Promise<boolean> {
        // ONE GUARDED STATEMENT — see TaskClaimStore.TryClaimContinuation.
        //
        // This was Load → check the marker → `Save()`: an unconditional last-write-wins UPDATE that
        // two dispatchers could both pass. The comments here and at the call site called it a
        // compare-and-swap read-back; it was read-check-write, and for `continuation: 'reinvoke'`
        // losing that race means two fresh agent turns billed for one settlement, each able to
        // submit further graphs.
        // The type discriminator is part of the guard, not a caller-side filter — see
        // TryClaimContinuation. Nothing to claim if the type does not exist: no graph was submitted.
        const typeID = await this.workflowTaskTypeID(provider);
        if (!typeID) return false;
        return this.claims.TryClaimContinuation(provider, parentID, deliveredAs, typeID, this.contextUser);
    }

    /** One line describing how the graph ended, for the completion log and message delivery. */
    private buildContinuationSummary(parent: MJTaskEntity, graph: GraphState): string {
        const counts = new Map<string, number>();
        for (const node of graph.nodes) counts.set(node.status, (counts.get(node.status) ?? 0) + 1);
        const breakdown = [...counts.entries()].map(([status, n]) => `${n} ${status}`).join(', ');
        return `"${parent.Name}": ${graph.nodes.length} task(s) — ${breakdown}.`;
    }

    /**
     * Tells the assignee that a human task is ready, exactly once.
     *
     * **Once** matters more than it looks: eligibility is recomputed on every poll, so a task parked
     * on a person for three days would otherwise re-notify every five seconds until they acted. The
     * marker is the task's own `ClaimedBy` — a human task has no executor to claim it, so the column
     * is free, and reusing it means the "already notified" fact is as durable and as crash-safe as
     * every other piece of graph state. A restart cannot resend.
     *
     * Best-effort by design. A notification that fails to send must not stop the graph or the poll
     * loop; the task is still visible in the Tasks UI, so the work is discoverable even when the
     * nudge does not arrive.
     */
    private async notifyHumanTaskReady(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        preloadedParent?: MJTaskEntity | null,
    ): Promise<void> {
        if (task.ClaimedBy === HUMAN_TASK_NOTIFIED_MARKER) return;

        // The REQUEST is raised whether or not the task names an assignee. An unassigned human step
        // is a legitimate "somebody needs to look at this", and a request nobody was notified about
        // is still findable in the inbox — whereas returning early here is how such a step used to
        // become invisible work that stalled a workflow with nothing anywhere saying why.
        //
        // Every way this can end is written to the step's row, because the row is all the next poll
        // reads: an outcome that is not written is an outcome that repeats on every poll (#7921).
        if (this.raiseIsBackingOff(task.ID)) return;
        const raised = await this.raiseHumanRequest(task, provider, preloadedParent);
        if (raised.Outcome === 'transient-failure' || raised.Outcome === 'permanent-failure') {
            await this.recordRaiseFailure(task, provider, raised.Message, raised.Outcome === 'permanent-failure');
            return;
        }

        // Marked BEFORE the notification goes out. The marker is a guarded write that one instance
        // wins, so one instance notifies; and if it cannot be written, nobody is notified again on
        // every poll. A crash between the two loses a nudge, never the request, which is in the inbox.
        if (!(await this.markHumanTaskNotified(task, provider))) return;
        if (raised.Outcome === 'no-asker' || !task.UserID) return;

        try {
            await NotificationEngine.Instance.Config(false, this.contextUser);
            await NotificationEngine.Instance.SendNotification({
                userId: task.UserID,
                typeNameOrId: HUMAN_TASK_NOTIFICATION_TYPE,
                title: `Action needed: ${task.Name}`,
                message: task.Description || 'A workflow is waiting on you to complete this task.',
                resourceConfiguration: { type: 'Task', taskId: task.ID, parentTaskId: task.ParentID ?? '' },
            }, this.contextUser);
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not notify ${task.UserID} about task ${task.ID}: ${e instanceof Error ? e.message : String(e)}`);
        }

        // Emitted once, alongside the marker, so a viewer sees the graph stop on a person rather
        // than appearing to stall for no reason.
        this.emit({
            Kind: 'TaskAwaitingHuman',
            ParentTaskID: task.ParentID ?? task.ID,
            OwnerUserID: await this.resolveOwner(provider, task.ParentID ?? task.ID),
            TaskID: task.ID,
            TaskName: task.Name,
            Status: task.Status,
            AssignedUserID: task.UserID,
        });
    }

    /**
     * Parent tasks that still have work to do.
     *
     * `BypassCache` for the reason the caching guide names explicitly: **the claim protocol mutates
     * these rows through direct SQL**, because the CAS guarantee IS the database's atomicity and a
     * `BaseEntity.Save()` cannot express a guarded UPDATE. Direct DML fires no invalidation event,
     * so a cached read of this query is stale the instant any task is claimed or completed — and
     * the dispatcher would then be reading its own work queue through a cache its own writes never
     * invalidate. Left cached, a completed task keeps reading as `In Progress` and the graph never
     * rolls up: submitted work simply never settles.
     */
    /**
     * Settles graphs that reached terminal without completing their post-settlement sequence.
     *
     * Runs the ordinary propagation path, which is safe to re-enter by construction: the terminal
     * write is guarded on not-already-terminal, the cost rollup assigns rather than accumulates, run
     * settlement is guarded on `Paused`, and delivery is guarded by the continuation CAS. A revisit
     * therefore corrects whatever is missing and does nothing where nothing is.
     *
     * @param windowHours how far back to look — wide once at startup, narrow in steady state
     */
    private async sweepUnsettledGraphs(windowHours: number): Promise<void> {
        let provider: IMetadataProvider | null = null;
        const pendingDeliveries: PendingContinuationDelivery[] = [];
        try {
            provider = await this.providerFactory.CreateProvider();
            const ids = await this.findActiveGraphIDs(provider, windowHours);
            if (ids.length === 0) return;
            LogStatus(`[TaskGraphDispatcher] Startup sweep: reviewing ${ids.length} graph(s), including any that reached terminal without settling.`);
            await this.propagateAndRollup(provider, ids, pendingDeliveries);
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Unsettled-graph sweep failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            await this.safeReleaseProvider(provider);
            provider = null;
        }
        // Execute pending continuation deliveries AFTER releasing the sweep provider so a 1-lease
        // ProviderFactory cannot deadlock when the deliverer requests its own provider (M5).
        await this.executePendingContinuationDeliveries(pendingDeliveries);
    }

    /**
     * The `AI Workflow` task type, resolved once per process.
     *
     * `MJ: Tasks` is a GENERAL-PURPOSE entity — conversations and user to-dos live there too — so an
     * unscoped sweep treats every root task hierarchy as a workflow: rolling up and overwriting the
     * status of somebody's to-do list, raising agent requests against plain tasks, and (once the
     * continuation CAS exists) injecting marker keys into a user's own `InputPayload`.
     *
     * `Submit` has always stamped this type on the parent and every child (`ensureTaskType`, which
     * runs before the persist transaction), so the discriminator D3 called for already exists on
     * every dispatcher-owned row. Verified against the live database: every parent graph carries it.
     *
     * Null when the type row does not exist yet — no graph has ever been submitted — in which case
     * there is nothing for the dispatcher to find and the sweep returns empty rather than unscoped.
     *
     * **A miss is never cached**, and that is not a micro-optimisation. `TaskGraphService.Submit`
     * creates the row on first use, so on a fresh install the ordinary sequence is: dispatcher
     * starts, looks, finds nothing — then somebody submits the first workflow. Caching that first
     * `null` would blind this process to every graph until it was restarted, with each poll reporting
     * a clean, empty sweep. The row is created once and never removed, so the retry costs one
     * `MaxRows: 1` lookup per poll for exactly as long as there is genuinely nothing to dispatch.
     */
    private async workflowTaskTypeID(provider: IMetadataProvider): Promise<string | null> {
        if (this.cachedWorkflowTaskTypeID) return this.cachedWorkflowTaskTypeID;
        const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Task Types',
                ExtraFilter: `Name='${TASK_TYPE_NAME}'`,
                Fields: ['ID'],
                // Ordered, and reading two (R2-7). An unordered `MaxRows: 1` against two rows sharing
                // the name lets this instance bind a different ID than `Submit` did — after which
                // every graph the other stamped is invisible to all three sweep arms here.
                OrderBy: '__mj_CreatedAt ASC, ID ASC',
                ResultType: 'simple',
                MaxRows: 2,
            },
            this.contextUser,
        );
        if (!result.Success) {
            // A failed lookup is not "no such type" — saying so would silently skip a poll cycle's
            // worth of real work. Report it, and let the next cycle ask again.
            LogError(`[TaskGraphDispatcher] Could not resolve the '${TASK_TYPE_NAME}' task type: ${result.ErrorMessage}`);
            return null;
        }
        const rows = result.Results ?? [];
        if (rows.length > 1) {
            LogError(
                `[TaskGraphDispatcher] More than one '${TASK_TYPE_NAME}' task type exists. Binding the ` +
                `oldest (${rows[0].ID}); any graph stamped with the other is invisible to this sweep and ` +
                `will never settle. Merge them.`,
            );
        }
        this.cachedWorkflowTaskTypeID = rows[0]?.ID ?? null;
        return this.cachedWorkflowTaskTypeID;
    }

    private async findActiveGraphIDs(provider: IMetadataProvider, windowHours: number = UNSETTLED_SWEEP_WINDOW_HOURS): Promise<string[]> {
        const rv = RunView.FromMetadataProvider(provider);

        // EVERY arm is scoped to workflow graphs. Unscoped, the dispatcher rewrites tasks that are
        // none of its business — see workflowTaskTypeID.
        const typeID = await this.workflowTaskTypeID(provider);
        if (!typeID) return [];
        const ofWorkflowType = `TypeID='${typeID}'`;

        // TWO queries, because "has work left to do" and "needs attention" are not the same set.
        //
        // Selecting only graphs with non-terminal CHILDREN looks right and is subtly fatal: the
        // moment the last child completes, the graph leaves that set — so the pass that would have
        // rolled the parent up never sees it. A graph whose tasks all succeed therefore stays
        // In Progress forever and its continuation never fires. (A graph that FAILS happened to
        // survive this, because blocking its dependents left them non-terminal for one more pass —
        // which is why the bug hid behind a passing failure-path test.)
        //
        // The second query closes it: a parent that is itself non-terminal still needs looking at,
        // whatever its children are doing.
        // THREE queries. The third rescues a graph that reached terminal without settling.
        //
        // The post-settlement sequence — cost rollup, run settlement, continuation delivery — runs
        // AFTER the parent's terminal write, and a terminal parent with all-terminal children
        // matches neither query above. So a process that died in that window left the submitting
        // agent run `Paused` FOREVER: no rollup, no notification, and nothing that would ever look
        // again. The metadata's own doc comment promised "the next sweep retries"; that sweep did
        // not exist.
        //
        // Bounded rather than unbounded, because the marker lives in `InputPayload` JSON and cannot
        // be filtered in SQL: the window is what keeps this a targeted rescue instead of a re-parse
        // of every graph ever run. `__mj_UpdatedAt` advances on each settle attempt, so a graph
        // being actively retried stays in the window — the bound is on ABANDONMENT, not on age.
        const now = new Date();
        const cutoff = SweepCutoff(now, windowHours);
        const [withPendingWork, unsettledParents, terminalRecent] = await rv.RunViews([
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `${ofWorkflowType} AND ParentID IS NOT NULL AND Status IN ('Pending','In Progress')`,
                Fields: ['ParentID'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `${ofWorkflowType} AND ParentID IS NULL AND Status IN ('Pending','In Progress')`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter:
                    `${ofWorkflowType} AND ParentID IS NULL AND Status IN (${TERMINAL_PARENT_STATUS_SQL}) ` +
                    `AND __mj_UpdatedAt >= '${cutoff}'`,
                Fields: ['ID', 'InputPayload'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
        ], this.contextUser);

        const validatedPending = ValidateDecisionReadResult(withPendingWork, {
            EntityName: 'MJ: Tasks',
            OperationName: 'TaskGraphDispatcher.findActiveGraphIDs.withPendingWork',
        });
        const validatedUnsettled = ValidateDecisionReadResult(unsettledParents, {
            EntityName: 'MJ: Tasks',
            OperationName: 'TaskGraphDispatcher.findActiveGraphIDs.unsettledParents',
        });
        const validatedTerminal = ValidateDecisionReadResult(terminalRecent, {
            EntityName: 'MJ: Tasks',
            OperationName: 'TaskGraphDispatcher.findActiveGraphIDs.terminalRecent',
        });
        if ('Error' in validatedPending) {
            if (validatedPending.Truncated) throw validatedPending.Error;
            LogError(`[TaskGraphDispatcher] ${validatedPending.ErrorMessage}`);
        }
        if ('Error' in validatedUnsettled) {
            if (validatedUnsettled.Truncated) throw validatedUnsettled.Error;
            LogError(`[TaskGraphDispatcher] ${validatedUnsettled.ErrorMessage}`);
        }
        if ('Error' in validatedTerminal) {
            if (validatedTerminal.Truncated) throw validatedTerminal.Error;
            LogError(`[TaskGraphDispatcher] ${validatedTerminal.ErrorMessage}`);
        }

        const ids = new Set<string>();
        // Graphs this instance is mid-retry on, whatever the window says (R2-12). A failing pass
        // writes nothing, so their `__mj_UpdatedAt` has stopped advancing and the third arm below
        // will eventually stop finding them — which would turn a retry into a silent abandonment.
        const retryingIDs = new UUIDSet();
        for (const id of this.retryingSettlement?.keys() ?? []) {
            ids.add(id);
            retryingIDs.Add(id);
        }
        // A parent counts only when it is a workflow (a parentless task of the workflow type): the first arm finds parents
        // by their steps' type alone, and a workflow-typed row under any other task must not turn that task into a graph
        // whose metadata the dispatcher would trust. The other two arms prove most of them; the rest (a step retried in a
        // run that settled before the sweep window) are checked with one read, whatever their status or age.
        const workflowParents = new Set([
            ...(('Results' in validatedUnsettled ? validatedUnsettled.Results : []) as Array<{ ID: string }>).map((r) => r.ID?.toUpperCase()),
            ...(('Results' in validatedTerminal ? validatedTerminal.Results : []) as Array<{ ID: string }>).map((r) => r.ID?.toUpperCase()),
        ]);
        const pendingParents = (('Results' in validatedPending ? validatedPending.Results : []) as Array<{ ParentID: string }>).map((r) => r.ParentID).filter(Boolean);
        const unproven = [...new Set(pendingParents.map((id) => id.toUpperCase()))].filter((id) => !workflowParents.has(id) && IsValidUUID(id));
        if (unproven.length > 0) {
            const proven = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `${ofWorkflowType} AND ParentID IS NULL AND ID IN (${unproven.map((id) => `'${id}'`).join(',')})`,
                    Fields: ['ID'],
                    ResultType: 'simple',
                    BypassCache: true,
                    IgnoreMaxRows: true,
                },
                this.contextUser,
            );
            const validatedProven = ValidateDecisionReadResult(proven, {
                EntityName: 'MJ: Tasks',
                OperationName: 'TaskGraphDispatcher.findActiveGraphIDs.provenParents',
            });
            if ('Error' in validatedProven && validatedProven.Truncated) throw validatedProven.Error;
            for (const r of 'Results' in validatedProven ? validatedProven.Results : []) workflowParents.add(r.ID.toUpperCase());
        }
        const liveParents = new UUIDSet();
        for (const parentID of pendingParents) {
            if (workflowParents.has(parentID.toUpperCase())) {
                ids.add(parentID);
                liveParents.Add(parentID);
            }
        }
        // Childless tasks match the second query too; propagateAndRollup skips anything with no
        // nodes, so they cost one empty load and nothing else.
        for (const r of ('Results' in validatedUnsettled ? validatedUnsettled.Results : []) as Array<{ ID: string }>) {
            if (r.ID) {
                ids.add(r.ID);
                liveParents.Add(r.ID);
            }
        }
        // Any graph with live non-terminal work (e.g., an operator retried a step) must re-settle
        // cleanly once reopened work completes, even if an earlier settlement was handed off to a peer.
        for (const liveID of liveParents) {
            if (this.undeliverableDeferredToPeer?.Delete(liveID)) {
                this.announcedSettlements?.Delete(liveID);
                this.reportedUndeliverable?.Delete(liveID);
            }
        }
        // The marker is JSON, so the filter is in TypeScript rather than in SQL — see
        // SelectUnsettledGraphIDs, which owns that decision and is tested directly.
        const unsettledIDs = SelectUnsettledGraphIDs(
            (terminalRecent?.Results ?? []) as Array<{ ID: string; InputPayload: string | null }>,
        );
        const unsettledSet = new UUIDSet(unsettledIDs);
        if (this.undeliverableDeferredToPeer && !('Error' in validatedTerminal) && windowHours >= UNSETTLED_SWEEP_WINDOW_HOURS) {
            for (const key of [...this.undeliverableDeferredToPeer.Keys()]) {
                if (!unsettledSet.Has(key) && !liveParents.Has(key)) {
                    this.undeliverableDeferredToPeer.Delete(key);
                }
            }
        }
        for (const id of unsettledIDs) {
            if (!this.continuationDeliverer && !liveParents.Has(id) && !retryingIDs.Has(id)) {
                const deferred = this.undeliverableDeferredToPeer?.Get(id);
                if (deferred && !IsSettlementExpired(deferred.CompletedAt, now)) {
                    continue;
                }
            }
            ids.add(id);
        }
        return [...ids];
    }

    /**
     * Tasks eligible to claim right now, across all active graphs.
     *
     * Eligibility is decided by the pure algorithm rather than by SQL: expressing "all prerequisites
     * complete" as a query is possible but would be a second, independently-maintained definition of
     * the same rule, free to drift from the one the in-run executor uses.
     */
    private applyConcurrencyGroups(graph: GraphState, candidates: TaskGraphNode[]): TaskGraphNode[] {
        // Every dispatcher picks the same IDs before claiming. A stale snapshot can only
        // contend for those same slots, whose row claims are atomic.
        const active = new Map<string, number>();
        const admitted = new Set<string>();
        const ordered = [...candidates].sort((a, b) => a.id.localeCompare(b.id));
        for (const row of graph.entityById.values()) {
            if (row.Status !== 'In Progress') continue;
            const key = this.parseConfiguration(row)?.policy?.concurrencyGroup?.key;
            if (key) active.set(key, (active.get(key) ?? 0) + 1);
        }
        for (const node of ordered) {
            const row = graph.entityById.get(node.id);
            const group = row && this.parseConfiguration(row)?.policy?.concurrencyGroup;
            if (group) {
                const count = active.get(group.key) ?? 0;
                if (count >= group.maxActive) continue;
                active.set(group.key, count + 1);
            }
            admitted.add(node.id);
        }
        return candidates.filter((n) => admitted.has(n.id));
    }

    private async findClaimableTasks(
        provider: IMetadataProvider,
        limit: number,
        preloadedGraphs?: readonly GraphState[],
    ): Promise<{ tasks: ClaimedTaskCandidate[]; stats: Map<string, { eligible: number; held: number }> }> {
        const claimable: ClaimedTaskCandidate[] = [];
        const stats = new Map<string, { eligible: number; held: number }>();
        const graphSources: Array<{ parentID: string; preloaded?: GraphState }> = preloadedGraphs
            ? preloadedGraphs
                .map((g) => ({ parentID: g.parentTaskID ?? g.parent?.ID ?? '', preloaded: g }))
                .filter((entry) => entry.parentID.length > 0)
            : await (async () => {
                const activeGraphs = await this.findActiveGraphIDs(provider);
                // Usually a no-op — propagateAndRollup primed these earlier in the same pass.
                await this.primeDebugStates(provider, activeGraphs);
                return activeGraphs.map((parentID) => ({ parentID }));
            })();

        for (const source of graphSources) {
            if (claimable.length >= limit) break;
            const { parentID } = source;
            const initialDebug = await this.readDebugState(provider, parentID);
            await this.governance.HydrateGraphIfNeeded(
                provider,
                parentID,
                initialDebug,
                source.preloaded?.parent ?? null,
                this.contextUser,
                source.preloaded ? [...source.preloaded.entityById.values()] : undefined,
            );
            if (this.governance.HasPendingPausePersistence(parentID)) {
                await this.governance.FlushPendingPausePersistence(
                    provider,
                    parentID,
                    this.contextUser,
                    this.observer,
                    this.debugStateByGraph,
                );
            }
            const debug = this.debugStateByGraph.get(parentID) ?? initialDebug;
            if (!this.governance.HasPendingPausePersistence(parentID) && debug.checkpointPersisted !== false) {
                if (this.governance.IsLocallyPaused(parentID)) {
                    this.announcedPaused.set(parentID, true);
                }
                await this.announcePauseTransition(provider, parentID, debug);
            }
            const graph = source.preloaded ?? await this.loadGraphState(provider, parentID, debug);
            // HOLD is what makes "a broken condition stalls visibly" true rather than merely stated.
            // An undecided exclusive group keeps all its edges, and a kept edge on a Complete origin
            // is a SATISFIED prerequisite — so without this filter every branch of the fork would be
            // eligible at once and all of them would run. A typo must not multiply a fork.
            //
            // The losers of a DECIDED group must be filtered for the same reason, and this is a race
            // rather than a rule: they are marked Skipped by the propagation pass, but between the
            // moment the group resolves and the moment that write lands, their incoming edge is still
            // a satisfied prerequisite on a Complete origin. A poll landing in that window would
            // claim and execute the branch the workflow chose NOT to take — irreversibly, since the
            // action has already run by the time Skipped is written over it.
            // `unreachableTaskIDs` joins the filter for exactly the reason above. R6 made a
            // definite-false ordinary edge seed the skip cascade rather than Block its target — but
            // until that Skipped write lands, the target has no unsatisfied prerequisite and is
            // vacuously eligible. That is the same race the XOR fix closed, reopened on the new
            // path: a branch the workflow decided against, claimed and executed irreversibly in the
            // window before it was marked.
            const candidates = ComputeEligibleTasks(graph.nodes, graph.edges, graph.handledFailureIDs)
                .filter((n) =>
                    !graph.holdTaskIDs.has(n.id) &&
                    // CONFIRMED seeds, not raw ones (P1). Holding a decided loser out of claiming
                    // closes a real race — the loser could be claimed between eligibility and the
                    // skip write — and that role is unchanged. What changed is which targets count
                    // as decided: a task another live route still reaches was never a loser, so it
                    // must stay claimable and run when its own prerequisites are met.
                    !graph.skipSeedTaskIDs.has(n.id) &&
                    !graph.unreachableTaskIDs.has(n.id) &&
                    // ...and everything the cascade is about to reach (R2-14). A descendant of a
                    // seed is eligible for the moments between its ancestor's skip landing and its
                    // own, because Skipped satisfies prerequisites — a window another instance can
                    // and does claim inside.
                    !graph.cascadeSkipTaskIDs.has(n.id));
            const eligible = this.applyConcurrencyGroups(graph, candidates);
            stats.set(parentID, { eligible: eligible.length, held: graph.holdTaskIDs.size });

            // Check governance fail-closed barrier BEFORE the closed debug-gate early return so any
            // replacement dispatcher hydrates/flushes unpersisted checkpoints and never bypasses governance.
            // The finalizer frontier contains only previously authorized actions and is independent
            // of the forward spend cap. Never release a forward task via this exception.
            const cleanupOnly = eligible.length > 0 && eligible.every((node) => {
                const row = graph.entityById.get(node.id);
                return row && IsFinallyAction(row);
            });
            if (!cleanupOnly && await this.governance.IsGraphBlockedByGovernance(provider, parentID, debug, graph.parent, this.contextUser, [...graph.entityById.values()])) {
                continue;
            }
            // THE DEBUG GATE — pause, single-step, breakpoints — decided by the pure function, with
            // the CAS writes staying here. Every control is a gate on CLAIMING: a claimed task can
            // never be interrupted mid-flight anyway, so "paused" means nothing new starts while
            // in-flight work finishes and its completions land. That is also why the gate sits
            // BEFORE the runner checks and the human notification below: pausing a graph must not
            // keep notifying assignees — a notification is starting something.
            const cleanupAfterBudgetPause = cleanupOnly && debug.pausedReason === 'governance:BudgetExceeded';
            const gate = DecideClaimGate(cleanupAfterBudgetPause ? {} : debug, eligible.map((n) => n.id));
            if (gate.mode === 'closed') continue;
            let allowedTaskIDs: Set<string> | null = null;
            if (gate.mode === 'breakpoint') {
                const typeID = await this.workflowTaskTypeID(provider);
                // The pause is a CAS so two instances arriving at the same breakpoint in the same
                // interval produce one announcement — the loser simply sees a paused graph next pass.
                if (typeID && await this.claims.TryPauseAtBreakpoint(provider, parentID, gate.taskID, typeID, this.contextUser)) {
                    const owner = await this.resolveOwner(provider, parentID);
                    const name = graph.entityById.get(gate.taskID)?.Name;
                    LogStatus(`[TaskGraphDispatcher] Graph ${parentID} paused at breakpoint on '${name}' (${gate.taskID}).`);
                    this.emit({ Kind: 'BreakpointHit', ParentTaskID: parentID, OwnerUserID: owner, TaskID: gate.taskID, TaskName: name });
                    this.emit({ Kind: 'GraphPaused', ParentTaskID: parentID, OwnerUserID: owner, TaskID: gate.taskID, Reason: 'breakpoint' });
                    this.announcedPaused.set(parentID, true);
                }
                continue;
            }
            if (gate.mode === 'step') {
                allowedTaskIDs = new Set(gate.taskIDs);

                // THE ALLOWANCE IS CONSUMED ONLY IF SOMETHING WILL ACTUALLY MOVE.
                //
                // "Eligible" is a graph-shape answer; whether this host can run the step is a
                // separate one, decided below by the runner checks. Consuming first meant a step
                // onto a node this instance has no runner for — or one already in flight — spent
                // the allowance and released nothing, leaving the operator pressing a button that
                // did nothing and no reason anywhere. Deciding first costs one pre-pass over a set
                // that is at most the frontier.
                const releasable = eligible.filter((n) => {
                    const entity = graph.entityById.get(n.id);
                    return entity ? allowedTaskIDs!.has(n.id) && this.canActOn(entity) : false;
                });
                if (releasable.length === 0) {
                    await this.reportStepReleasedNothing(provider, parentID, gate.taskIDs, graph);
                    continue;
                }

                const typeID = await this.workflowTaskTypeID(provider);
                // Consuming the allowance is the race: exactly one instance clears the marker and
                // releases work; the loser waits for the next allowance. A lost consume is normal.
                if (!typeID || !(await this.claims.TryConsumeStepMarker(provider, parentID, typeID, this.contextUser))) {
                    continue;
                }
            }

            // A graph rolling back starts no new forward work, on any instance: the same rows decide it
            // everywhere (sagaHoldsForwardWork), so no dispatcher claims a step another is skipping.
            const sagaHolds = this.sagaHoldsForwardWork(graph);
            for (const node of eligible) {
                if (allowedTaskIDs && !allowedTaskIDs.has(node.id)) continue;
                const entity = graph.entityById.get(node.id);
                if (!entity) continue;
                if (sagaHolds && !IsCompensationTask(entity)) {
                    if (!IsFinallyAction(entity) || !['Compensated', 'CompensationFailed', 'CompensationEscalated'].includes(
                        graph.parentMetadata?.sagaState ?? '',
                    )) continue;
                }
                // A scheduled retry waits for its moment. The claim procedure enforces this on the
                // database clock; skipping here only saves a claim attempt that would be refused.
                if (entity.NextAttemptAt && new Date(entity.NextAttemptAt).getTime() > Date.now()) continue;

                // Human tasks are never dispatched — a person completes them. But "eligible" is the
                // moment that person can finally act, and nothing else in the system knows it has
                // arrived: the task sat Pending behind prerequisites, and no save touched it when
                // they cleared. Without a notification here a workflow simply stops, waiting on
                // someone who was never told. That silent stall is the failure mode this exists to
                // prevent, so it happens on the eligibility check rather than at submission.
                if (WaitingStepKindOf(entity)) {
                    // External, Wait and provider-Human steps are never claimed — nothing runs them.
                    // Reaching one marks it waiting (once) and, for a provider-Human step, raises it.
                    // Tested before the key columns, which none of them carry.
                    await this.reachWaitingStep(entity, graph, provider);
                    continue;
                } else if (entity.StepType === 'Decision') {
                    // Tested before the key columns: a Decision carries its decision prompt in
                    // PromptID, but it runs on the decision runner, which every dispatcher has — so
                    // a host with no PROMPT runner must not leave it Pending.
                } else if (entity.ActionID) {
                    // An action node this host has no runner for is left Pending rather than
                    // claimed. Claiming it would take ownership of work this process cannot do, and
                    // the claim would then have to expire before any host that CAN do it gets a
                    // turn — a self-inflicted stall on a mixed deployment.
                    if (!this.actionRunner) continue;
                } else if (entity.PromptID) {
                    // A prompt node — including a loop that repeats a prompt — is assigned through
                    // PromptID and carries NEITHER ActionID nor AgentID. Without this branch it fell
                    // through to the test below and was treated as a task waiting on a PERSON: the
                    // workflow notified a human who had nothing to do and then stopped forever.
                    // That is precisely the misclassification the step-kind rules warn about, and it
                    // is silent — the graph sits In Progress looking like it is still working.
                    if (!this.promptRunner) continue;
                } else if (!entity.AgentID) {
                    // No runner column at all — a person completes this one. Asked through the same
                    // predicate the human settle/expiry sweeps use, so a task that gets NOTIFIED here
                    // is a task those sweeps can later see; the two disagreeing is how a human task
                    // ends up asked and then never settled.
                    if (!IsHumanTask(entity)) {
                        // Neither a runner nor a person: nothing can ever move this. Loud, because
                        // the alternative is a graph that waits forever on nobody.
                        if (!this.reportedNoRunner.Has(entity.ID)) {
                            this.reportedNoRunner.Set(entity.ID, { GraphID: entity.ParentID });
                            LogError(
                                `[TaskGraphDispatcher] Task '${entity.Name}' (${entity.ID}) has no runner ` +
                                `assignment and is not a human step — nothing can execute it. The graph will stall.`,
                            );
                        }
                        continue;
                    }
                    await this.notifyHumanTaskReady(entity, provider, graph.parent);
                    continue;
                }

                if (this.inFlight.has(entity.ID)) continue;
                claimable.push({
                    ID: entity.ID,
                    taskId: entity.ID,
                    ParentID: entity.ParentID,
                    Name: entity.Name,
                    taskEntity: entity,
                    parentTask: graph.parent ?? null,
                    parentMetadata: graph.parentMetadata,
                    dependencyOutputs: this.extractDependencyOutputsFromGraph(entity.ID, graph),
                    upstreamTasks: this.upstreamTasksInGraph(entity.ID, graph),
                    upstreamOf: this.upstreamLookupInGraph(graph),
                });
                if (claimable.length >= limit) break;
            }

            if (debug.skipBreakpointTaskID) {
                const skip = debug.skipBreakpointTaskID;
                const claimedThisPass = claimable.some((t) => UUIDsEqual(t.ID, skip));
                const stillEligible = eligible.some((n) => UUIDsEqual(n.id, skip));
                if (claimedThisPass || !stillEligible) {
                    await this.clearSkipBreakpoint(provider, parentID);
                }
            }
        }
        return { tasks: claimable, stats };
    }

    private async clearSkipBreakpoint(provider: IMetadataProvider, parentTaskID: string): Promise<void> {
        const typeID = await this.workflowTaskTypeID(provider);
        if (!typeID) return;
        await this.claims.TryWriteDebugFields(
            provider,
            parentTaskID,
            [TaskClaimStore.DebugField('$.debug.skipBreakpointTaskID', { Kind: 'null' })],
            typeID,
            this.contextUser,
        );
    }

    /**
     * Drops the per-graph frame-dedup state for a graph that has settled.
     *
     * `ownerByParentID` is deliberately NOT purged here: it is the delivery key for the
     * `GraphSettled` frame emitted moments earlier and for any rescue-sweep pass that revisits the
     * graph, it is one small string per graph, and ownership never changes — the cost of keeping it
     * is bounded and the cost of losing it is a re-query on a path that is meant to be cheap.
     */
    private forgetGraphObservability(parentTaskID: string): void {
        this.emittedGateVerdicts.delete(parentTaskID);
        this.nodeProgressLastEmit.delete(parentTaskID);
        this.announcedPaused.delete(parentTaskID);
        this.debugStateByGraph.delete(parentTaskID);
        this.governance.ForgetGraph(parentTaskID);
    }

    /**
     * Hands a waiting step the dispatcher has found eligible to the waiting-step runner, with the
     * payload it is reached with — computed exactly as a runner's starting payload is, so a
     * `payload.<path>` in a Wait's `until` or an External's correlation key reads the same values a
     * branch condition would.
     */
    private async reachWaitingStep(entity: MJTaskEntity, graph: GraphState, provider: IMetadataProvider): Promise<void> {
        if (entity.ClaimedBy === WAITING_STEP_MARKER) return;
        const parsed = ParseTaskInputPayload(entity.ID, entity.InputPayload);
        const authored = 'Payload' in parsed && parsed.Payload && typeof parsed.Payload === 'object' && !Array.isArray(parsed.Payload)
            ? (parsed.Payload as Record<string, unknown>)
            : null;
        const payload = MergedPayload(authored, this.extractDependencyOutputsFromGraph(entity.ID, graph));
        const owner = graph.parentMetadata.submittedByUserID ?? null;
        // The same taint a runner would be given for this node. A waiting step runs nothing, but it
        // hands its input on, so the steps after it must be gated by what reached it — and a
        // security refusal on the node reads as tainted, as it does everywhere else.
        const context = await this.graphContext(provider, entity, { parentTask: graph.parent, parentMetadata: graph.parentMetadata });
        const envelope = this.nodeEnvelope(entity, context, {
            upstreamTasks: this.upstreamTasksInGraph(entity.ID, graph),
            upstreamOf: this.upstreamLookupInGraph(graph),
        });
        const statusChanged = await this.waitingSteps.Reach(
            { Task: entity, Payload: payload, OwnerUserID: owner, InputTainted: this.inputTaintOf(envelope) },
            provider,
        );
        // Announced only when THIS reach actually parked the step: `Reach` returns false without
        // setting the marker when another instance won the claim (that instance announces it), and
        // returns true when the step failed or a held signal completed it at once — neither is a
        // wait. Emitting unconditionally showed enrollments Waiting on steps that never parked.
        if (!IsConfirmedWaitingPark(statusChanged, entity.ClaimedBy)) return;
        // Announced once per reach (the marker guard above stops repeats), so a viewer — and an
        // enrollment funnel — sees the run park on a clock or a system instead of appearing to stall.
        this.emit({
            Kind: 'TaskWaiting',
            ParentTaskID: entity.ParentID ?? entity.ID,
            OwnerUserID: owner,
            TaskID: entity.ID,
            TaskName: entity.Name,
            Status: entity.Status,
        });
    }

    /**
     * Whether THIS host can act on a task right now — the runner-availability question, asked
     * without acting on it.
     *
     * Mirrors the checks in the claim loop so a step allowance is spent only when something will
     * actually move. A human step counts as actionable: stepping onto one legitimately produces a
     * notification rather than a claim.
     */
    private canActOn(entity: MJTaskEntity): boolean {
        if (this.inFlight.has(entity.ID)) return false;
        // Reaching a waiting step is an act: it marks the step and may raise it with a provider.
        if (WaitingStepKindOf(entity)) return true;
        // Before the PromptID test, for the reason given in `findClaimableTasks`.
        if (entity.StepType === 'Decision') return true;
        if (entity.ActionID) return !!this.actionRunner;
        if (entity.PromptID) return !!this.promptRunner;
        if (entity.AgentID) return true;
        return IsHumanTask(entity);
    }

    /**
     * Says why a step press released nothing, instead of leaving the allowance spent and the
     * console silent.
     *
     * The allowance is deliberately NOT consumed on this path — the operator's intent stands, and
     * the step will release as soon as the named work becomes actionable (a runner arrives, an
     * in-flight task finishes). Announced once per pass rather than logged only, because the person
     * waiting is looking at the console, not the server log.
     */
    private async reportStepReleasedNothing(
        provider: IMetadataProvider,
        parentTaskID: string,
        requestedTaskIDs: readonly string[],
        graph: GraphState,
    ): Promise<void> {
        const names = requestedTaskIDs
            .map((id) => graph.entityById.get(id)?.Name)
            .filter((n): n is string => !!n);
        const subject = names.length > 0 ? `"${names.join('", "')}"` : 'the next step';
        const reason =
            `Step is still waiting: ${subject} cannot start on this server yet — it is already ` +
            `running, or no runner for that step type is loaded here. The step will release as ` +
            `soon as it can; nothing was lost.`;

        LogStatus(`[TaskGraphDispatcher] Step on graph ${parentTaskID} released nothing: ${reason}`);
        this.emit({
            Kind: 'StepRefused',
            ParentTaskID: parentTaskID,
            OwnerUserID: await this.resolveOwner(provider, parentTaskID),
            TaskID: requestedTaskIDs[0],
            TaskName: names[0],
            Reason: reason,
        });
    }

    /**
     * Marks a human task as notified, so the request is raised exactly once.
     *
     * @returns true when this call wrote the marker, so this instance is the one that notifies
     */
    private async markHumanTaskNotified(task: MJTaskEntity, provider: IMetadataProvider): Promise<boolean> {
        // Guarded, not a full-row save against a snapshot (R3-5). This row was loaded at the top of
        // the pass; a full-row write could revert a status it has reached since, and two instances
        // could both stamp it after both having seen it absent. The predicate makes it once-only.
        if (await this.claims.TryMarkHumanNotified(provider, task.ID, HUMAN_TASK_NOTIFIED_MARKER, this.contextUser)) {
            task.ClaimedBy = HUMAN_TASK_NOTIFIED_MARKER;
            return true;
        }
        // Rowcount 0 is ordinary: another instance marked it, or the task is no longer Pending.
        // Either way this instance has nothing left to do about the notification. A write that never
        // ran is different: the row still says nobody was asked.
        if (this.claims.LastWriteFailed) this.backOffRaise(task);
        return false;
    }

    /**
     * Records a failed raise on the step: tried again later while attempts remain, otherwise Failed
     * with the reason, where `TaskGraph.RetryTask` raises it afresh. The same ending a provider-Human
     * step gets ({@link WaitingStepRunner}), except that the attempts are spread over polls and counted
     * on the row, so they survive a restart and every instance shares one count.
     *
     * @param permanent true when trying again cannot help, so the step fails on this attempt
     */
    private async recordRaiseFailure(task: MJTaskEntity, provider: IMetadataProvider, message: string, permanent: boolean): Promise<void> {
        const maxAttempts = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxHumanRequestRaiseAttempts;
        const attempt = task.AttemptCount + 1;
        const isFinal = permanent || attempt >= maxAttempts;
        const reason = `The request for a person to complete this step could not be created (attempt ${attempt}): ${message.trim().replace(/\.$/, '')}.`;

        const recorded = await this.claims.TryRecordRaiseFailure(provider, task.ID, {
            ExpectedAttemptCount: task.AttemptCount,
            RetryDelayMs: isFinal ? null : RetryBackoffMs(attempt, HUMAN_RAISE_BACKOFF_BASE_MS),
            ErrorMessage: reason,
        }, this.contextUser);
        if (!recorded) {
            // Refused means another instance recorded it or the step moved on: nothing to say. A write
            // that never ran is logged by the store, without the reason this instance was writing it.
            if (!this.claims.LastWriteFailed) return;
            this.backOffRaise(task);
            LogError(`[TaskGraphDispatcher] Task ${task.ID}: ${reason} This could not be recorded on the step, so it is tried again later.`);
            return;
        }
        if (!isFinal) {
            // The step shows the error and when it is tried again, so the log says it once, as it starts.
            if (attempt === 1) LogStatus(`[TaskGraphDispatcher] Task ${task.ID} ('${task.Name}') will be tried again. ${reason}`);
            return;
        }
        LogError(
            `[TaskGraphDispatcher] Task ${task.ID} ('${task.Name}') failed. ${reason} ` +
            `Once the cause is fixed, TaskGraph.RetryTask asks again.`,
        );
        this.emit({
            Kind: 'TaskFailed',
            ParentTaskID: task.ParentID ?? task.ID,
            OwnerUserID: await this.resolveOwner(provider, task.ParentID ?? task.ID),
            TaskID: task.ID,
            TaskName: task.Name,
            Status: 'Failed',
            ErrorMessage: reason,
        });
    }

    /** Leaves a step's raise alone on this instance for a while, because its row could not be written. */
    private backOffRaise(task: MJTaskEntity): void {
        this.unrecordedRaises.Set(task.ID, { GraphID: task.ParentID, RetryAt: Date.now() + FAILED_GRAPH_BACKOFF_MS });
    }

    /** True while {@link backOffRaise} still holds for the step. Forgets it once it does not. */
    private raiseIsBackingOff(taskID: string): boolean {
        const held = this.unrecordedRaises.Get(taskID);
        if (!held) return false;
        if (held.RetryAt > Date.now()) return true;
        this.unrecordedRaises.Delete(taskID);
        return false;
    }

    /**
     * Raises the `MJ: AI Agent Requests` row a person answers to release this step.
     *
     * **Why that entity rather than something new.** It already models everything a workflow's human
     * step needs — who is being asked, what for, a typed response schema, priority, expiry, and an
     * inbox surface people already use. A second HITL substrate beside it would split the inbox in
     * two and leave one of them without expiry or permissions.
     *
     * **What it deliberately does NOT set is `ResumingAgentRunID`.** A request normally suspends an
     * agent run and resumes it. A workflow needs none of that: the graph OUTLIVES the run that
     * submitted it, so nothing is suspended — the task sits Pending, every other branch keeps
     * running, and answering settles the task. That column staying null is meaningful, not missing.
     */
    private async raiseHumanRequest(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        preloadedParent?: MJTaskEntity | null,
    ): Promise<HumanRequestRaiseResult> {
        try {
            const existing = await this.findOpenRequests(provider, task.ID);
            if (existing.length > 0) {
                // Somebody IS waiting on this task — but "somebody" may be two rows, so collapse
                // before returning. Free: the rows are already in hand.
                await this.withdrawDuplicateRequests(provider, task.ID, existing, existing[0].ID);
                return { Outcome: 'raised' };
            }

            const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(
                'MJ: AI Agent Requests', this.contextUser,
            );
            request.NewRecord();
            request.OriginatingTaskID = task.ID;
            // A human task has NO AgentID of its own — that column names what EXECUTES a step, and
            // a person is not an agent. The request still needs one, so it carries the agent that
            // owns the workflow: the graph's own agent, which is who is asking.
            const owningAgentID = await this.owningAgentOf(provider, task, preloadedParent);
            if (!owningAgentID) {
                // PERMANENT: a graph with no owning agent will not acquire one by being asked
                // again. Graphs submitted before the provenance stamp landed are all in this state.
                LogError(
                    `[TaskGraphDispatcher] Task ${task.ID} needs a person, but its workflow has no ` +
                    `agent to ask on behalf of, so no request can be raised. The task stays Pending ` +
                    `and visible in the Tasks UI; it will not be retried.`,
                );
                // Said here, so the sweep that finds it waiting without a request does not say it again.
                this.reportedRequestNotSeen.Set(task.ID, { GraphID: task.ParentID });
                return { Outcome: 'no-asker' };
            }
            request.AgentID = owningAgentID;
            request.RequestForUserID = task.UserID;
            request.RequestedAt = new Date();
            request.Status = 'Requested';
            request.Request = task.Description || `A workflow is waiting on you to complete "${task.Name}".`;
            // The graph's own run is the provenance a reader follows back to see what led here.
            request.OriginatingAgentRunID = await this.submittingRunOf(provider, task, preloadedParent);

            // The deadline, when the author set one. `expireOverdueRequests` has always been able to
            // enforce this — it expires the request and fails the step so a give-up edge can route
            // around it — but nothing ever WROTE the column, so that whole path had never run outside
            // a test and a workflow waiting on someone who left the company waited forever.
            // Absent means no deadline, deliberately: expiring on a timeout nobody chose would be
            // worse than waiting.
            const expiresInHours = this.parseConfiguration(task)?.human?.expiresInHours;
            if (expiresInHours && expiresInHours > 0) {
                request.ExpiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);
            }

            if (await this.saveWithRuntimeAuthority(request, 'MJ: AI Agent Requests')) {
                // INSERT-THEN-RESELECT (R3-5). The check above is read-then-write in a system whose
                // every other cross-instance write is a CAS, and there is no unique index behind it —
                // so two overlapping instances both read "none open", both insert, and both ping the
                // assignee. When one is answered, `settleAnsweredHumanTasks` settles from the single
                // latest terminal request and NOTHING ever touches the other: the withdrawal paths
                // fire only on skips and cancels, and both human sweeps scope to `Pending` tasks,
                // which the settled task no longer is. The duplicate becomes a durable, unanswerable,
                // immortal inbox item — the zombie class R2-10 removed from the skip paths.
                //
                // Checking harder is what created the window, so the resolution is to let both
                // inserts happen and then agree on a winner: the oldest open row. A loser withdraws
                // its own row and returns `raised` — somebody IS waiting on this task, which is what
                // the caller needs to know.
                await this.withdrawDuplicatesAfterRaise(provider, task.ID, request.ID);
                return { Outcome: 'raised' };
            }
            // A security policy or a broken reference refuses the next attempt too. Anything else may
            // pass (a timeout, a dropped connection), and the attempt limit bounds it if it does not.
            const result = request.LatestResult;
            if (result?.CreatedRowNotReturned) {
                // The insert may well have committed, and the open-request check above cannot see it
                // either, so each further attempt would ask the person again. A retry, once the rows
                // can be read, finds the stored request and uses it.
                return {
                    Outcome: 'permanent-failure',
                    Message: 'the database returned no row for it. It may be stored where this server cannot read it, for example behind a security policy',
                };
            }
            return {
                Outcome: IsAccessDenied(result) || IsConstraintViolation(result) ? 'permanent-failure' : 'transient-failure',
                Message: result?.CompleteMessage || 'the save was refused without a reason',
            };
        } catch (e) {
            // Never thrown on: it would abort the whole dispatch pass for every other branch. The
            // caller records it on the step, which bounds how often it can happen.
            return { Outcome: 'transient-failure', Message: e instanceof Error ? e.message : String(e) };
        }
    }

    /**
     * The re-read half of insert-then-reselect. Its failure is not the raise's failure: the request
     * exists, and {@link reconcileWaitingHumanTasks} collapses duplicates on every later pass.
     */
    private async withdrawDuplicatesAfterRaise(provider: IMetadataProvider, taskID: string, requestID: string): Promise<void> {
        try {
            await this.withdrawDuplicateRequests(provider, taskID, await this.findOpenRequests(provider, taskID), requestID);
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not check task ${taskID} for duplicate requests: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * The agent that owns this task's workflow — who the request is asked on behalf of.
     *
     * Reads the graph's parent row, falling back to the run that submitted it. A human step has no
     * agent of its own by design: `AgentID` names what EXECUTES a step, and a person is not an agent.
     *
     * @returns the agent, or null when the workflow names none
     * @throws when a row that does exist cannot be read, which says nothing about who owns the workflow
     */
    private async owningAgentOf(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        preloadedParent?: MJTaskEntity | null,
    ): Promise<string | null> {
        if (task.AgentID) return task.AgentID;
        if (!task.ParentID) return null;
        let parent = preloadedParent ?? null;
        if (!parent) {
            parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (!(await parent.Load(task.ParentID))) throw new Error(`The step's workflow ${task.ParentID} could not be read.`);
        }
        if (parent.AgentID) return parent.AgentID;

        if (!parent.AgentRunID) return null;
        const run = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
        if (!(await run.Load(parent.AgentRunID))) throw new Error(`The agent run ${parent.AgentRunID} that submitted the workflow could not be read.`);
        return run.AgentID;
    }

    /**
     * Every still-open request for a task, oldest first.
     *
     * Plural, and ordered, for one reason each. Ordered, because the oldest row is the one every
     * instance must agree is "the" request — it is the one the assignee most likely already saw,
     * and the one `withdrawDuplicateRequests` keeps; unordered, two instances could each decide a
     * different duplicate was the keeper and withdraw each other's. Plural, because a caller that
     * only ever sees the first cannot notice there are two, which is how the duplicate below
     * survived: every reader of this took `[0]` and moved on.
     */
    private async findOpenRequests(
        provider: IMetadataProvider,
        taskID: string,
    ): Promise<MJAIAgentRequestEntity[]> {
        const requests = await this.readRequests(provider, taskID);
        if ('Error' in requests) throw requests.Error;
        return requests.Results.filter((r) => r.Status === 'Requested');
    }

    /**
     * Every request ever raised for a task, whatever its status, oldest first. A failed read is
     * returned as an error rather than as no rows: "none" makes the callers ask a person again.
     */
    private async readRequests(
        provider: IMetadataProvider,
        taskID: string,
    ): Promise<{ Results: MJAIAgentRequestEntity[] } | { Error: Error }> {
        const result = await RunView.FromMetadataProvider(provider).RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `OriginatingTaskID='${taskID}'`,
                OrderBy: '__mj_CreatedAt ASC, ID ASC',
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.contextUser,
        );
        const validated = ValidateDecisionReadResult(result, {
            EntityName: 'MJ: AI Agent Requests',
            OperationName: 'TaskGraphDispatcher.readRequests',
        });
        if (!('Error' in validated)) return { Results: validated.Results };
        if (validated.Truncated) throw validated.Error;
        return { Error: validated.Error };
    }

    /**
     * Settles a human task from the request a person answered.
     *
     * Runs on the poll rather than on a save hook, because the answer can arrive through any surface
     * — the inbox, the API, a conversation — and only the dispatcher knows how to release the rest
     * of the graph afterwards.
     *
     * **`ResponseData` becomes the task's output.** That is what makes a human step useful rather
     * than a gate: a downstream edge can branch on what the person actually said, typed by the
     * request's own ResponseSchema. A step that only recorded "approved" would force every decision
     * back into a separate action.
     */
    private async settleAnsweredHumanTasks(
        provider: IMetadataProvider,
        graphID: string,
        pendingHumanTasks?: readonly MJTaskEntity[],
    ): Promise<number> {
        let tasksToInspect: readonly MJTaskEntity[];
        if (pendingHumanTasks) {
            tasksToInspect = pendingHumanTasks.filter((t) => t.Status === 'Pending');
        } else {
            const waiting = await RunView.FromMetadataProvider(provider).RunView<MJTaskEntity>(
                {
                    EntityName: 'MJ: Tasks',
                    ExtraFilter: `ParentID='${graphID}' AND ${HumanTaskSQL()} AND Status='Pending'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                    IgnoreMaxRows: true,
                },
                this.contextUser,
            );
            const validatedWaiting = ValidateDecisionReadResult(waiting, {
                EntityName: 'MJ: Tasks',
                OperationName: 'TaskGraphDispatcher.settleAnsweredHumanTasks',
            });
            if ('Error' in validatedWaiting) {
                if (validatedWaiting.Truncated) throw validatedWaiting.Error;
                return 0;
            }
            tasksToInspect = validatedWaiting.Results;
        }

        let settledCount = 0;
        for (const task of tasksToInspect) {
            const request = await this.answeredRequestFor(provider, task.ID);
            if (!request) continue;

            const rejected = request.Status === 'Rejected';
            const expired = request.Status === 'Expired';

            task.Status = rejected || expired ? 'Failed' : 'Complete';
            task.CompletedAt = new Date();
            task.PercentComplete = rejected || expired ? 0 : 100;
            task.ClaimedBy = null;
            task.ClaimExpiresAt = null;
            task.OutputPayload = request.ResponseData ?? null;
            if (rejected) {
                task.ErrorMessage = request.Comments || 'A person rejected this step.';
            } else if (expired) {
                // Stated as a failure rather than left Pending. A workflow blocked forever on
                // someone who never answered — who may have left the company — is the silent stall
                // this whole path exists to avoid, and a give-up edge can now route around it.
                task.ErrorMessage = 'Nobody answered this step before its request expired.';
            } else {
                task.ErrorMessage = null;
                // Who answered: the step's review clears taint only when its assignee gave it
                // (HumanReviewClearsTaint). The request records its responder server-side when answered.
                task.Configuration = this.configurationWithCompletedBy(task, request.ResponseByUserID);
            }

            if (!(await this.saveWithRuntimeAuthority(task))) {
                LogError(
                    `[TaskGraphDispatcher] Could not settle human task ${task.ID}: ` +
                    `${task.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
                continue;
            }
            settledCount++;

            // WITHDRAW EVERY OTHER OPEN ASK FOR THIS STEP (R3-5).
            //
            // The step is terminal now, so both human sweeps — which scope to `Pending` tasks — will
            // never look at it again, and any request still `Requested` is un-answerable and
            // immortal: the assignee keeps seeing "a workflow is waiting on you" for a step that is
            // finished. Duplicates only arose from the raise race fixed above, but this also
            // retroactively cleans the ones already minted, which the raise-side fix cannot reach.
            await this.withdrawOpenRequests(
                provider, [task.ID], 'This step has been settled; the request is no longer open.',
            );
        }
        return settledCount;
    }

    /**
     * Reconciles the requests behind human steps that are waiting on somebody.
     *
     * Two things can be wrong with a waiting step, and both are silent. It can have NO open request
     * — the cancel case below — or it can have MORE than one, which the raise cannot fix because it
     * never runs again for a notified task. Both are corrected here, on the only sweep that visits
     * these tasks every pass.
     *
     * **Re-opening a human step whose request was CANCELLED.**
     *
     * `answeredRequestFor` deliberately excludes `Canceled`, because cancelling withdraws the ASK
     * rather than deciding the step — the task is supposed to keep waiting "for whatever replaces
     * it". Nothing replaced it. `raiseHumanRequest` refuses to raise twice (the notified marker on
     * `ClaimedBy` is what stops the notification storm), so a cancelled request left the task Pending
     * with no open request and no path to acquiring one: a workflow waiting forever on a question
     * nobody is being asked.
     *
     * Clearing the marker is the whole fix — the next poll sees an un-notified Pending human task
     * and raises a fresh request, which is exactly the replacement the design assumed. Bounded by
     * human action: it takes another person cancelling again to come back here.
     *
     * **Only a cancelled request that was actually read re-opens a step.** Seeing no request at all
     * is not evidence of one: a security policy that hides the rows looks exactly the same, and
     * re-opening on it asked people twice and set off the raise again on every poll (#7921).
     */
    private async reconcileWaitingHumanTasks(
        provider: IMetadataProvider,
        graphID: string,
        pendingHumanTasks?: readonly MJTaskEntity[],
    ): Promise<void> {
        let tasksToInspect: readonly MJTaskEntity[];
        if (pendingHumanTasks) {
            tasksToInspect = pendingHumanTasks.filter(
                (t) => t.Status === 'Pending' && t.ClaimedBy === HUMAN_TASK_NOTIFIED_MARKER,
            );
        } else {
            const waiting = await RunView.FromMetadataProvider(provider).RunView<MJTaskEntity>(
                {
                    EntityName: 'MJ: Tasks',
                    // `StepType` is NULLABLE, and rows predating the column exist (4 in the reference
                    // database at the time of writing). None currently carry a UserID, but a human task
                    // written by any path that set the assignee without the discriminator would be
                    // invisible to a `StepType='Human'` filter and stay dead forever after a cancel —
                    // the exact stall this method exists to end. The notified marker already narrows
                    // this to tasks the dispatcher raised a request for, so the widening cannot pull in
                    // unrelated work.
                    ExtraFilter:
                        `ParentID='${graphID}' AND Status='Pending' ` +
                        `AND ${HumanTaskSQL()} ` +
                        `AND ClaimedBy='${HUMAN_TASK_NOTIFIED_MARKER}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                    IgnoreMaxRows: true,
                },
                this.contextUser,
            );
            const validatedWaiting = ValidateDecisionReadResult(waiting, {
                EntityName: 'MJ: Tasks',
                OperationName: 'TaskGraphDispatcher.reconcileWaitingHumanTasks',
            });
            if ('Error' in validatedWaiting) {
                if (validatedWaiting.Truncated) throw validatedWaiting.Error;
                return;
            }
            tasksToInspect = validatedWaiting.Results;
        }

        for (const task of tasksToInspect) {
            const requests = await this.readRequests(provider, task.ID);
            if ('Error' in requests) {
                this.reportRequestNotSeenOnce(task, `its requests could not be read (${requests.Error.message})`);
                continue;
            }
            if (requests.Results.length === 0) {
                this.reportRequestNotSeenOnce(task, 'this server sees no request for it: a security policy hides it, it was deleted, or none could be raised because the workflow has no agent');
                continue;
            }
            this.reportedRequestNotSeen.Delete(task.ID);

            // Re-opened only when there is nothing live AND nothing terminal. A task with an open
            // request is simply waiting; one with a terminal request is settled on the next pass by
            // settleAnsweredHumanTasks, and re-raising either would ask the same question twice.
            const open = requests.Results.filter((r) => r.Status === 'Requested');
            if (open.length > 0) {
                // Waiting, correctly — but on however many asks happen to exist. Collapse them here
                // or nothing ever will: the raise is behind the notified marker for good.
                await this.withdrawDuplicateRequests(provider, task.ID, open, open[0].ID);
                continue;
            }
            if (requests.Results.some((r) => r.Status !== 'Canceled')) continue;

            LogStatus(
                `[TaskGraphDispatcher] The request for '${task.Name}' was cancelled and nothing ` +
                `replaced it; asking again.`,
            );
            task.ClaimedBy = null;
            if (!(await task.Save())) {
                LogError(
                    `[TaskGraphDispatcher] Could not re-open cancelled human task ${task.ID}: ` +
                    `${task.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }
    }

    /** Says once that an asked step is left waiting although its request cannot be seen, and why. */
    private reportRequestNotSeenOnce(task: MJTaskEntity, why: string): void {
        if (this.reportedRequestNotSeen.Has(task.ID)) return;
        this.reportedRequestNotSeen.Set(task.ID, { GraphID: task.ParentID });
        LogError(
            `[TaskGraphDispatcher] Human step '${task.Name}' (${task.ID}) is waiting for a person, but ${why}. ` +
            `It is left waiting and is not asked again. If there is no request, complete the step or cancel its workflow.`,
        );
    }

    /** The step's Configuration with `runtime.completedByUserID` set to `userID` (removed when there is none). */
    private configurationWithCompletedBy(task: MJTaskEntity, userID: string | null): string {
        const existing = this.parseConfiguration(task) as TaskStepConfiguration | undefined;
        const { completedByUserID: _previous, ...runtime } = existing?.runtime ?? {};
        return JSON.stringify({ ...existing, runtime: { ...runtime, ...(userID ? { completedByUserID: userID } : {}) } });
    }

    /**
     * Saves a row inside {@link TASK_GRAPH_RUNTIME_SECURITY_OPERATION}, bound to this dispatcher's user and to
     * the row's entity: the one scope in which `MJTaskEntityServer` accepts a write of a task's runtime
     * security fields, and `MJAIAgentRequestEntityServer` accepts a new request for a workflow step. Only
     * the save runs inside it.
     */
    private saveWithRuntimeAuthority(row: { Save(): Promise<boolean> }, entityName: 'MJ: Tasks' | 'MJ: AI Agent Requests' = 'MJ: Tasks'): Promise<boolean> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [entityName],
                userId: this.contextUser.ID,
            },
            () => row.Save(),
        );
    }

    /** The answered (or expired) request for a task, if any. */
    private async answeredRequestFor(
        provider: IMetadataProvider,
        taskID: string,
    ): Promise<MJAIAgentRequestEntity | null> {
        const result = await RunView.FromMetadataProvider(provider).RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                // Everything terminal. 'Canceled' is deliberately absent: a cancelled request means
                // the ASK was withdrawn, not that the step was decided, so the task keeps waiting
                // for whatever replaces it.
                ExtraFilter:
                    `OriginatingTaskID='${taskID}' AND Status IN ('Approved','Rejected','Responded','Expired')`,
                OrderBy: 'RespondedAt DESC',
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.contextUser,
        );
        const validated = ValidateDecisionReadResult(result, {
            EntityName: 'MJ: AI Agent Requests',
            OperationName: 'TaskGraphDispatcher.answeredRequestFor',
        });
        if ('Error' in validated) {
            if (validated.Truncated) throw validated.Error;
            return null;
        }
        return validated.Results[0] ?? null;
    }

    /**
     * Expires requests whose deadline has passed.
     *
     * A deadline that nothing enforces is a comment. Without this an `ExpiresAt` in the past leaves
     * the request `Requested` forever and the workflow waiting on it just as long.
     */
    private async expireOverdueRequests(
        provider: IMetadataProvider,
        graphID: string,
        pendingHumanTasks?: readonly MJTaskEntity[],
    ): Promise<void> {
        let ids: string[];
        if (pendingHumanTasks) {
            ids = pendingHumanTasks.filter((t) => t.Status === 'Pending').map((r) => `'${r.ID}'`);
        } else {
            // Scoped by an explicit id list rather than a subquery against a view name, so this reads
            // the same on any provider rather than assuming a SQL dialect and a physical view.
            const humanTasks = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Tasks',
                    Fields: ['ID'],
                    ExtraFilter: `ParentID='${graphID}' AND ${HumanTaskSQL()} AND Status='Pending'`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                this.contextUser,
            );
            const validatedHumanTasks = ValidateDecisionReadResult(humanTasks, {
                EntityName: 'MJ: Tasks',
                OperationName: 'TaskGraphDispatcher.expireOverdueRequests.humanTasks',
            });
            if ('Error' in validatedHumanTasks) {
                if (validatedHumanTasks.Truncated) throw validatedHumanTasks.Error;
                return;
            }
            ids = validatedHumanTasks.Results.map((r) => `'${r.ID}'`);
        }
        if (ids.length === 0) return;

        const nowISO = new Date().toISOString();
        const overdue = await RunView.FromMetadataProvider(provider).RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter:
                    `Status='Requested' AND ExpiresAt IS NOT NULL AND ExpiresAt < '${nowISO}' ` +
                    `AND OriginatingTaskID IN (${ids.join(',')})`,
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.contextUser,
        );
        const validatedOverdue = ValidateDecisionReadResult(overdue, {
            EntityName: 'MJ: AI Agent Requests',
            OperationName: 'TaskGraphDispatcher.expireOverdueRequests.overdue',
        });
        if ('Error' in validatedOverdue) {
            if (validatedOverdue.Truncated) throw validatedOverdue.Error;
            return;
        }

        for (const request of validatedOverdue.Results) {
            request.Status = 'Expired';
            if (!(await request.Save())) {
                LogError(`[TaskGraphDispatcher] Could not expire request ${request.ID}.`);
            }
        }
    }

    /** The agent run that submitted this task's graph, for provenance on the request. */
    private async submittingRunOf(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        preloadedParent?: MJTaskEntity | null,
    ): Promise<string | null> {
        if (!task.ParentID) return null;
        if (preloadedParent) return preloadedParent.AgentRunID;
        try {
            const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            return (await parent.Load(task.ParentID)) ? parent.AgentRunID : null;
        } catch {
            return null;
        }
    }

    /** Loads a graph's children and edges in the shapes both the algorithms and mutation need. */
    /** A graph state with no steps: what a parent with no children, or one that is not a workflow, loads as. */
    private emptyGraphState(parentTaskID: string, parent: MJTaskEntity | null): GraphState {
        return {
            parentTaskID,
            parent,
            parentMetadata: ParseTaskGraphParentMetadata(parent?.InputPayload ?? null),
            nodes: [], edges: [], entityById: new Map(),
            rawDependencies: [],
            unreachableTaskIDs: new Set(), cascadeSkipTaskIDs: new Set(),
            skipSeedTaskIDs: new Set(), holdTaskIDs: new Set(),
            handledFailureIDs: new Set(),
        };
    }

    private async loadGraphState(
        provider: IMetadataProvider,
        parentTaskID: string,
        debug?: TaskGraphDebugState,
        preloadedParent?: MJTaskEntity | null,
    ): Promise<GraphState> {
        const rv = RunView.FromMetadataProvider(provider);
        // BypassCache throughout: task status is written by the claim protocol's direct SQL, which
        // fires no cache invalidation. See findActiveGraphIDs.
        const childrenResult = await rv.RunView<MJTaskEntity>(
            { EntityName: 'MJ: Tasks', ExtraFilter: `ParentID='${parentTaskID}'`, ResultType: 'entity_object', BypassCache: true, IgnoreMaxRows: true },
            this.contextUser,
        );
        const children = AssertRunViewNotTruncated(childrenResult, {
            EntityName: 'MJ: Tasks',
            OperationName: 'TaskGraphDispatcher.loadGraphState.children',
        });
        if (children.length === 0) {
            return this.emptyGraphState(parentTaskID, preloadedParent ?? null);
        }

        const idList = children.map((c) => `'${c.ID}'`).join(',');
        const depsResult = await rv.RunView<MJTaskDependencyEntity>(
            { EntityName: 'MJ: Task Dependencies', ExtraFilter: `TaskID IN (${idList})`, ResultType: 'entity_object', BypassCache: true, IgnoreMaxRows: true },
            this.contextUser,
        );
        const deps = AssertRunViewNotTruncated(depsResult, {
            EntityName: 'MJ: Task Dependencies',
            OperationName: 'TaskGraphDispatcher.loadGraphState.dependencies',
        });

        const entityById = new Map(children.map((c) => [c.ID, c]));

        // Read ONCE, and retained on `GraphState` so parent rollup, continuation, human request
        // provenance, and claimed-task execution all reuse the same loaded parent entity and
        // parsed metadata without re-querying `MJ: Tasks`.
        const parent = preloadedParent !== undefined
            ? preloadedParent
            : await this.loadParentTask(provider, parentTaskID);
        // Only a workflow's steps run: its metadata names the user they run as, and a graph is trusted on that alone. A
        // missing parent, or one that is not a parentless task of the workflow type, runs nothing.
        const workflowTypeID = await this.workflowTaskTypeID(provider);
        if (!parent || parent.ParentID != null || !workflowTypeID || !UUIDsEqual(parent.TypeID, workflowTypeID)) {
            LogError(`[TaskGraphDispatcher] ${parentTaskID} has workflow steps but is not a workflow; its steps are not run.`);
            return this.emptyGraphState(parentTaskID, parent ?? null);
        }
        const parentMeta = parent
            ? ParseTaskGraphParentMetadata(parent.InputPayload)
            : ParseTaskGraphParentMetadata(null);
        const effectiveDebug = debug
            ?? this.debugStateByGraph?.get(parentTaskID)
            ?? ParseTaskGraphDebugState(parent?.InputPayload ?? null);
        if (!this.debugStateByGraph?.has(parentTaskID)) {
            this.debugStateByGraph?.set(parentTaskID, effectiveDebug);
        }
        const failureSemantics = parentMeta.failureSemantics;
        // The invocation's own parameters, carried on the parent so a condition evaluated by any
        // instance sees what the walker saw (R3-3).
        const invocation: ConditionInvocation = {
            Data: parentMeta.invocation?.data,
            Context: parentMeta.invocation?.context,
        };
        // The graph's Decision answers, read ONCE from the Decision steps' own rows. Every condition
        // this pass evaluates sees the same answers, and one reading an answer that is not settled
        // holds instead of reading false (plan 4.5).
        const decisions = ResolveGraphDecisions(children);

        // Conditional edges are resolved HERE, before eligibility runs, by dropping edges whose
        // condition does not hold. Expressing it as edge removal rather than as a second rule inside
        // the eligibility algorithm is what keeps one definition of "ready": a task with no live
        // incoming edges is ready for exactly the same reason a task with no edges at all is.
        //
        // An edge whose condition cannot be evaluated is KEPT, which is the opposite of the flow
        // executor's choice and deliberately so. There, a broken condition means an edge is not
        // followed and the graph moves on. Here it would mean a prerequisite silently disappears and
        // the dependent task runs early — turning a typo into out-of-order execution. Keeping the
        // edge instead stalls the graph, which the stall detector already reports loudly.
        const liveEdges: TaskGraphEdge[] = [];
        // A definitely-false edge must not merely disappear. Removing a task's only prerequisite
        // makes it eligible in the very next wave — so "this branch was not taken" would execute the
        // branch, potentially before the node that gated it. The dependent is recorded as
        // unreachable instead, and blocked before anything can claim it.
        const droppedInto = new Set<string>();
        const stillReachable = new Set<string>();

        // EXCLUSIVE edges are exempt from the generic machinery below, and that exemption is
        // load-bearing. An XOR loser is by definition condition-false, so the ordinary path would
        // record it as unreachable and Block it — and a Blocked child poisons the parent rollup, so
        // every fork would settle the graph as Blocked. Losers must become Skipped instead, which
        // only ResolveExclusiveGroups can decide.
        const exclusive = deps.filter((d) => !!d.ExclusiveGroup);
        const ordinary = deps.filter((d) => !d.ExclusiveGroup);

        // Named once and consumed twice — by the resolution below and by the `GateDecision` frame
        // emission further down. Two copies of this rule is how the console starts narrating
        // decisions the engine no longer makes.
        const decidingStatuses: ReadonlySet<TaskGraphNodeStatus> = failureSemantics === 'edges'
            ? new Set<TaskGraphNodeStatus>(['Complete', 'Failed'])
            : new Set<TaskGraphNodeStatus>(['Complete']);

        // A path reading a decision whose call FAILED is passed over when another path of its fork
        // is satisfied: that path is the author's recovery route, taken whatever its rank, exactly
        // as the in-run walker takes it. With no such path the fork still holds, so a Retry of the
        // failed Decision step can route it.
        const failedDecisions = FailedDecisionIDs(children);
        const conditionByEdge = new Map(exclusive.map((d) => [d.ID, d.Condition ?? '']));
        // Why each exclusive edge that cannot be evaluated is held, by edge — reported below, once the
        // resolution says whether its fork is actually held.
        const exclusiveHoldReasons = new Map<string, string>();
        const resolution = ResolveExclusiveGroups(
            PassOverFailedDecisionPaths(
                exclusive.map((d) => ({
                    id: d.ID,
                    taskId: d.TaskID,
                    dependsOnTaskId: d.DependsOnTaskID,
                    exclusiveGroup: d.ExclusiveGroup!,
                    originStatus: (entityById.get(d.DependsOnTaskID)?.Status ?? 'Pending') as TaskGraphNodeStatus,
                    priority: d.Priority ?? 0,
                    sequence: d.Sequence ?? 0,
                    conditionOutcome: this.evaluateExclusiveCondition(d, entityById, invocation, decisions, effectiveDebug, exclusiveHoldReasons),
                })),
                (edge) => ReadsFailedDecision(conditionByEdge.get(edge.id) ?? '', failedDecisions),
            ),
            // WHICH STATUSES MAY DECIDE — the graph's own failure dialect, not a constant.
            //
            // Under `'edges'`, a flow's failure handling IS its outgoing edges, so a Failed origin
            // decides its group and the drawn recovery path runs. Under `'block'` — the spec's
            // DEFAULT — a failure is terminal for everything downstream, and letting it decide was
            // silently catastrophic: the losers were removed and seeded, `ComputeSkipCascade`
            // confirmed them `Skipped`, `Skipped` satisfies dependents, and because the removed
            // loser edges also sever `ComputeTasksToBlock`'s forward walk, a join fed by an
            // independent healthy route EXECUTED downstream of an unhandled failure. The parent
            // still rolled up Failed, so the verdict looked right while the side effects had fired.
            //
            // The old comment claimed a loop-agent graph saw Complete-only. It did not; the same
            // hardcoded set was passed for every graph.
            decidingStatuses,
        );
        const loserEdgeIDs = new Set(resolution.loserEdgeIDs);

        // Targets of an edge whose condition could not be evaluated (P2). Neither eligible nor
        // skipped: the edge stays live so the target is not mistaken for unreachable, and the target
        // joins the hold set so nothing claims it.
        const heldByCondition = new Set<string>();

        // Decisions collected for `GateDecision` frames — announced after the state is assembled,
        // change-only, so a viewer learns WHY a branch ran (or is held) the moment it is decided.
        const gateDecisions: GateDecisionRecord[] = [];

        for (const d of ordinary) {
            const cond = d.Condition?.trim();
            if (cond && cond.toLowerCase() !== 'true' && cond !== '1 === 1' && cond !== '1 == 1') {
                const decision = this.evaluateEdgeCondition(d, entityById, failureSemantics, invocation, decisions, effectiveDebug);
                if (decision.decided) {
                    gateDecisions.push({
                        edge: d,
                        verdict: decision.outcome === 'keep' ? 'satisfied' : decision.outcome === 'drop' ? 'notTaken' : 'held',
                        reason: decision.reason,
                    });
                }
                if (decision.outcome === 'drop') { droppedInto.add(d.TaskID); continue; }
                if (decision.outcome === 'hold') heldByCondition.add(d.TaskID);
                stillReachable.add(d.TaskID);
            }
            liveEdges.push({
                taskId: d.TaskID,
                dependsOnTaskId: d.DependsOnTaskID,
                dependencyType: d.DependencyType as TaskGraphEdge['dependencyType'],
            });
        }

        for (const d of exclusive) {
            // A losing edge is removed rather than left to gate: its target is being skipped, and a
            // live edge into a skipped task would keep the graph waiting on a branch nobody took.
            if (loserEdgeIDs.has(d.ID)) continue;
            stillReachable.add(d.TaskID);
            liveEdges.push({
                taskId: d.TaskID,
                dependsOnTaskId: d.DependsOnTaskID,
                dependencyType: d.DependencyType as TaskGraphEdge['dependencyType'],
            });
        }

        // Only unreachable when EVERY route in was cut. A node still holding a live edge is simply
        // waiting on it, and a node reached by an alternate branch is genuinely reachable.
        const unreachableTaskIDs = new Set([...droppedInto].filter((id) => !stillReachable.has(id)));

        // EXCLUSIVE LOSERS GET THE SAME TEST — they did not, and that is P1.
        //
        // A loser's target was seeded and written `Skipped` unconditionally, with no "does another
        // live route reach it?" check. The shape that breaks: `A →(cond)→ Review → Publish` and
        // `A →(else)→ Publish`. With the condition true, the losing edge `A→Publish` skipped
        // **Publish** while Review was still running; Review completed, Publish was already
        // terminal, and `Skipped` satisfies dependents — so the graph settled Complete with the
        // publish step never executed. No error and no stall.
        //
        // Confirmed against `liveEdges`, which by this point has both losers and definitely-false
        // edges removed, so "a live gating edge still points here" is exactly the surviving-route
        // question. A genuine loser has none and is still skipped.
        const confirmedSkipSeeds = new Set(ConfirmSkipSeeds([...resolution.skipSeedTaskIDs], liveEdges));

        // Exclusive edges get verdicts too, once their origin can decide them: a loser is a branch
        // not taken, a member of an undecided group is held, a surviving edge is satisfied. Same
        // vocabulary as ordinary edges so a viewer never needs to know which dialect an edge was.
        //
        // GATED ON THE SAME `terminalDecides` SET THE RESOLUTION USED — not on
        // `TERMINAL_FOR_CONDITIONS`. Since R2-4 a `Failed` origin decides its group only under
        // `failureSemantics: 'edges'`; announcing from the wider set would tell a viewer the fork
        // resolved while under `'block'` the engine deliberately left it undecided and let the
        // ordinary block cascade own everything downstream. A console that narrates decisions the
        // engine did not make is worse than one that stays quiet.
        const exclusiveHolds = new Set(resolution.holdTaskIDs);
        for (const d of exclusive) {
            const originStatus = entityById.get(d.DependsOnTaskID)?.Status ?? 'Pending';
            if (!decidingStatuses.has(originStatus as TaskGraphNodeStatus) && !OverrideVerdictFor(effectiveDebug, d.ID)) continue;
            const held = !loserEdgeIDs.has(d.ID) && exclusiveHolds.has(d.TaskID);
            // The edge that holds its fork says why — below its confidence, from a failed call — and
            // is logged once, as an ordinary edge is. Its siblings hold only because it does.
            const holdReason = held ? exclusiveHoldReasons.get(d.ID) : undefined;
            if (holdReason) this.logUnevaluableConditionOnce(d, holdReason);
            gateDecisions.push({
                edge: d,
                verdict: loserEdgeIDs.has(d.ID)
                    ? 'notTaken'
                    : held ? 'held' : 'satisfied',
                reason: held
                    ? holdReason ?? 'this fork is undecided — a path in its group cannot be answered yet'
                    : undefined,
            });
        }
        this.emitGateDecisions(provider, parentTaskID, gateDecisions, entityById);

        const nodes: TaskGraphNode[] = children.map((c) => ({
            id: c.ID, status: c.Status as TaskGraphNodeStatus, joinMode: this.parseConfiguration(c)?.joinMode,
        }));
        const cleanup = new Set(children.filter(IsFinallyAction).map((t) => t.ID));
        if (cleanup.size && children.some((t) => !cleanup.has(t.ID) && !TERMINAL_TASK_STATUSES.has(t.Status))) {
            for (const id of cleanup) heldByCondition.add(id);
        }

        // THE CASCADE IS COMPUTED HERE, NOT ONLY AT SKIP TIME (R2-14).
        //
        // The claim filter covered seeds, holds and unreachable targets but not the cascade's
        // DESCENDANTS, and the skip writes are sequential per-entity saves. Between a seed's
        // `Skipped` landing and its descendants', another instance's fresh load sees
        // Skipped-satisfies-prerequisites and finds those descendants eligible — so it claims and
        // executes a branch that was never taken, irreversibly if the step has side effects.
        //
        // The set is already needed by the propagation pass, so computing it once here costs
        // nothing and closes the window by construction: nothing that is about to be skipped is
        // claimable, whichever instance is looking.
        const allSkipSeeds = [...confirmedSkipSeeds, ...unreachableTaskIDs];
        const cascadeSkipTaskIDs = new Set([
            ...allSkipSeeds,
            ...ComputeSkipCascade(nodes, liveEdges, allSkipSeeds),
        ]);

        // A DECLARED EARLY FINISH MAKES EVERY REMAINING STEP UNCLAIMABLE (R3-1).
        //
        // The declaration is durable, so this holds for every instance rather than only the one that
        // decided it — which is the whole point. Folded into the same set the claim filter already
        // consults, so nothing about to be skipped can be claimed and started in the window between
        // the decision and the skip writes.
        if (parentMeta.earlyFinishedAt) {
            for (const node of nodes) {
                if (node.status === 'Pending' && !cleanup.has(node.id)) cascadeSkipTaskIDs.add(node.id);
            }
        }

        return {
            parentTaskID,
            parent,
            parentMetadata: parentMeta,
            nodes,
            edges: liveEdges,
            entityById,
            rawDependencies: deps,
            unreachableTaskIDs,
            cascadeSkipTaskIDs,
            skipSeedTaskIDs: confirmedSkipSeeds,
            // Exclusive holds and ordinary-condition holds are the same state and share one set:
            // "we cannot tell yet, so nothing may claim this."
            holdTaskIDs: new Set([...resolution.holdTaskIDs, ...heldByCondition]),
            handledFailureIDs: this.computeHandledFailures(failureSemantics, nodes, liveEdges, entityById),
        };
    }

    /**
     * Reports an unevaluable condition ONCE per edge, not once per poll.
     *
     * Eligibility is recomputed every cycle, so an unqualified LogError here would repeat every few
     * seconds for as long as the graph is held — which buries the one line that matters under
     * thousands of copies of itself. Keyed by edge id plus the failure text, so a condition that
     * starts failing differently is reported again.
     */
    private logUnevaluableConditionOnce(dep: MJTaskDependencyEntity, errorMessage: string | undefined): void {
        const key = `${dep.ID}:${errorMessage ?? ''}`;
        if (this.reportedUnevaluableConditions.has(key)) return;
        this.reportedUnevaluableConditions.add(key);
        // A hold on a decision has a way out that a broken condition does not: ask again.
        const readsDecision = DecisionReferencesIn(dep.Condition ?? '').References.length > 0;
        LogError(
            `[TaskGraphDispatcher] Dependency ${dep.ID} has an unevaluable condition ` +
            `(${errorMessage}); condition text: ${JSON.stringify(dep.Condition)}. ` +
            `Task ${dep.TaskID} is HELD — it will not run and will not be skipped until the ` +
            `condition can be evaluated. The graph reports as stalled while this holds.` +
            (readsDecision
                ? ' Retrying the Decision step it reads asks the questions it is holding again; an edge override answers the condition by hand.'
                : ''),
        );
    }

    /**
     * Decides whether a conditional dependency edge is live.
     *
     * The condition sees the upstream task's outcome — its status and parsed output — which is the
     * only information a runtime graph has to branch on. Returns `'drop'` only on a definite false;
     * an unevaluable condition keeps the edge for the reason stated at the call site.
     */
    private evaluateEdgeCondition(
        dep: MJTaskDependencyEntity,
        entityById: Map<string, MJTaskEntity>,
        failureSemantics: TaskGraphParentMetadata['failureSemantics'],
        invocation: ConditionInvocation,
        decisions: GraphDecisions,
        debug?: TaskGraphDebugState,
    ): { outcome: 'keep' | 'drop' | 'hold'; reason?: string; decided: boolean } {
        // An operator's override answers the edge BEFORE the condition is consulted — an override
        // exists precisely because the condition cannot be answered (or answered wrongly), so
        // evaluating first would re-produce the hold the override exists to end.
        const override = OverrideVerdictFor(debug ?? {}, dep.ID);
        if (override) {
            return {
                outcome: override === 'true' ? 'keep' : 'drop',
                reason: `answered '${override}' by an operator override`,
                decided: true,
            };
        }

        const upstream = entityById.get(dep.DependsOnTaskID);
        if (!upstream) return { outcome: 'keep', decided: false };

        // The DECISION lives in `condition-gate`; what stays here is the loading and the logging.
        //
        // `DecideGate` takes the evaluation as a thunk rather than a value, and that is the fix, not
        // a style: the terminality guard has to stop the evaluation happening at all. Evaluating
        // `succeeded` against a still-Pending origin does not fail — it returns a confident, wrong
        // `false`, the edge is dropped, and the target is Blocked at wave one before the origin ever
        // ran. That killed every conditioned linear chain, with no error anywhere.
        let unevaluableError: string | undefined;
        let evaluated = false;
        const outcome = DecideGate(upstream.Status, failureSemantics, () => {
            evaluated = true;
            // A condition reading an unsettled decision is held here, before evaluation could read
            // its absence as a confident false.
            const result = EvaluateCondition(
                dep.Condition!,
                BuildConditionContext(upstream, ParseConditionOutput(upstream.OutputPayload), invocation, decisions.Answers),
                decisions,
                (condition, context) => this.conditionEvaluator.Evaluate(condition, context),
            );
            if (!result.Success) unevaluableError = result.ErrorMessage;
            return result;
        });
        // Reported here rather than inside the decision, so the pure part stays pure and a held edge
        // is still loud once — see logUnevaluableConditionOnce.
        if (outcome === 'hold') this.logUnevaluableConditionOnce(dep, unevaluableError);
        return {
            outcome,
            reason: outcome === 'hold'
                ? (unevaluableError ?? 'the condition cannot be answered yet')
                : undefined,
            // A verdict was rendered only when the gate was genuinely ASKED. Terminality alone is
            // not enough since R3-2: a Failed origin under 'block' (and a Cancelled origin under
            // either dialect) returns 'keep' WITHOUT evaluating, so the block cascade owns the
            // target — announcing that as "satisfied" would tell a viewer a gate opened that
            // DecideGate deliberately never asked. `evaluated` is set by the thunk itself, so this
            // cannot drift from the gate's own rules; a Skipped origin's unevaluated drop is still
            // a verdict a viewer needs (the branch was not taken).
            decided: evaluated || (upstream.Status === 'Skipped' && outcome === 'drop'),
        };
    }



    /**
     * An exclusive edge's condition as a three-way outcome.
     *
     * `ResolveExclusiveGroups` needs to tell "false" from "could not be evaluated": the first loses
     * the branch, the second holds the whole group. The generic keep/drop path cannot express that
     * difference, which is why exclusive edges take this route instead.
     */
    private evaluateExclusiveCondition(
        dep: MJTaskDependencyEntity,
        entityById: Map<string, MJTaskEntity>,
        invocation: ConditionInvocation,
        decisions: GraphDecisions,
        debug?: TaskGraphDebugState,
        holdReasons?: Map<string, string>,
    ): EdgeConditionOutcome {
        // Same override-first rule as ordinary edges — see evaluateEdgeCondition.
        const override = OverrideVerdictFor(debug ?? {}, dep.ID);
        if (override) return override === 'true' ? 'satisfied' : 'unsatisfied';

        if (!dep.Condition?.trim()) return 'satisfied';
        const upstream = entityById.get(dep.DependsOnTaskID);
        if (!upstream) return 'unevaluable';

        const result = EvaluateCondition(
            dep.Condition,
            // The invocation envelope rides the EXCLUSIVE dialect too. R3-3 threaded it into the
            // ordinary path; a flow's XOR branch reading `data.userApproval` is the same documented
            // condition on a different edge kind, and `BuildConditionContext`'s defaulted parameter
            // made omitting it here silently evaluate those roots against nothing.
            BuildConditionContext(upstream, ParseConditionOutput(upstream.OutputPayload), invocation, decisions.Answers),
            decisions,
            (condition, context) => this.conditionEvaluator.Evaluate(condition, context),
        );
        // A fork on a judgment that is not settled — below its confidence, or from a failed call —
        // holds the whole group rather than guessing a branch (plan 4.5). The reason is kept for the
        // caller to report, as an ordinary edge's is.
        const unevaluable = result.Unevaluable || (!result.Success && IsBrokenGuard(result.ErrorMessage));
        if (unevaluable && result.ErrorMessage) holdReasons?.set(dep.ID, result.ErrorMessage);
        if (unevaluable) return 'unevaluable';
        // SAME CLASSIFICATION AS THE ORDINARY DIALECT (R2-3). The null-safe envelope already makes
        // one level of absence read as false here, but a deeper absent chain still throws — and
        // calling that 'unevaluable' would hold the whole group forever on a terminal origin, while
        // `DecideGate` would have dropped the identical condition. Two dialects, one question.
        if (!result.Success) return 'unsatisfied';
        return result.Value ? 'satisfied' : 'unsatisfied';
    }

    /**
     * Announces gate verdicts that CHANGED since this instance last looked.
     *
     * Fire-and-forget by design: `loadGraphState` is synchronous graph assembly, and the owner
     * lookup the frame needs is async — so the emission floats behind rather than making state
     * loading wait on observability. Frames are commentary, never a step of the work.
     */
    private emitGateDecisions(
        provider: IMetadataProvider,
        parentTaskID: string,
        decisions: readonly GateDecisionRecord[],
        entityById: Map<string, MJTaskEntity>,
    ): void {
        if (!this.observer || decisions.length === 0) return;
        let perEdge = this.emittedGateVerdicts.get(parentTaskID);
        if (!perEdge) { perEdge = new Map<string, string>(); this.emittedGateVerdicts.set(parentTaskID, perEdge); }
        const changed = decisions.filter((d) => {
            const key = `${d.verdict}|${d.reason ?? ''}`;
            if (perEdge!.get(d.edge.ID) === key) return false;
            perEdge!.set(d.edge.ID, key);
            return true;
        });
        if (changed.length === 0) return;

        void this.resolveOwner(provider, parentTaskID).then((owner) => {
            for (const d of changed) {
                this.emit({
                    Kind: 'GateDecision',
                    ParentTaskID: parentTaskID,
                    OwnerUserID: owner,
                    TaskID: d.edge.TaskID,
                    TaskName: entityById.get(d.edge.TaskID)?.Name,
                    EdgeID: d.edge.ID,
                    DependsOnTaskID: d.edge.DependsOnTaskID,
                    Verdict: d.verdict,
                    ConditionText: d.edge.Condition ?? undefined,
                    Reason: d.reason,
                });
            }
        }).catch(() => { /* owner lookup already logged; a lost frame is acceptable */ });
    }


    /** The task rows `taskID` depends on, from the loaded graph (no query). */
    private upstreamTasksInGraph(taskID: string, graph: GraphState): MJTaskEntity[] {
        const target = graph.entityById.get(taskID);
        if (target && IsFinallyAction(target)) {
            // Cleanup sees the forward results (and their taint) even on failure. These are
            // deliberately not gating edges, which would disable cleanup on cancellation.
            return [...graph.entityById.values()].filter((row) => !IsFinallyAction(row) && !IsCompensationTask(row))
                .sort((a, b) => (this.parseConfiguration(a)?.sequence ?? 0) - (this.parseConfiguration(b)?.sequence ?? 0));
        }
        const upstream: MJTaskEntity[] = [];
        for (const dep of this.dependencyRowsOf(taskID, graph)) {
            const row = graph.entityById.get(dep.DependsOnTaskID);
            if (row) upstream.push(row);
        }
        return upstream;
    }

    /**
     * Every task's prerequisites in the loaded graph, for the taint check to follow past a
     * prerequisite that recorded no taint. A dependency whose row is not in the graph makes that
     * task's prerequisites unknown, which the check reads as tainted.
     */
    private upstreamLookupInGraph(graph: GraphState): UpstreamTaintLookup {
        return (taskID) => {
            const rows: MJTaskEntity[] = [];
            for (const dep of this.dependencyRowsOf(taskID, graph)) {
                const row = graph.entityById.get(dep.DependsOnTaskID);
                if (!row) return undefined;
                rows.push(row);
            }
            return rows;
        };
    }

    /**
     * The graph's dependency rows of `taskID`. Indexed once per graph load: callers ask for every
     * claimable task in turn, and scanning all edges per task made a pass O(tasks × edges).
     */
    private dependencyRowsOf(taskID: string, graph: GraphState): MJTaskDependencyEntity[] {
        graph.dependenciesByTask ??= GroupByUUID(graph.rawDependencies ?? [], (dep) => dep.TaskID);
        return graph.dependenciesByTask.Get(taskID) ?? [];
    }

    /**
     * The envelope a node's runners receive: its stored constraints ({@link GraphContext.Security})
     * with `IsRunTainted` set to the node's input taint (`ComputeNodeInputTaint`), or why the node
     * must not run.
     */
    private nodeEnvelope(
        task: MJTaskEntity,
        context: GraphContext,
        prehydrated?: Pick<ClaimedTaskCandidate, 'upstreamTasks' | 'upstreamOf'>,
    ): { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string } {
        if ('Refusal' in context.Security) {
            return context.Security;
        }
        const stored = context.Security.Envelope;
        const inputTainted = ComputeNodeInputTaint({
            EnvelopeTainted: stored?.IsRunTainted === true,
            IsCompensation: IsCompensationTask(task),
            Upstream: prehydrated?.upstreamTasks ?? [],
            UpstreamOf: prehydrated?.upstreamOf,
            RecordsTaint: context.RecordsTaint,
        });
        return { Envelope: WithInputTaint(stored, inputTainted) };
    }

    /** Whether a node's input is tainted; a node refused on security grounds counts as tainted. */
    private inputTaintOf(envelope: { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string }): boolean {
        return 'Refusal' in envelope || envelope.Envelope?.IsRunTainted === true;
    }

    /**
     * The failed outcome for a node refused on security grounds, or null when it may run. A node whose
     * envelope constrains anything runs only on a runner that enforces envelopes: the dispatcher
     * cannot apply a run scope, an audience or the taint gate itself, so a runner that does not
     * declare it would run the node unconstrained.
     */
    private securityRefusal(
        task: MJTaskEntity,
        envelope: { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string },
        runnerEnforces: boolean | undefined,
    ): TaskBodyOutcome | null {
        if ('Refusal' in envelope) {
            return this.refusedNode(task, envelope.Refusal);
        }
        if (EnvelopeConstrains(envelope.Envelope) && runnerEnforces !== true) {
            return this.refusedNode(
                task,
                'This host\'s runner for the step does not enforce task security envelopes, and the workflow was ' +
                'submitted by a run with an audience, a scope, a tenant, bound parameters or tainted content.',
            );
        }
        return null;
    }

    /** A node refused on security grounds: failed, never run, and its output counted as tainted. */
    private refusedNode(task: MJTaskEntity, message: string): TaskBodyOutcome {
        LogError(`[TaskGraphDispatcher] Task '${task.Name}' (${task.ID}) refused: ${message}`);
        return { Success: false, AgentRunID: null, ErrorMessage: message, IsOutputTainted: true };
    }

    /**
     * Extracts parsed `OutputPayload` values for all dependencies of `taskID` directly from the
     * already-loaded `GraphState`, avoiding any additional database round-trips when claiming and
     * executing a task.
     */
    private extractDependencyOutputsFromGraph(taskID: string, graph: GraphState): Map<string, unknown> {
        const outputs = new Map<string, unknown>();
        for (const upstream of this.upstreamTasksInGraph(taskID, graph)) {
            if (!upstream.OutputPayload) continue;
            try {
                outputs.set(upstream.ID, JSON.parse(upstream.OutputPayload));
            } catch (e) {
                LogError(`[TaskGraphDispatcher] Task ${upstream.ID} has malformed OutputPayload: ${e}`);
            }
        }
        return outputs;
    }

    /**
     * The task rows `taskID` depends on, and the parsed `OutputPayload` of each, keyed by that task's
     * ID. The path for a task claimed without a graph load; `findClaimableTasks` reads both from the
     * graph it already holds.
     */
    private async loadDependencies(
        provider: IMetadataProvider,
        taskID: string,
    ): Promise<{ Outputs: Map<string, unknown>; Upstream: MJTaskEntity[] }> {
        const outputs = new Map<string, unknown>();
        const upstreamRows: MJTaskEntity[] = [];
        const rv = RunView.FromMetadataProvider(provider);
        // BypassCache: an upstream task's OutputPayload is written on the completion path, so a
        // cached read here can hand a dependent task the previous run's output — or none at all.
        const deps = await rv.RunView<MJTaskDependencyEntity>(
            { EntityName: 'MJ: Task Dependencies', ExtraFilter: `TaskID='${taskID}'`, ResultType: 'entity_object', BypassCache: true },
            this.contextUser,
        );
        for (const dep of (deps.Success ? deps.Results : []) ?? []) {
            const upstream = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (!(await upstream.Load(dep.DependsOnTaskID))) continue;
            upstreamRows.push(upstream);
            if (!upstream.OutputPayload) continue;
            try { outputs.set(dep.DependsOnTaskID, JSON.parse(upstream.OutputPayload)); }
            catch (e) { LogError(`[TaskGraphDispatcher] Task ${dep.DependsOnTaskID} has malformed OutputPayload: ${e}`); }
        }
        return { Outputs: outputs, Upstream: upstreamRows };
    }

    /**
     * Runs one task's body, whatever kind of step it is.
     *
     * **Routing is on `StepType`, not on which key happens to be set.** A loop step carries the same
     * `ActionID` or `AgentID` as an ordinary step — that key is what the loop *repeats* — so the old
     * `task.ActionID ? action : agent` test would have run a loop exactly once and called it done.
     * `StepType` is the only field that distinguishes them.
     *
     * Every branch is normalized to one shape so the recording path above stays single: an action has
     * no agent run to point at, because its forensics live in `ActionExecutionLog` instead.
     *
     * **Every kind records its output taint here, as its input taint OR its own** (a Decision, a loop,
     * a failure and a refusal included). A kind that returned none — a Decision did, before — let its
     * output read as clean, so Fetch → Decision → Send Email ran the egress action ungated.
     */
    private async runTaskBody(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        inputPayload: unknown,
        dependencyOutputs: Map<string, unknown>,
        onProgress?: TaskRunProgressCallback,
        prehydrated?: Pick<ClaimedTaskCandidate, 'parentTask' | 'parentMetadata' | 'upstreamTasks' | 'upstreamOf'>,
    ): Promise<TaskBodyOutcome> {
        // A node's input is a name → value object (`TaskGraphSpecNode.inputPayload: Record<string, unknown>`).
        // `mergedPayload` below only merges objects, so anything else would be dropped without a word
        // and the step would run with none of its inputs — how durable entity actions ran before MJ#4794
        // (their redacted params were stored as an array). Rows written that way may still be queued, so
        // refuse them loudly rather than run them empty. This is also the only place that narrows
        // `inputPayload`'s type: everything downstream (`mergedPayload` included) receives the narrowed
        // `Record<string, unknown> | null`, so the array/scalar case cannot recur as a second, divergent
        // check further down the call chain.
        if (!isNameValuePayload(inputPayload)) {
            const found = Array.isArray(inputPayload) ? 'an array' : `a ${typeof inputPayload}`;
            const message =
                `Task ${task.ID} has an InputPayload that is ${found}; expected a name → value object. ` +
                `Its inputs cannot be mapped to parameters, so it was not run.`;
            LogError(`[TaskGraphDispatcher] ${message}`);
            return { Success: false, ErrorMessage: message };
        }

        const policy = this.parseConfiguration(task)?.policy;
        const byStep = policy?.namespaceInputs
            ? new Map(prehydrated?.upstreamTasks?.map((row) => [row.ID, this.parseConfiguration(row)?.stepId ?? row.ID]))
            : undefined;
        const rawPayload = MergedPayload(inputPayload, dependencyOutputs, byStep);
        // `data.*` / `context.*` resolve against the invocation that submitted the graph, exactly as
        // the in-run walker resolves them and as branch conditions already see them (R3-3). Without
        // it a mapping like `RecordID: data.ID` reached the action as the literal "data.ID".
        const context = await this.graphContext(provider, task, prehydrated);
        // Finalizers have a separate step cap. Exhausting the forward budget must not strand
        // a leased resource. Authentication, taint, consent and action authorization still apply.
        const preDispatchBudget = this.governance && !IsFinallyAction(task)
            ? await this.governance.CheckWorkflowBudgetBeforeDispatch({
                Provider: provider,
                ContextUser: context.ExecutionUser,
                GraphID: task.ParentID ?? task.ID,
                Parent: prehydrated?.parentTask ?? null,
                Task: task,
            })
            : { Exceeded: false as const };
        if (preDispatchBudget.Exceeded && preDispatchBudget.Diagnostic) {
            return {
                Success: false,
                ResultCode: preDispatchBudget.Diagnostic.Code,
                ErrorMessage: preDispatchBudget.Diagnostic.Reason,
                PayloadAtStart: rawPayload,
                LimitExceeded: preDispatchBudget.Diagnostic,
            };
        }
        const nodeEnvelope = this.nodeEnvelope(task, context, prehydrated);
        const isolationRunner = this.config?.IsolationRunners?.[context.Isolation];
        const outcome = isolationRunner
            ? await this.runWithIsolationRunner(isolationRunner, context.Isolation, task, provider, rawPayload, dependencyOutputs, context, nodeEnvelope, onProgress, prehydrated?.parentTask ?? null)
            : await this.runTaskBodyOfKind(
                task,
                provider,
                rawPayload,
                dependencyOutputs,
                context,
                nodeEnvelope,
                onProgress,
                prehydrated?.parentTask ?? null,
            );
        return { ...outcome, IsOutputTainted: this.inputTaintOf(nodeEnvelope) || outcome.IsOutputTainted === true };
    }

    /** Executes one task body through the configured isolation runner for its resolved isolation level. */
    private async runWithIsolationRunner(
        runner: NonNullable<NonNullable<TaskGraphDispatcherConfig['IsolationRunners']>[TaskGraphIsolationLevel]>,
        level: TaskGraphIsolationLevel,
        task: MJTaskEntity,
        provider: IMetadataProvider,
        rawPayload: Record<string, unknown>,
        dependencyOutputs: Map<string, unknown>,
        context: GraphContext,
        nodeEnvelope: { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string },
        onProgress?: TaskRunProgressCallback,
        parentTask?: MJTaskEntity | null,
    ): Promise<TaskBodyOutcome> {
        const isoConfig = LimitsConfigResolver.Resolve({
            AgentOrWorkflowMetadata: context.LimitsOverride,
        }).Limits.Isolation;
        const policyTimeoutSec = task.ConfigurationObject?.policy?.timeoutSeconds;
        // Convert step policy seconds to milliseconds (1s = 1000ms) when positively configured.
        const timeoutMs =
            typeof policyTimeoutSec === 'number' && Number.isFinite(policyTimeoutSec) && policyTimeoutSec > 0
                ? Math.trunc(policyTimeoutSec * 1000)
                : undefined;
        const stepResult = await runner.Execute<TaskBodyOutcome>({
            Level: level,
            TaskID: task.ID,
            TaskName: task.Name,
            GraphID: task.ParentID ?? task.ID,
            Workload: { Kind: 'InProcessCallback' },
            Limits: isoConfig,
            ...(timeoutMs !== undefined ? { TimeoutMs: timeoutMs } : {}),
            ExecuteInProcess: () =>
                this.runTaskBodyOfKind(
                    task,
                    provider,
                    rawPayload,
                    dependencyOutputs,
                    context,
                    nodeEnvelope,
                    onProgress,
                    parentTask,
                ),
        });
        if (stepResult.BodyOutcome) {
            return stepResult.BodyOutcome;
        }
        return {
            Success: stepResult.Success,
            AgentRunID: null,
            Output: stepResult.Output,
            PayloadAtStart: rawPayload,
            ErrorMessage: stepResult.ErrorMessage,
            ResultCode: stepResult.ErrorCode,
        };
    }

    /** {@link runTaskBody} for one step kind, with the node's context and envelope already resolved. */
    private async runTaskBodyOfKind(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        rawPayload: Record<string, unknown>,
        dependencyOutputs: Map<string, unknown>,
        context: GraphContext,
        nodeEnvelope: { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string },
        onProgress?: TaskRunProgressCallback,
        parentTask?: MJTaskEntity | null,
    ): Promise<TaskBodyOutcome> {
        const config = task.ConfigurationObject as TaskStepConfiguration | null;

        // A loop's own step type decides how many times its body runs; the body itself is dispatched
        // through the very same runners as a one-shot step.
        if (task.StepType === 'ForEach' || task.StepType === 'While') {
            return {
                ...await this.runLoopTask(task, provider, rawPayload, dependencyOutputs, context, nodeEnvelope, parentTask),
                PayloadAtStart: rawPayload,
            };
        }

        // Routed on StepType before the mappings below: a Decision reads its state from the merged
        // payload by path and writes its answers back under `decisions`, so it has no mapping of its
        // own. And it carries a PromptID, so the Prompt branch would otherwise take it.
        if (task.StepType === 'Decision') {
            return { ...await this.runDecisionNode(task, provider, rawPayload, context, onProgress), PayloadAtStart: rawPayload };
        }

        if ('Refusal' in nodeEnvelope) {
            return { ...this.refusedNode(task, nodeEnvelope.Refusal), PayloadAtStart: rawPayload };
        }
        const effectiveEnvelope = nodeEnvelope.Envelope;
        const inputTainted = effectiveEnvelope?.IsRunTainted === true;

        const payload = rawPayload;
        const invocation = config?.inputMapping ? context.Invocation : {};
        const { params, errors } = BuildMappedInput(config?.inputMapping, { payload, ...invocation });
        for (const e of errors) LogError(`[TaskGraphDispatcher] Task ${task.ID}: ${e}`);
        // `payload`, NOT `inputPayload` — the MERGED value computed above, which includes what every
        // dependency produced.
        //
        // A step with an input mapping got exactly the parameters it declared; a step WITHOUT one
        // fell back to the raw input and therefore saw nothing any earlier step had produced. For a
        // Prompt step — which declares no mapping by design, because it reads the whole payload
        // through `{{ _CURRENT_PAYLOAD }}` — that meant the placeholder rendered `{}` and the model
        // was asked to write from an empty brief.
        //
        // It answered anyway. The Content Pipeline's draft step said "the research data was empty",
        // which was TRUE of what it had been handed while twenty research results sat in the
        // dependency outputs beside it, and the reviewer then rejected the draft for saying so.
        // Every layer looked like it was working.
        const rawEffectiveInput = Object.keys(params).length > 0 ? params : payload;
        const inputEnforcement = task.ActionID
            ? ApplyTaskSecurityEnvelopeToParams(rawEffectiveInput, effectiveEnvelope, task.ActionID)
            : { Params: rawEffectiveInput, OverriddenKeys: [] as string[] };
        const effectiveInput = inputEnforcement.Params;
        if (inputEnforcement.OverriddenKeys.length > 0) {
            const overridden = [...new Set(inputEnforcement.OverriddenKeys)];
            LogStatus(
                `[TaskGraphDispatcher] Task '${task.Name}' (${task.ID}): restored ${overridden.length} bound parameter(s) ` +
                `(${overridden.join(', ')}) from TaskSecurityEnvelope.`,
            );
        }

        if (task.StepType === 'Agent' && config?.agent?.subGraph) {
            const child = await AdvanceChildFlow({
                Step: task, Reference: config.agent.subGraph, Iteration: 0, Input: effectiveInput,
                Provider: provider, User: context.ExecutionUser, RuntimeUser: this.contextUser, Envelope: effectiveEnvelope,
                Budget: this.governance.GetWorkflowBudgetContext(task.ParentID ?? task.ID, parentTask ?? null),
            });
            return {
                ...child, Paused: child.WaitingForChild, PayloadAtStart: payload,
                ChildGraphRootTaskIDs: child.ChildGraphRootTaskID ? { 0: child.ChildGraphRootTaskID } : undefined,
            };
        }
        if (task.StepType === 'Prompt') {
            if (!this.promptRunner) {
                // Not a failure: "nobody here can run this" is not "this ran and did not work".
                return { Success: false, AgentRunID: null, ErrorMessage: 'No prompt runner is loaded on this host.' };
            }
            const promptResult = await this.promptRunner.RunPromptForTask({
                TaskID: task.ID,
                PromptID: task.PromptID!,
                InputPayload: effectiveInput,
                DependencyOutputs: dependencyOutputs,
                TemplateParameters: { ...runDataVariables(context.Invocation), ...config?.prompt?.templateParameters },
                Provider: provider,
                ContextUser: context.ExecutionUser,
                OnProgress: onProgress,
                ...(effectiveEnvelope ? { SecurityEnvelope: effectiveEnvelope } : {}),
            });

            // A prompt's response is DEEP-MERGED into the payload rather than replacing it. A prompt
            // answers one question; replacing the payload with its answer would discard everything
            // the steps before it established, which is how a late step loses the data it depends on.
            const merged = promptResult.Success && promptResult.Output && typeof promptResult.Output === 'object'
                ? DeepMergePayload(payload, promptResult.Output as Record<string, unknown>)
                : payload;

            return {
                Success: promptResult.Success,
                AgentRunID: null,
                ErrorMessage: promptResult.ErrorMessage,
                Output: ApplyStepOutputMapping(task, merged, merged, config?.outputMapping),
                PayloadAtStart: payload,
                ChatMessage: promptResult.ChatMessage,
                // Returned even when the prompt FAILED. A failed prompt still cost tokens, and a
                // cost rollup that silently omits failures under-reports exactly the runs someone
                // is most likely to be investigating.
                PromptRunID: promptResult.PromptRunID,
                // Monotonic: a prompt fed tainted input writes tainted output.
                IsOutputTainted: inputTainted || promptResult.IsOutputTainted === true,
                CostUsd: promptResult.CostUsd,
                TokensUsed: promptResult.TokensUsed,
            };
        }

        const refusal = this.securityRefusal(
            task,
            nodeEnvelope,
            task.ActionID ? this.actionRunner?.EnforcesSecurityEnvelope : this.agentRunner.EnforcesSecurityEnvelope,
        );
        if (refusal) {
            return { ...refusal, PayloadAtStart: payload };
        }

        const raw = task.ActionID
            ? {
                ...await this.invokeAction(
                    task,
                    provider,
                    effectiveInput,
                    dependencyOutputs,
                    context,
                    onProgress,
                    effectiveEnvelope,
                ),
                AgentRunID: null,
            }
            : await this.runAgentNode(task, provider, effectiveInput, dependencyOutputs, onProgress, context, effectiveEnvelope);

        return {
            ...raw,
            Output: ApplyStepOutputMapping(task, payload, raw.Output, config?.outputMapping),
            PayloadAtStart: payload,
            ...(task.ActionID ? { ActionInput: effectiveInput } : {}),
            // Monotonic: tainted input taints the output, and so does an action or agent that read
            // untrusted content (the runner reports that from the action's trust level or the run's
            // tainted sources).
            IsOutputTainted: inputTainted || raw.IsOutputTainted === true,
        };
    }

    /**
     * Runs an action task once.
     *
     * Retrying is not done here any more: sleeping inside the claim lost the retry to any restart.
     * A retryable failure is scheduled durably on the row instead (see {@link scheduleRetryIfAllowed}).
     */
    private async invokeAction(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        effectiveInput: Record<string, unknown>,
        dependencyOutputs: Map<string, unknown>,
        context: Pick<GraphContext, 'ExecutionUser' | 'ActionAuthorizer'>,
        onProgress?: TaskRunProgressCallback,
        effectiveEnvelope?: TaskSecurityEnvelope,
    ): Promise<TaskActionRunResult> {
        return this.runAuthorizedAction({
            TaskID: task.ID,
            ActionID: task.ActionID!,
            InputPayload: effectiveInput,
            DependencyOutputs: dependencyOutputs,
            Provider: provider,
            ContextUser: context.ExecutionUser,
            OnProgress: onProgress,
            ...(effectiveEnvelope ? { SecurityEnvelope: effectiveEnvelope } : {}),
        }, context.ActionAuthorizer);
    }

    /**
     * Runs one action through the action runner when `authorizer` allows it; otherwise returns a
     * failed result and runs nothing. Every action step, loop body and loop step runs through here.
     */
    private async runAuthorizedAction(params: TaskActionRunParams, authorizer: ActionRunAuthorizer): Promise<TaskActionRunResult> {
        const refusal = await this.checkAuthorizedAction(authorizer, params.ActionID);
        if (refusal) {
            const message = `Action ${refusal.ActionID} was not run: ${refusal.Reason}`;
            LogError(`[TaskGraphDispatcher] Task ${params.TaskID}: ${message}`);
            return { Success: false, ErrorMessage: message };
        }
        return RunAuthorizedTaskAction(params, () => this.actionRunner!.RunActionForTask(params));
    }

    /** Resolves and memoizes the authorization refusal for `actionID` within a single `authorizer` instance. */
    private checkAuthorizedAction(
        authorizer: ActionRunAuthorizer,
        actionID: string,
    ): Promise<Awaited<ReturnType<ActionRunAuthorizer['Refusal']>>> {
        let byAction = actionRefusalsByAuthorizer.get(authorizer);
        if (!byAction) {
            byAction = new Map();
            actionRefusalsByAuthorizer.set(authorizer, byAction);
        }
        const key = IsValidUUID(actionID) ? NormalizeUUID(actionID) : actionID;
        let pending = byAction.get(key);
        if (!pending) {
            pending = authorizer.Refusal([actionID]).catch((err: unknown) => {
                byAction.delete(key);
                throw err;
            });
            byAction.set(key, pending);
        }
        return pending;
    }

    /**
     * Resolves this attempt's billable usage and merges it idempotently with any prior attempts on the
     * task row so retryable failures, pauses, and final settlements preserve cumulative billing and
     * all `PromptRunID` / `AgentRunID` references without double-counting.
     */
    private async buildAttemptAccounting(
        provider: IMetadataProvider,
        graphID: string,
        parentTask: MJTaskEntity | null,
        task: MJTaskEntity,
        result: TaskBodyOutcome,
    ): Promise<{
        Attempt: TaskRuntimeAttemptBilling;
        UpdatedAttempts: TaskRuntimeAttemptBilling[];
        CumulativeCostUsd: number;
        CumulativeTokensUsed: number;
        CumulativeCostEvents: BudgetCostEvent[];
        PriorPromptRunIDs: string[];
        PriorAgentRunIDs: string[];
        ShouldPersistAttempts: boolean;
        ShouldPersistGovernanceMetrics: boolean;
    }> {
        const existingConfig = this.parseConfiguration(task) as TaskStepConfiguration | undefined;
        const existingAttempts: TaskRuntimeAttemptBilling[] = Array.isArray(existingConfig?.runtime?.attempts)
            ? existingConfig.runtime.attempts.map((a) => ({ ...a }))
            : [];
        const attemptIndex = task.AttemptCount ?? 0;

        const attemptMetrics = await this.governance.ResolveOrRecoverNodeSettlementMetrics(
            provider,
            graphID,
            parentTask,
            this.contextUser,
            {
                CostUsd: result.CostUsd,
                TokensUsed: result.TokensUsed,
                AgentRunID: result.AgentRunID ?? (existingAttempts.length === 0 ? task.AgentRunID : null) ?? null,
                PromptRunID: result.PromptRunID ?? null,
                Iterations: result.Iterations,
                Configuration: undefined,
            },
        );
        const attemptCostUsd = result.CostUsd ?? attemptMetrics?.CostUsd ?? 0;
        const attemptTokensUsed = result.TokensUsed ?? attemptMetrics?.TokensUsed ?? 0;
        const recordedAtMs = Date.now();

        const loopPromptRunIDs = (result.Iterations ?? [])
            .map((it) => it.promptRunID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        const loopAgentRunIDs = (result.Iterations ?? [])
            .map((it) => it.agentRunID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        const attemptCostEvents: BudgetCostEvent[] | undefined =
            result.CostEvents && result.CostEvents.length > 0
                ? result.CostEvents.map((e) => ({ TimestampMs: e.TimestampMs, CostUsd: Math.max(0, e.CostUsd) }))
                : attemptCostUsd > 0
                    ? [{ TimestampMs: recordedAtMs, CostUsd: attemptCostUsd }]
                    : undefined;

        const attemptId = this.resolveIdempotentAttemptId(
            task.ID,
            attemptIndex,
            result.PromptRunID,
            result.AgentRunID,
            loopPromptRunIDs,
            loopAgentRunIDs,
            existingAttempts,
        );
        const attempt: TaskRuntimeAttemptBilling = {
            attemptId,
            attemptIndex,
            ...(result.PromptRunID ? { promptRunID: result.PromptRunID } : {}),
            ...(result.AgentRunID ? { agentRunID: result.AgentRunID } : {}),
            ...(result.ActionLogID ? { actionLogID: result.ActionLogID } : {}),
            ...(loopPromptRunIDs.length > 0 ? { loopPromptRunIDs } : {}),
            ...(loopAgentRunIDs.length > 0 ? { loopAgentRunIDs } : {}),
            success: result.Success,
            costUsd: attemptCostUsd,
            tokensUsed: attemptTokensUsed,
            recordedAtMs,
            ...(attemptCostEvents ? { costEvents: attemptCostEvents } : {}),
        };

        const existingPos = existingAttempts.findIndex((a) => a.attemptId === attemptId);
        const updatedAttempts = [...existingAttempts];
        if (existingPos >= 0) {
            updatedAttempts[existingPos] = attempt;
        } else {
            updatedAttempts.push(attempt);
        }

        const cumulativeCostUsd = updatedAttempts.reduce((sum, a) => sum + Math.max(0, a.costUsd), 0);
        const cumulativeTokensUsed = updatedAttempts.reduce((sum, a) => sum + Math.max(0, a.tokensUsed), 0);
        const cumulativeCostEvents: BudgetCostEvent[] = [];
        for (const entry of updatedAttempts) {
            if (entry.costEvents && entry.costEvents.length > 0) {
                for (const ev of entry.costEvents) {
                    if (ev.CostUsd > 0 && Number.isFinite(ev.TimestampMs)) {
                        cumulativeCostEvents.push({ TimestampMs: ev.TimestampMs, CostUsd: ev.CostUsd });
                    }
                }
            } else if (entry.costUsd > 0 && Number.isFinite(entry.recordedAtMs)) {
                cumulativeCostEvents.push({ TimestampMs: entry.recordedAtMs, CostUsd: entry.costUsd });
            }
        }

        const priorPromptRunIDs = this.collectUniqueRunIDs([
            ...(existingConfig?.runtime?.priorPromptRunIDs ?? []),
            ...updatedAttempts.flatMap((a) => [a.promptRunID, ...(a.loopPromptRunIDs ?? [])]),
        ]);
        const priorAgentRunIDs = this.collectUniqueRunIDs([
            ...(existingConfig?.runtime?.priorAgentRunIDs ?? []),
            ...updatedAttempts.flatMap((a) => [a.agentRunID, ...(a.loopAgentRunIDs ?? [])]),
        ]);

        const hasPriorOrCurrentRunRefs =
            existingAttempts.length > 0 ||
            Boolean(result.PromptRunID) ||
            Boolean(result.AgentRunID) ||
            loopPromptRunIDs.length > 0 ||
            loopAgentRunIDs.length > 0 ||
            attemptCostUsd > 0 ||
            attemptTokensUsed > 0;
        const shouldPersistGovernanceMetrics =
            attemptMetrics !== undefined ||
            result.CostUsd !== undefined ||
            result.TokensUsed !== undefined ||
            existingAttempts.length > 0;

        return {
            Attempt: attempt,
            UpdatedAttempts: updatedAttempts,
            CumulativeCostUsd: cumulativeCostUsd,
            CumulativeTokensUsed: cumulativeTokensUsed,
            CumulativeCostEvents: cumulativeCostEvents,
            PriorPromptRunIDs: priorPromptRunIDs,
            PriorAgentRunIDs: priorAgentRunIDs,
            ShouldPersistAttempts: hasPriorOrCurrentRunRefs || !result.Success,
            ShouldPersistGovernanceMetrics: shouldPersistGovernanceMetrics,
        };
    }

    private resolveIdempotentAttemptId(
        taskID: string,
        attemptIndex: number,
        promptRunID: string | undefined,
        agentRunID: string | undefined,
        loopPromptRunIDs: readonly string[],
        loopAgentRunIDs: readonly string[],
        existingAttempts: readonly TaskRuntimeAttemptBilling[],
    ): string {
        if (promptRunID) {
            const byPrompt = existingAttempts.find((a) => a.promptRunID === promptRunID);
            if (byPrompt) return byPrompt.attemptId;
        }
        if (agentRunID) {
            const byAgent = existingAttempts.find((a) => a.agentRunID === agentRunID);
            if (byAgent) return byAgent.attemptId;
        }
        const baseId = `${taskID}:${attemptIndex}`;
        const existingAtBase = existingAttempts.find((a) => a.attemptId === baseId);
        if (!existingAtBase) {
            return baseId;
        }
        const samePrompt = !promptRunID || !existingAtBase.promptRunID || existingAtBase.promptRunID === promptRunID;
        const sameAgent = !agentRunID || !existingAtBase.agentRunID || existingAtBase.agentRunID === agentRunID;
        const sameLoopPrompts =
            loopPromptRunIDs.length === 0 ||
            !existingAtBase.loopPromptRunIDs?.length ||
            existingAtBase.loopPromptRunIDs.join(',') === loopPromptRunIDs.join(',');
        const sameLoopAgents =
            loopAgentRunIDs.length === 0 ||
            !existingAtBase.loopAgentRunIDs?.length ||
            existingAtBase.loopAgentRunIDs.join(',') === loopAgentRunIDs.join(',');
        if (samePrompt && sameAgent && sameLoopPrompts && sameLoopAgents) {
            return baseId;
        }
        const disambiguator = promptRunID ?? agentRunID ?? loopPromptRunIDs[0] ?? loopAgentRunIDs[0] ?? String(existingAttempts.length);
        return `${baseId}:${disambiguator}`;
    }

    private collectUniqueRunIDs(rawIds: ReadonlyArray<string | undefined>): string[] {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const raw of rawIds) {
            const trimmed = typeof raw === 'string' ? raw.trim() : '';
            const norm = trimmed.toLowerCase();
            if (norm && !seen.has(norm)) {
                seen.add(norm);
                out.push(trimmed);
            }
        }
        return out;
    }

    /**
     * Atomically verifies and row-locks claim ownership inside a SQL-capable transition via
     * `spTaskGraphHeartbeat`.
     *
     * Distinguishes a genuine loss of ownership (`false`, 0 rows affected) from a transient
     * SQL/connection error (throws {@link TransientClaimVerificationError} so any enclosing
     * transaction rolls back cleanly, retries briefly, and if still failing lets the lease expire
     * without marking the task `Failed`).
     */
    private async verifyClaimOwnershipInTx(
        provider: IMetadataProvider,
        taskID: string,
        transitionLabel: string,
    ): Promise<boolean> {
        if (!isSqlExecutableProvider(provider)) {
            return true;
        }
        const outcome = await this.claims.HeartbeatWithOutcome(provider, taskID, this.contextUser);
        if (outcome === 'extended') {
            return true;
        }
        if (outcome === 'lost') {
            return false;
        }
        const detail = this.claims.LastWriteError ?? 'spTaskGraphHeartbeat failed';
        throw new TransientClaimVerificationError(
            `[TaskGraphDispatcher] Transient SQL error verifying claim ownership during ${transitionLabel} for task ${taskID}: ${detail}`,
        );
    }

    /**
     * Retries a guarded transition transaction briefly when `verifyClaimOwnershipInTx` hits a
     * transient SQL error (each failed attempt rolls back its own transaction before retrying).
     */
    private async runWithTransientClaimVerificationRetry<T>(
        attemptFn: () => Promise<T>,
    ): Promise<T> {
        let lastError: TransientClaimVerificationError | null = null;
        for (let attempt = 1; attempt <= MAX_CLAIM_VERIFICATION_TX_ATTEMPTS; attempt++) {
            try {
                return await attemptFn();
            } catch (e) {
                if (!(e instanceof TransientClaimVerificationError)) {
                    throw e;
                }
                lastError = e;
                if (attempt < MAX_CLAIM_VERIFICATION_TX_ATTEMPTS) {
                    await new Promise<void>((resolve) =>
                        setTimeout(resolve, CLAIM_VERIFICATION_RETRY_BASE_DELAY_MS * attempt),
                    );
                }
            }
        }
        throw lastError!;
    }

    /**
     * Persists updated `Configuration.runtime` onto the claimed task while this instance still holds
     * `Status = 'In Progress'` and `ClaimedBy = InstanceID`. Returns `false` only if ownership was lost
     * or saving the claimed row failed.
     */
    private async persistAttemptRuntimeWhileClaimed(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        updatedConfig: string | undefined,
        claimGuard?: ClaimTransitionGuard,
    ): Promise<boolean> {
        if (claimGuard && !claimGuard.IsStillAuthorized()) {
            return false;
        }
        if (updatedConfig === undefined) {
            return true;
        }
        if (typeof provider.GetEntityObject !== 'function') {
            task.Configuration = updatedConfig;
            return true;
        }
        const persistLocked = async (): Promise<boolean> => {
            if (claimGuard && !claimGuard.IsStillAuthorized()) {
                return false;
            }
            if (!(await this.verifyClaimOwnershipInTx(provider, task.ID, 'attempt runtime persistence'))) {
                return false;
            }
            const freshTask = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            const loaded = await freshTask.Load(task.ID);
            if (!loaded) {
                task.Configuration = updatedConfig;
                return true;
            }
            if ((claimGuard && !claimGuard.IsStillAuthorized()) || freshTask.Status !== 'In Progress' || freshTask.ClaimedBy !== this.config.InstanceID) {
                return false;
            }
            freshTask.Configuration = updatedConfig;
            const saved = await this.saveWithRuntimeAuthority(freshTask);
            if (!saved) {
                return false;
            }
            task.Configuration = updatedConfig;
            return true;
        };

        const txProvider = asTransactionCapableProvider(provider);
        return this.runWithTransientClaimVerificationRetry(() =>
            txProvider ? RunInEntityTransaction(txProvider, persistLocked) : persistLocked(),
        );
    }

    /**
     * Accounts for a failed retryable attempt's billing references and usage, evaluates governance
     * budgets (pausing non-destructively at a resumable checkpoint if exhausted), and then schedules
     * the task back to `Pending` with incremented `AttemptCount` so the node stays retryable upon approval.
     */
    private async scheduleRetryWithBillingAndGovernance(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        parentTask: MJTaskEntity | null,
        result: TaskBodyOutcome,
        ownerUserID: string | null | undefined,
        attemptAccounting: Awaited<ReturnType<TaskGraphDispatcher['buildAttemptAccounting']>>,
        claimGuard?: ClaimTransitionGuard,
    ): Promise<'scheduled' | 'not-retryable' | 'lost-ownership'> {
        if (result.LimitExceeded || result.ResultCode === TAINTED_EGRESS_BLOCKED ||
            result.ResultCode === 'TASK_COST_EXCEEDED' || result.ResultCode === 'TASK_PAYLOAD_TOO_LARGE') return 'not-retryable';
        const policy = this.parseConfiguration(task)?.policy;
        if (policy?.retryTransientOnly && !IsTransientTaskFailure(result)) return 'not-retryable';
        if (policy?.maxCostUsd !== undefined && attemptAccounting.CumulativeCostUsd >= policy.maxCostUsd) return 'not-retryable';
        const maxAttempts = await this.allowedRetries(provider, task);
        const attemptsSoFar = task.AttemptCount ?? 0;
        if (attemptsSoFar >= maxAttempts) return 'not-retryable';

        const retryConfig = this.configurationWithRuntime(
            task,
            result.PromptRunID,
            result.ActionLogID,
            result.Iterations,
            result.PayloadAtStart,
            result.IsOutputTainted,
            result.ActionInput,
            attemptAccounting.ShouldPersistGovernanceMetrics ? attemptAccounting.CumulativeCostUsd : undefined,
            attemptAccounting.ShouldPersistGovernanceMetrics ? attemptAccounting.CumulativeTokensUsed : undefined,
            null,
            attemptAccounting.CumulativeCostEvents.length > 0 ? attemptAccounting.CumulativeCostEvents : result.CostEvents,
            attemptAccounting.ShouldPersistAttempts ? attemptAccounting.UpdatedAttempts : undefined,
            attemptAccounting.PriorPromptRunIDs,
            attemptAccounting.PriorAgentRunIDs,
        );
        const persisted = await this.persistAttemptRuntimeWhileClaimed(provider, task, retryConfig, claimGuard);
        if (!persisted) {
            LogError(`[TaskGraphDispatcher] Lost ownership on task ${task.ID} before recording failed attempt billing.`);
            return 'lost-ownership';
        }

        await this.governance.RecordAttemptAndEvaluate({
            Provider: provider,
            ContextUser: this.contextUser,
            Parent: parentTask,
            Task: task,
            Attempt: attemptAccounting.Attempt,
            CumulativeCostUsd: attemptAccounting.CumulativeCostUsd,
            CumulativeTokensUsed: attemptAccounting.CumulativeTokensUsed,
            CumulativeCostEvents: attemptAccounting.CumulativeCostEvents,
            Observer: this.observer,
            DebugStateCache: this.debugStateByGraph,
        });

        // Drain the heartbeat ONLY immediately before the atomic TryScheduleRetry transition (H4).
        if (claimGuard) {
            if (!claimGuard.IsStillAuthorized()) {
                LogError(`[TaskGraphDispatcher] Lost ownership or generation retired before scheduling retry for task ${task.ID}.`);
                return 'lost-ownership';
            }
            await claimGuard.StopAndDrainHeartbeat();
            if (!claimGuard.IsStillAuthorized()) {
                LogError(`[TaskGraphDispatcher] Lost ownership or generation retired while draining heartbeat before retry for task ${task.ID}.`);
                return 'lost-ownership';
            }
        }

        const nextAttempt = attemptsSoFar + 1;
        const backoff = RetryBackoffMs(nextAttempt, this.config.RetryBackoffBaseMs);
        const delay = policy?.retryTransientOnly || result.RetryAfterMs !== undefined
            ? Math.max(Math.ceil(backoff * (0.5 + Math.random())), result.RetryAfterMs ?? 0)
            : backoff;
        const scheduled = await this.claims.TryScheduleRetry(
            provider, task.ID, maxAttempts, delay, result.ErrorMessage ?? null, this.contextUser,
        );
        if (!scheduled) {
            // Refused: the step moved under us, or the count on the row is already at the cap. Either
            // way the caller records the outcome as it would have without a retry policy.
            return 'not-retryable';
        }
        LogStatus(
            `[TaskGraphDispatcher] '${task.Name}' (${task.ID}) failed; retry ${nextAttempt}/${maxAttempts} ` +
            `scheduled in ${delay}ms: ${result.ErrorMessage ?? 'no message'}`,
        );
        this.emit({
            Kind: 'ClaimChanged', ParentTaskID: task.ParentID ?? '', OwnerUserID: ownerUserID,
            TaskID: task.ID, TaskName: task.Name, Status: 'Pending',
            ClaimEvent: 'retry-scheduled', Attempt: nextAttempt,
            NextAttemptAt: new Date(Date.now() + delay).toISOString(),
            ErrorMessage: result.ErrorMessage,
        });
        return 'scheduled';
    }

    /**
     * How many times a failed action step may be retried: its `retryCount`, or 0 when the action is not
     * idempotent. Effective idempotency is `Action.IsIdempotent && node !== false`.
     */
    private async allowedRetries(provider: IMetadataProvider, task: MJTaskEntity): Promise<number> {
        const config = this.parseConfiguration(task) as TaskStepConfiguration | undefined;
        const compensation = ReadTaskCompensationMetadata(task.Configuration);
        const requested = Math.max(0, Math.floor(config?.policy?.retryCount ?? compensation?.retryCount ?? 0));
        if (task.AgentID && task.StepType === 'Agent' && config?.policy?.retryTransientOnly === true) return requested;
        if (requested === 0 || task.AgentID) {
            // An agent's run may have called actions that must not run twice, and an agent carries
            // no idempotency flag that could say otherwise. A loop whose body is an agent included.
            return 0;
        }
        if (!task.ActionID) {
            // A model call — a Prompt or Decision step, or a loop over a prompt — changes nothing it
            // would repeat. Anything else has no runner to retry.
            return task.PromptID ? requested : 0;
        }
        // The action's own column decides. A forward step's node can only narrow it: a model-written
        // `isIdempotent: true` must not make a payment retryable that its action says is not.
        const actionIdempotent = (await this.actionRows(provider, [task.ActionID])).Get(task.ActionID)?.IsIdempotent === true;
        const nodeOptsOut = !IsCompensationTask(task) && compensation?.isIdempotent === false;
        const idempotent = actionIdempotent && !nodeOptsOut;
        if (!idempotent) {
            LogStatus(`[TaskGraphDispatcher] Not retrying '${task.Name}' (${task.ID}): its action is not marked idempotent.`);
            return 0;
        }
        return requested;
    }

    /**
     * The saga columns of the given actions (`CompensationActionID`, `CompensationInputMapping`,
     * `IsIdempotent`), read through their typed fields.
     */
    private async actionRows(provider: IMetadataProvider, actionIDs: readonly string[]): Promise<UUIDMap<CompensatableActionRow>> {
        const byID = new UUIDMap<CompensatableActionRow>();
        if (actionIDs.length === 0) return byID;
        const result = await RunView.FromMetadataProvider(provider).RunView<CompensatableActionRow>(
            {
                EntityName: 'MJ: Actions',
                ExtraFilter: `ID IN (${actionIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                Fields: ['ID', 'CompensationActionID', 'CompensationInputMapping', 'IsIdempotent'],
                ResultType: 'simple',
            },
            this.contextUser,
        );
        if (!result.Success) {
            LogError(`[TaskGraphDispatcher] Could not read action saga settings: ${result.ErrorMessage}`);
            return byID;
        }
        for (const row of result.Results ?? []) byID.Set(row.ID, row);
        return byID;
    }

    /**
     * The parent rollup while a saga still has work (S7): every forward step can be terminal while a
     * compensation is yet to be created or run, and settling then would mark the graph `Failed` (and
     * announce it) with the rollback unfinished, or never started. Such a graph stays `In Progress`.
     */
    private rollupWhileCompensating(rollup: ParentRollup, sagaPending: boolean): ParentRollup {
        if (!sagaPending || rollup.outcome !== 'settled') {
            return rollup;
        }
        return { status: 'In Progress', percentComplete: rollup.percentComplete, outcome: 'active' };
    }

    /**
     * Drives a graph's saga one move per pass (WS-4.3), when its `failurePolicy` is
     * `'CompensateCompleted'` and a forward step failed unhandled.
     *
     * Every decision is recomputed from durable rows ({@link NextSagaStep}), so any dispatcher picks up
     * where another left off, and every write is one that cannot be raced into a wrong state: the
     * remaining forward steps are skipped through the guarded `TrySkipPending` (and the claim filter
     * already refuses them, see `sagaHoldsForwardWork`), and each compensation or escalation row is
     * inserted with `CompensatesTaskID`, whose unique index lets exactly one dispatcher create it.
     *
     * @returns the graph (reloaded whenever this pass tried to insert a row, won or lost) and whether the
     *          saga still has work, so the caller does not settle the parent under it
     */
    private async coordinateSagaCompensation(
        provider: IMetadataProvider,
        parentID: string,
        graph: GraphState,
        debug?: TaskGraphDebugState,
    ): Promise<SagaPass> {
        if (!this.sagaHoldsForwardWork(graph)) {
            return { Graph: graph, Pending: false };
        }
        const forwardTasks = [...graph.entityById.values()].filter((t) => !IsCompensationTask(t) && !IsFinallyAction(t));
        const snapshotHolds = await this.skipRemainingForwardTasks(provider, graph, forwardTasks);
        // A forward step still running may yet complete — and then needs compensating too. One claimed
        // elsewhere since this pass loaded the graph still reads Pending here; the next pass sees it.
        if (!snapshotHolds || forwardTasks.some((t) => t.Status === 'In Progress')) {
            return { Graph: graph, Pending: true };
        }

        const completedActionIDs = forwardTasks.filter((t) => (t.Status === 'Complete' || t.Status === 'Failed') && t.ActionID).map((t) => t.ActionID!);
        const actionDefaults = new UUIDMap<TaskCompensationStepMetadata>();
        for (const [id, row] of await this.actionRows(provider, completedActionIDs)) {
            const meta = ReadActionCompensationMetadata(row);
            if (meta) actionDefaults.Set(id, meta);
        }
        const plan = SelectTasksToCompensate(forwardTasks, actionDefaults, graph.rawDependencies);
        const rows = IndexCompensationRows([...graph.entityById.values()]);
        const step = NextSagaStep({
            Plan: plan,
            CompensationFor: (id) => rows.Compensations.Get(id),
            EscalationFor: (id) => rows.Escalations.Get(id),
        });

        switch (step.Kind) {
            case 'Wait':
                await this.updateParentSagaState(provider, graph, 'Compensating');
                return { Graph: graph, Pending: true };
            case 'Compensate':
                await this.updateParentSagaState(provider, graph, 'Compensating');
                await this.materializeCompensation(provider, graph, step.Forward, step.Compensation);
                // Reloaded whether this insert won or not: a lost insert means another dispatcher's row
                // exists, and this snapshot does not hold it (S7).
                return { Graph: await this.loadGraphState(provider, parentID, debug, graph.parent), Pending: true };
            case 'Escalate':
                await this.updateParentSagaState(provider, graph, 'CompensationEscalated');
                await this.escalateCompensationFailure(provider, graph, step.Forward, step.FailedCompensation);
                return { Graph: await this.loadGraphState(provider, parentID, debug, graph.parent), Pending: true };
            case 'Finished':
                await this.updateParentSagaState(provider, graph, step.State);
                return { Graph: graph, Pending: false };
        }
    }

    /**
     * Whether a graph is rolling back, so its forward steps must not start: its policy is
     * `'CompensateCompleted'` and a forward step failed with no drawn route out of the failure. Read from
     * the rows, so every dispatcher's claim filter agrees.
     */
    private sagaHoldsForwardWork(graph: GraphState): boolean {
        if (graph.parentMetadata?.failurePolicy !== 'CompensateCompleted') {
            return false;
        }
        return [...graph.entityById.values()].some(
            (t) => !IsCompensationTask(t) && !IsFinallyAction(t) &&
                (t.Status === 'Cancelled' || (t.Status === 'Failed' && !graph.handledFailureIDs.has(t.ID))),
        );
    }

    /**
     * Skips every forward step still `Pending` once the graph is rolling back — independent branches too,
     * since running new work while undoing old work is what the policy exists to prevent. Guarded on
     * `Pending` in the statement, so a step another dispatcher claimed meanwhile is left to finish (and
     * is then compensated), never overwritten.
     *
     * @returns false when a skip did not land: that step was claimed elsewhere after this pass loaded
     *          the graph (or the write failed), so this snapshot no longer says what is running, and the
     *          saga must not plan from it — a step about to complete would be compensated out of reverse
     *          order, or after the saga reported itself finished
     */
    private async skipRemainingForwardTasks(
        provider: IMetadataProvider,
        graph: GraphState,
        forwardTasks: readonly MJTaskEntity[],
    ): Promise<boolean> {
        const pending = forwardTasks.filter((t) => t.Status === 'Pending');
        if (pending.length === 0) return true;
        const typeID = await this.workflowTaskTypeID(provider);
        if (!typeID) return true;
        const nodeByID = IndexByUUID(graph.nodes, (n) => n.id);
        let allSkipped = true;
        for (const task of pending) {
            if (!(await this.claims.TrySkipPending(provider, task.ID, typeID, this.contextUser))) {
                allSkipped = false;
                continue;
            }
            task.Status = 'Skipped';
            const node = nodeByID.Get(task.ID);
            if (node) node.status = 'Skipped';
            LogStatus(`[TaskGraphDispatcher] Skipped '${task.Name}' (${task.ID}) — the workflow is rolling back.`);
        }
        await this.withdrawOpenRequests(provider, pending.filter((t) => t.Status === 'Skipped').map((t) => t.ID),
            'The workflow is rolling back, so this step is no longer needed.');
        return allSkipped;
    }

    /**
     * Creates the compensation task for one forward step, linked by `CompensatesTaskID`. Its unique index
     * is the claim: when two dispatchers both get here, one insert succeeds and the other finds the
     * winner's row and treats the step as already materialized. Nothing is written to the forward step.
     *
     * A compensation that can never be created (its action does not exist, or the step's envelope cannot
     * be read) is recorded as a failed one at once ({@link recordUncreatableSagaRow}), so the saga
     * escalates it rather than waiting. One that failed for a reason that may not repeat (the action
     * lookup errored, or the insert failed with no other dispatcher's row behind it) is retried on later
     * passes, and recorded as failed only after {@link SAGA_ROW_WRITE_ATTEMPTS} of them in a row
     * ({@link retrySagaRowOrRecordFailed}).
     *
     * @returns true when this call wrote a row
     */
    private async materializeCompensation(
        provider: IMetadataProvider,
        graph: GraphState,
        forwardTask: MJTaskEntity,
        compensation: TaskCompensationStepMetadata,
    ): Promise<boolean> {
        const action = await this.resolveCompensationActionID(provider, compensation);
        const compActionID = action.ActionID;
        const envelope = this.compensationEnvelope(graph, forwardTask);
        const compTask = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
        compTask.NewRecord();
        compTask.ParentID = graph.parentTaskID;
        compTask.TypeID = forwardTask.TypeID;
        compTask.Name = `Compensate: ${forwardTask.Name}`;
        compTask.Description = `Saga compensation for task "${forwardTask.Name}" (${forwardTask.ID}).`;
        compTask.StepType = 'Action';
        compTask.Status = 'Pending';
        compTask.PercentComplete = 0;
        compTask.ActionID = compActionID;
        compTask.AgentRunID = forwardTask.AgentRunID ?? graph.parent?.AgentRunID ?? null;
        compTask.CompensatesTaskID = forwardTask.ID;
        // An envelope that cannot be read stays as stored, so the row is refused exactly as the step is.
        compTask.SecurityEnvelope = 'Refusal' in envelope ? forwardTask.SecurityEnvelope : SerializeTaskSecurityEnvelope(envelope.Envelope);
        const compConfig: TaskStepConfiguration = {
            ...(compensation.retryCount != null ? { policy: { retryCount: compensation.retryCount } } : {}),
            compensation: {
                ...(compActionID ? { compensationActionId: compActionID } : {}),
                ...(compensation.onCompensationFailure ? { onCompensationFailure: compensation.onCompensationFailure } : {}),
            },
        };
        compTask.Configuration = JSON.stringify(compConfig);
        const cannotRun = !compActionID && action.LookupError === undefined
            ? 'its compensation action could not be resolved'
            : 'Refusal' in envelope ? `its security envelope cannot be enforced: ${envelope.Refusal}` : null;
        if (cannotRun) {
            return this.recordUncreatableSagaRow(provider, compTask, `Cannot compensate '${forwardTask.Name}' (${forwardTask.ID}): ${cannotRun}.`);
        }
        if (action.LookupError !== undefined) {
            return this.retrySagaRowOrRecordFailed(provider, graph, compTask,
                `Cannot compensate '${forwardTask.Name}' (${forwardTask.ID}): looking up its compensation action failed: ${action.LookupError}.`);
        }
        const actingUser = await this.sagaActingUser(provider, graph, forwardTask);
        const recordChanges = await this.loadCorrelatedRecordChanges(provider, forwardTask, actingUser);
        compTask.InputPayload = JSON.stringify(this.buildForwardTaskCompensationInput(forwardTask, compensation, recordChanges));
        if (await this.saveWithRuntimeAuthority(compTask)) {
            this.sagaRowWriteFailures.Delete(forwardTask.ID);
            LogStatus(`[TaskGraphDispatcher] Compensating '${forwardTask.Name}' (${forwardTask.ID}) with task ${compTask.ID}.`);
            return true;
        }
        if (await this.rowCompensating(provider, forwardTask.ID)) {
            this.sagaRowWriteFailures.Delete(forwardTask.ID);
            LogStatus(`[TaskGraphDispatcher] '${forwardTask.Name}' (${forwardTask.ID}) is already being compensated by another dispatcher.`);
            return false;
        }
        return this.retrySagaRowOrRecordFailed(provider, graph, compTask,
            `Could not create the compensation task for '${forwardTask.Name}' (${forwardTask.ID}): ${compTask.LatestResult?.CompleteMessage ?? 'unknown error'}.`);
    }

    /**
     * A saga row's write failed for a reason that may not repeat: a lookup that errored, or an insert
     * that failed with no other dispatcher's row behind it (or with that check failing too). The next
     * pass retries it; only after {@link SAGA_ROW_WRITE_ATTEMPTS} passes in a row have failed for the
     * same row is it recorded as failed ({@link recordUncreatableSagaRow}).
     *
     * @returns true when this call wrote the failed row
     */
    private async retrySagaRowOrRecordFailed(
        provider: IMetadataProvider,
        graph: GraphState,
        intended: MJTaskEntity,
        reason: string,
    ): Promise<boolean> {
        const key = intended.CompensatesTaskID;
        const passes = (this.sagaRowWriteFailures.Get(key)?.Passes ?? 0) + 1;
        this.sagaRowWriteFailures.Set(key, { GraphID: graph.parentTaskID, Passes: passes });
        if (passes < SAGA_ROW_WRITE_ATTEMPTS) {
            LogError(`[TaskGraphDispatcher] ${reason} Failed ${passes} of ${SAGA_ROW_WRITE_ATTEMPTS} passes in a row; the next pass retries.`);
            return false;
        }
        return this.recordUncreatableSagaRow(provider, intended, reason);
    }

    /**
     * Records a saga row that cannot be created as intended — a compensation, or the Human step escalating
     * a failed one — as a `Failed` row carrying the reason. The saga then moves on by its own rules
     * ({@link NextSagaStep}): a failed compensation escalates to a person (or halts or continues, per its
     * `onCompensationFailure`), and a failed escalation ends the rollback, so the graph settles. Leaving
     * the row unwritten kept the graph `In Progress` and its submitting run `Paused` forever, retrying a
     * write that could not succeed and logging it on every poll.
     *
     * The row carries only what the saga reads plus the reason, none of the columns that can make an
     * insert fail (payload, assignee, action), so it lands where the full row did not. It is claimed by
     * the same unique `CompensatesTaskID`. When even it cannot be written the database itself is failing,
     * and the next pass tries again.
     *
     * @returns true when this call wrote the row
     */
    private async recordUncreatableSagaRow(provider: IMetadataProvider, intended: MJTaskEntity, reason: string): Promise<boolean> {
        const row = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
        row.NewRecord();
        const nameLimit = row.EntityInfo?.Fields.find((f) => f.Name === 'Name')?.MaxLength;
        row.ParentID = intended.ParentID;
        row.TypeID = intended.TypeID;
        row.Name = nameLimit ? intended.Name.slice(0, nameLimit) : intended.Name;
        row.Description = intended.Description;
        row.StepType = intended.StepType;
        row.Status = 'Failed';
        row.PercentComplete = 0;
        row.CompletedAt = new Date();
        row.ErrorMessage = reason;
        row.CompensatesTaskID = intended.CompensatesTaskID;
        row.SecurityEnvelope = intended.SecurityEnvelope;
        row.Configuration = intended.Configuration;
        if (await this.saveWithRuntimeAuthority(row)) {
            this.sagaRowWriteFailures.Delete(intended.CompensatesTaskID);
            LogError(`[TaskGraphDispatcher] ${reason} Recorded as failed step ${row.ID} so the rollback can go on.`);
            return true;
        }
        if (!(intended.CompensatesTaskID && await this.rowCompensating(provider, intended.CompensatesTaskID))) {
            LogError(`[TaskGraphDispatcher] ${reason} Could not record that either (${row.LatestResult?.CompleteMessage ?? 'unknown error'}); the next pass retries.`);
        }
        return false;
    }

    /**
     * Asks a person to undo a step by hand after its compensation failed under
     * `onCompensationFailure: 'EscalateToHumanTask'`: a `Human` step under the graph, assigned to the user
     * who submitted it, linked to the failed compensation task by `CompensatesTaskID` (unique, so one
     * escalation per failure however many dispatchers see it). The ordinary human-step machinery then
     * notifies the person and raises an `MJ: AI Agent Requests` row on behalf of the graph's agent — or,
     * for a graph with no agent, logs that once and leaves the step in the Tasks UI. Completing the step
     * resumes the rollback; cancelling it (or letting it expire) stops it (see {@link NextSagaStep}). A step
     * that cannot be created after {@link SAGA_ROW_WRITE_ATTEMPTS} passes in a row is recorded as a failed
     * one ({@link retrySagaRowOrRecordFailed}), which stops it too.
     *
     * The step carries the forward step's record changes, read as the user the graph's work runs as with
     * the caller's tenant from the envelope. An envelope that cannot be read carries no tenant
     * ({@link graphContext}), so that read would run untenanted: the step then gets no record changes.
     *
     * @returns true when this call wrote a row
     */
    private async escalateCompensationFailure(
        provider: IMetadataProvider,
        graph: GraphState,
        forwardTask: MJTaskEntity,
        failedCompensation: MJTaskEntity,
    ): Promise<boolean> {
        const context = await this.graphContext(provider, forwardTask, { parentTask: graph.parent, parentMetadata: graph.parentMetadata });
        const actingUser = context.ExecutionUser;
        const escalation = BuildCompensationEscalationSummary({
            WorkflowName: graph.parent?.Name ?? graph.parentTaskID,
            ForwardTask: forwardTask,
            ForwardInput: this.runtimeActionInput(forwardTask),
            CompensationTask: failedCompensation,
            ActionLogID: this.runtimeActionLogID(forwardTask),
            RecordChanges: 'Refusal' in context.Security ? [] : await this.loadCorrelatedRecordChanges(provider, forwardTask, actingUser),
        });
        const human = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
        human.NewRecord();
        human.ParentID = graph.parentTaskID;
        human.TypeID = failedCompensation.TypeID;
        human.Name = `Undo by hand: ${forwardTask.Name}`;
        human.Description = escalation.RequestText;
        human.StepType = 'Human';
        human.Status = 'Pending';
        human.PercentComplete = 0;
        human.UserID = graph.parentMetadata?.submittedByUserID ?? graph.parent?.UserID ?? actingUser.ID;
        human.CompensatesTaskID = failedCompensation.ID;
        human.SecurityEnvelope = failedCompensation.SecurityEnvelope;
        human.InputPayload = JSON.stringify(escalation.ContextData);
        if (await this.saveWithRuntimeAuthority(human)) {
            this.sagaRowWriteFailures.Delete(failedCompensation.ID);
            LogStatus(`[TaskGraphDispatcher] Compensation ${failedCompensation.ID} failed; asked a person to undo '${forwardTask.Name}' (task ${human.ID}).`);
            return true;
        }
        if (await this.rowCompensating(provider, failedCompensation.ID)) {
            this.sagaRowWriteFailures.Delete(failedCompensation.ID);
            return false;
        }
        return this.retrySagaRowOrRecordFailed(provider, graph, human,
            `Could not ask a person to undo '${forwardTask.Name}' (${forwardTask.ID}) after compensation ${failedCompensation.ID} failed: ` +
            `${human.LatestResult?.CompleteMessage ?? 'unknown error'}.`);
    }

    /** Whether some task already undoes `taskID` — the row the unique `CompensatesTaskID` index let another dispatcher insert. */
    private async rowCompensating(provider: IMetadataProvider, taskID: string): Promise<boolean> {
        const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJTaskEntity, 'ID'>>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `CompensatesTaskID='${EscapeSQLString(taskID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
                MaxRows: 1,
            },
            this.contextUser,
        );
        return result.Success && (result.Results?.length ?? 0) > 0;
    }

    /** The user the graph's work runs as (the submitter, stamped with the caller's tenant when the graph carries one). */
    private async sagaActingUser(provider: IMetadataProvider, graph: GraphState, forwardTask: MJTaskEntity): Promise<UserInfo> {
        const context = await this.graphContext(provider, forwardTask, { parentTask: graph.parent, parentMetadata: graph.parentMetadata });
        return context.ExecutionUser;
    }

    /** The `MJ: Action Execution Logs` row a completed action step recorded (`runtime.actionLogID`). */
    private runtimeActionLogID(task: MJTaskEntity): string | null {
        return (this.parseConfiguration(task) as TaskStepConfiguration | undefined)?.runtime?.actionLogID ?? null;
    }

    /**
     * The parameters a completed action step's action was given (`runtime.actionInput`), which the
     * dispatcher records when the step runs. Not `InputPayload`: that is only the authored input, and
     * the action's real parameters come from its input mapping over upstream outputs and the envelope.
     */
    private runtimeActionInput(task: MJTaskEntity): Record<string, unknown> {
        return (this.parseConfiguration(task) as TaskStepConfiguration | undefined)?.runtime?.actionInput ?? {};
    }
    /**
     * The envelope a compensation task is written with: the forward task's constraints, tainted when
     * the forward task's output carries taint ({@link UpstreamCarriesTaint}, so a forward task that
     * recorded none is read as tainted when the graph or anything upstream of it could be). A
     * compensation reads the forward run's input and output, so it runs under exactly what the forward
     * task ran under, and never less tainted than what it reads.
     */
    private compensationEnvelope(
        graph: GraphState,
        forwardTask: MJTaskEntity,
    ): { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string } {
        const stored = ResolveStoredNodeSecurity(graph.parent?.SecurityEnvelope, forwardTask.SecurityEnvelope);
        if ('Refusal' in stored) {
            return stored;
        }
        const graphTainted = stored.Envelope?.IsRunTainted === true;
        const forwardTainted = UpstreamCarriesTaint(forwardTask, graphTainted, this.upstreamLookupInGraph(graph), graph.parentMetadata?.recordsTaint === true);
        return { Envelope: forwardTainted ? WithInputTaint(stored.Envelope, true) : stored.Envelope };
    }

    /**
     * Resolves a compensation action UUID from `compensationActionId` or `compensationActionName`.
     * `ActionID` is null when neither names an action that exists. `LookupError` says the name lookup
     * itself failed, so whether the action exists is unknown and a later pass may yet find it.
     */
    private async resolveCompensationActionID(
        provider: IMetadataProvider,
        compMeta: TaskCompensationStepMetadata,
    ): Promise<{ ActionID: string | null; LookupError?: string }> {
        if (compMeta.compensationActionId?.trim()) {
            return { ActionID: compMeta.compensationActionId.trim() };
        }
        const name = compMeta.compensationActionName?.trim();
        if (!name) return { ActionID: null };
        const resolved = await ResolveRecordsByNameOrToolName({
            EntityName: 'MJ: Actions',
            Names: [name],
            Provider: provider,
            ContextUser: this.contextUser,
        });
        if (!resolved.Success) {
            return { ActionID: null, LookupError: resolved.ErrorMessage || 'unknown error' };
        }
        return { ActionID: resolved.Map?.get(name) ?? resolved.Map?.get(name.toLowerCase()) ?? null };
    }

    /**
     * The `MJ: Record Changes` a forward action step made, for its compensation's input and a failed
     * compensation's escalation. Read as the user the graph's work runs as — never the system user — so
     * the user's own permissions bound what comes back.
     *
     * Bounded to the action's own execution window, `StartedAt`..`EndedAt` of the `MJ: Action Execution
     * Logs` row the step recorded, and to the user that log ran as. That is the tightest correlation the
     * data allows: a Record Change carries no action-log or task reference, only who changed what and
     * when, so a window around the one execution — not the task's whole life, which spans its queueing
     * and retries — is as close as it gets. Changes the same user made elsewhere inside that window can
     * still appear; a step with no recorded log gets none.
     */
    private async loadCorrelatedRecordChanges(
        provider: IMetadataProvider,
        forwardTask: MJTaskEntity,
        actingUser: UserInfo,
    ): Promise<ReadonlyArray<Record<string, unknown>>> {
        const logID = this.runtimeActionLogID(forwardTask);
        if (!logID) return [];
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const logs = await rv.RunView<Pick<MJActionExecutionLogEntity, 'ID' | 'StartedAt' | 'EndedAt' | 'UserID'>>(
                {
                    EntityName: 'MJ: Action Execution Logs',
                    ExtraFilter: `ID='${EscapeSQLString(logID)}'`,
                    Fields: ['ID', 'StartedAt', 'EndedAt', 'UserID'],
                    ResultType: 'simple',
                    MaxRows: 1,
                },
                actingUser,
            );
            const log = logs.Success ? logs.Results?.[0] : undefined;
            if (!log?.StartedAt || !log.EndedAt) return [];
            const changes = await rv.RunView<Pick<MJRecordChangeEntity, 'ID' | 'EntityID' | 'Entity' | 'RecordID' | 'Type' | 'ChangesJSON' | 'ChangedAt'>>(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter:
                        `UserID='${EscapeSQLString(log.UserID)}' AND ` +
                        `ChangedAt >= '${new Date(log.StartedAt).toISOString()}' AND ChangedAt <= '${new Date(log.EndedAt).toISOString()}'`,
                    Fields: ['ID', 'EntityID', 'Entity', 'RecordID', 'Type', 'ChangesJSON', 'ChangedAt'],
                    OrderBy: 'ChangedAt ASC',
                    MaxRows: 50,
                    ResultType: 'simple',
                },
                actingUser,
            );
            return changes.Success ? changes.Results ?? [] : [];
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not read the record changes of task ${forwardTask.ID}: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }
    }

    /**
     * Builds the compensation input payload from a completed forward task's input (the parameters its
     * action was given, {@link runtimeActionInput}), output, runtime log ID, and correlated
     * `MJ: Record Changes` rows.
     */
    private buildForwardTaskCompensationInput(
        forwardTask: MJTaskEntity,
        compMeta: TaskCompensationStepMetadata,
        recordChanges?: ReadonlyArray<Record<string, unknown>>,
    ): Record<string, unknown> {
        const forwardInput = this.runtimeActionInput(forwardTask);
        let forwardOutput: Record<string, unknown> = {};
        if (forwardTask.OutputPayload) {
            try {
                const parsedOutput: unknown = JSON.parse(forwardTask.OutputPayload);
                if (parsedOutput && typeof parsedOutput === 'object' && !Array.isArray(parsedOutput)) {
                    forwardOutput = parsedOutput as Record<string, unknown>;
                }
            } catch {
                // Non-object output payloads default to `{}`
            }
        }
        return BuildCompensationInputPayload({
            ForwardInput: forwardInput,
            ForwardOutput: forwardOutput,
            ActionLogID: this.runtimeActionLogID(forwardTask),
            RecordChanges: recordChanges,
            InputMapping: compMeta.inputMapping,
        });
    }

    /**
     * Records the saga's state on the parent (`InputPayload.sagaState`) for anyone reading the graph.
     *
     * Written through the guarded, type-scoped single-field write and nothing else: a full-row save of the
     * parent would carry this pass's snapshot of `InputPayload` and could erase a continuation marker or a
     * debug field another dispatcher wrote meanwhile (R2-14, R3-1). The state is informational — every saga
     * decision is recomputed from the rows — so a write that does not land is retried on the next pass.
     */
    private async updateParentSagaState(
        provider: IMetadataProvider,
        graph: GraphState,
        nextState: SagaExecutionState,
    ): Promise<void> {
        if (graph.parentMetadata?.sagaState === nextState) return;
        const typeID = await this.workflowTaskTypeID(provider);
        if (!typeID) return;
        const wrote = await this.claims.TryWriteDebugFields(
            provider,
            graph.parentTaskID,
            [TaskClaimStore.DebugField('$.sagaState', { Kind: 'string', Value: nextState })],
            typeID,
            this.contextUser,
        );
        if (wrote && graph.parentMetadata) {
            graph.parentMetadata.sagaState = nextState;
        } else if (!wrote) {
            LogError(`[TaskGraphDispatcher] Could not record sagaState='${nextState}' on graph ${graph.parentTaskID}; the next pass retries.`);
        }
    }

    /**
     * Runs a loop step: its body once per iteration, with the item and index in scope.
     *
     * The loop's own `Configuration` supplies the definition; the row's `ActionID` / `AgentID`
     * supplies what to repeat. Per-iteration inputs are resolved fresh each pass — the bindings are
     * merged into the payload before the mapping is applied, which is how a body can reference the
     * current item at all.
     */
    private async runLoopTask(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        payload: Record<string, unknown>,
        dependencyOutputs: Map<string, unknown>,
        graphContext: GraphContext,
        startEnvelope: { Envelope: TaskSecurityEnvelope | undefined } | { Refusal: string },
        parentTask?: MJTaskEntity | null,
    ): Promise<TaskBodyOutcome> {
        const config = task.ConfigurationObject as TaskStepConfiguration | null;
        const op = task.StepType === 'ForEach' ? config?.forEach : config?.while;
        if (!op) {
            return {
                Success: false,
                AgentRunID: null,
                ErrorMessage: `"${task.Name}" is a ${task.StepType} step with no loop settings, so there is nothing to repeat.`,
            };
        }

        // A prompt body has no params of its own — it receives the payload (with the loop bindings
        // merged in) through the placeholder, so an empty mapping is correct rather than missing.
        const bodyMapping = (op.action?.params ?? {}) as Record<string, unknown>;

        // The BODY's output mapping, applied once per pass — see `foldIterationOutput`.
        //
        // It used to be applied a single time after the loop finished, against the accumulated
        // payload. That is the wrong moment in two ways at once: the mapping names an output
        // PARAMETER of the body, which no longer exists by then, and a mapping like
        // `"Items": "results[]"` can only append per pass. So every pass merged its raw result into
        // the shared payload instead, each overwriting the last, and the mapping matched nothing and
        // wrote nothing. A ForEach over five items reported five successes and kept item five.
        const bodyOutputMapping = op.action?.outputMapping ?? op.prompt?.outputMapping;

        // Where this step sits in its graph (`graphContext`), resolved ONCE by the caller rather than
        // per iteration. A loop body is dispatched exactly like a one-shot step and needs the same two
        // things: the run that submitted the graph (so a spawned run gets a ParentRunID and is visible
        // to the tree and to cost), and the continuation depth (so the recursion cap still applies).
        // Omitting them made loop bodies second-class in every dimension — and reopened the
        // unbounded-recursion hole THROUGH loops, since each spawned run restarted the chain at zero.
        if ('Refusal' in startEnvelope) {
            return this.refusedNode(task, startEnvelope.Refusal);
        }
        const savedCursor = config?.runtime?.loopCursor;
        // Monotonic across passes as well as across nodes: once a pass reports tainted output, every
        // later pass reads it through the running payload, so it runs tainted too.
        let loopEnvelope = startEnvelope.Envelope;
        const markLoopTainted = (): void => {
            loopEnvelope = WithInputTaint(loopEnvelope, true);
        };
        if (savedCursor?.IsOutputTainted) {
            markLoopTainted();
        }
        const executionProvider = provider;

        // Pre-resolve ActionIDs once for multi-step action bodies (`op.steps[]`). Submit stamps
        // `config.stepActionIds`; fallback RunView covers callers constructing Task rows directly.
        const multiSteps = op.steps && op.steps.length > 0 ? op.steps : null;
        let stepActionIds: Map<string, string> | null = null;
        if (multiSteps) {
            if (!this.actionRunner) {
                return { Success: false, AgentRunID: null, ErrorMessage: 'No action runner is loaded on this host.' };
            }
            const resolvedIds = await this.resolveLoopStepActionIds(
                multiSteps,
                config?.stepActionIds,
                task.ActionID,
                executionProvider,
                graphContext.ExecutionUser,
            );
            if (!resolvedIds.Success || !resolvedIds.Map) {
                return { Success: false, AgentRunID: null, ErrorMessage: resolvedIds.ErrorMessage };
            }
            stepActionIds = resolvedIds.Map;
        }

        // THE LOOP'S PAYLOAD ACCUMULATES. Each iteration's output merges in, and the next iteration
        // — and the While condition — sees it. Without this the condition closure re-read the
        // payload as it was when the loop STARTED, so a `while payload.brandOK !== true` could never
        // become false: the loop burned every iteration re-examining the original input and always
        // took the give-up branch, making the other branch unreachable. The loop ran, reported
        // success, and its result was predetermined.
        let livePayload = savedCursor?.LivePayload
            ? { ...savedCursor.LivePayload }
            : { ...payload };

        // One entry per pass, so the loop's work exists somewhere the platform can see it. Without
        // this a loop is a single childless node: the run tree reaches nested work through six links
        // and an iteration is none of them, so the passes were invisible to the timeline AND their
        // spend was missing from the settlement rollup. See ITaskStepRuntime.iterations.
        const iterationTrace: MJTaskEntity_ITaskLoopIteration[] = savedCursor?.IterationTrace
            ? [...savedCursor.IterationTrace]
            : [];

        const graphID = task.ParentID ?? task.ID;
        let accumulatedCostUsd = savedCursor?.AccumulatedCostUsd ?? 0;
        let accumulatedTokensUsed = savedCursor?.AccumulatedTokensUsed ?? 0;
        const loopCostEvents: BudgetCostEvent[] = savedCursor?.CostEvents
            ? savedCursor.CostEvents.map((e) => ({ TimestampMs: e.TimestampMs, CostUsd: Math.max(0, e.CostUsd) }))
            : savedCursor && savedCursor.AccumulatedCostUsd > 0
                ? (() => {
                    const priorTs = savedCursor.UpdatedAtMs ?? (task.__mj_UpdatedAt ? new Date(task.__mj_UpdatedAt).getTime() : Number.NaN);
                    return Number.isFinite(priorTs)
                        ? [{ TimestampMs: priorTs, CostUsd: savedCursor.AccumulatedCostUsd }]
                        : [];
                })()
                : [];

        // Bounds what the trace's payloads may cost. The pointers are never budgeted — those are the
        // durable record of the work and must survive whatever the payloads do.
        const budget = new IterationPayloadBudget();
        const isParallelForEach =
            task.StepType === 'ForEach' && (op as ForEachOperation).executionMode === 'parallel';
        const deferredFoldsByIndex = new Map<number, LoopStepFold[]>();

        const recordIterationMetrics = (outcome: { CostUsd?: number; TokensUsed?: number }): { CostUsd: number; TokensUsed: number } => {
            const resolvedMetrics = this.governance?.ResolveNodeSettlementMetrics(
                graphID,
                parentTask ?? null,
                outcome.CostUsd,
                outcome.TokensUsed,
            );
            const iterCost = resolvedMetrics?.CostUsd ?? outcome.CostUsd ?? 0;
            const iterTokens = resolvedMetrics?.TokensUsed ?? outcome.TokensUsed ?? 0;
            accumulatedCostUsd += iterCost;
            accumulatedTokensUsed += iterTokens;
            if (iterCost > 0) {
                loopCostEvents.push({ TimestampMs: Date.now(), CostUsd: iterCost });
            }
            return { CostUsd: iterCost, TokensUsed: iterTokens };
        };

        const childRoots = { ...config?.runtime?.childGraphRootTaskIDs };
        const invokeBody: LoopBodyInvoker = async ({ Index, Bindings, BatchSize }) => {
            if (config?.policy?.maxCostUsd !== undefined && accumulatedCostUsd >= config.policy.maxCostUsd && !childRoots[Index]) {
                return { Success: false, ErrorMessage: 'Loop cost budget exhausted.' };
            }
            if (multiSteps && stepActionIds) {
                const multiOutcome = await this.executeMultiStepLoopPass({
                    task,
                    op,
                    steps: multiSteps,
                    stepActionIds,
                    index: Index,
                    bindings: Bindings,
                    getLivePayload: () => livePayload,
                    setLivePayload: (next) => { livePayload = next; },
                    deferLivePayloadFold: isParallelForEach,
                    deferredFoldsByIndex,
                    dependencyOutputs,
                    provider: executionProvider,
                    executionUser: graphContext.ExecutionUser,
                    actionAuthorizer: graphContext.ActionAuthorizer,
                    invocation: graphContext.Invocation,
                    iterationTrace,
                    budget,
                    securityEnvelope: loopEnvelope,
                    onIterationTainted: markLoopTainted,
                });
                const metrics = recordIterationMetrics(multiOutcome);
                return {
                    ...multiOutcome,
                    CostUsd: metrics.CostUsd,
                    TokensUsed: metrics.TokensUsed,
                };
            }

            // Bindings go INTO `iterationPayload` AND are passed explicitly to `ResolveLoopBodyParams`,
            // so durable single-arm loops honor BOTH legacy TaskGraph/Flow mappings (`payload.<itemVar>.*`,
            // `data.*`, `context.*`, `static:*`) AND the unified ForEachOperation/WhileOperation dialect
            // (`<itemVar>.*`, `{{<itemVar>.*}}`, inline `{{...}}`) while keeping unresolved paths/tokens literal.
            const iterationPayload = { ...livePayload, ...Bindings };
            const rawResolved = ResolveLoopBodyParams(bodyMapping, Bindings, {
                payload: iterationPayload,
                ...graphContext.Invocation,
            });
            const envelope = loopEnvelope;
            const resolved = task.ActionID
                ? ApplyTaskSecurityEnvelopeToParams(rawResolved, envelope, task.ActionID).Params
                : rawResolved;

            /**
             * Folds an iteration's output into the running payload the next pass will see, and
             * records what the pass produced.
             *
             * The trace is written HERE rather than after the loop because a loop that fails partway
             * still ran the passes before it, and their runs are real spend that must not vanish
             * because the loop as a whole did not finish.
             */
            const absorb = <
                T extends LoopIterationOutcome & {
                    PromptRunID?: string;
                    AgentRunID?: string;
                    ActionLogID?: string;
                    IsOutputTainted?: boolean;
                },
            >(outcome: T, bodyInput: LoopIterationOutcome['Output']): T => {
                if (outcome.IsOutputTainted) {
                    markLoopTainted();
                }
                const metrics = recordIterationMetrics(outcome);
                livePayload = this.foldIterationOutput(task, livePayload, outcome.Output, bodyOutputMapping);
                iterationTrace.push({
                    index: Index,
                    // What THIS pass was handed and what it gave back — not the loop's running
                    // payload before and after it.
                    //
                    // A pass has no row of its own, so without these there is nowhere its work can be
                    // recorded: every iteration presented null on both sides and the run view could
                    // say nothing about any single pass, which for a loop is the only interesting
                    // question. But recording the RUNNING payload on both sides — the obvious reading
                    // of "before and after" — is quadratic: each pass would hold a full copy of
                    // everything every earlier pass accumulated. A five-iteration demo produced a
                    // 121KB Configuration that way; the same loop over fifty items would produce
                    // megabytes, in a column every reader of the row pays to load.
                    //
                    // The pass's own input and output are what a reader actually wants ("what did
                    // pass three do?"), and they are constant-sized per pass.
                    payloadAtStart: budget.Take(bodyInput),
                    payloadAtEnd: budget.Take(outcome.Output),
                    promptRunID: outcome.PromptRunID,
                    agentRunID: outcome.AgentRunID,
                    // An ACTION body records its log here. Omitting it left an action-bodied pass
                    // with no pointer at all — no cost, no timing, nothing to open — and the tree,
                    // seeing neither a prompt run nor an agent run, fell through to its last branch
                    // and called the pass a Sub-Agent. A loop over a web search then showed five
                    // sub-agent runs that never existed.
                    actionLogID: outcome.ActionLogID,
                    success: outcome.Success,
                    errorMessage: outcome.ErrorMessage,
                });
                return {
                    ...outcome,
                    CostUsd: metrics.CostUsd,
                    TokensUsed: metrics.TokensUsed,
                };
            };

            // A prompt body is checked FIRST because it is the only one whose id lives in its own
            // column: a loop repeating a prompt has PromptID set and both ActionID and AgentID null,
            // so falling through to the agent branch would dereference a null agent id.
            if (task.StepType && task.PromptID && !task.ActionID) {
                if (!this.promptRunner) {
                    return { Success: false, ErrorMessage: 'No prompt runner is loaded on this host.' };
                }
                return absorb(await this.promptRunner.RunPromptForTask({
                    TaskID: task.ID,
                    PromptID: task.PromptID,
                    // The ITERATION payload, not the mapped params. An action body declares its
                    // inputs and gets exactly those; a prompt body declares none — it receives the
                    // whole payload through the placeholder, and the loop's item and index are
                    // merged INTO that payload. Passing the mapped result here handed the prompt an
                    // empty object, so every iteration asked the model to describe nothing and got
                    // five confident answers about nothing back.
                    InputPayload: iterationPayload,
                    DependencyOutputs: dependencyOutputs,
                    // The loop's bindings become TEMPLATE VARIABLES, so an author writes
                    // `{{ field }}` for the item the loop is on — which is what `itemVariable` is
                    // for, and what anyone reading the step's configuration expects. Reaching it
                    // through the payload placeholder instead works but is not discoverable, and
                    // getting it wrong is silent: the variable renders empty and the model answers
                    // confidently about nothing. They go over as values, not text, so a template can
                    // read `{{ field.Name }}`; the prompt runner makes `{{ field }}` print as JSON.
                    TemplateParameters: { ...runDataVariables(graphContext.Invocation), ...Bindings, ...op.prompt?.templateParameters },
                    Provider: executionProvider,
                    ContextUser: graphContext.ExecutionUser,
                    ...(envelope ? { SecurityEnvelope: envelope } : {}),
                }), iterationPayload);
            }

            const refusal = this.securityRefusal(
                task,
                { Envelope: envelope },
                task.ActionID ? this.actionRunner?.EnforcesSecurityEnvelope : this.agentRunner.EnforcesSecurityEnvelope,
            );
            if (refusal) {
                return refusal;
            }

            if (task.ActionID) {
                return absorb(await this.runAuthorizedAction({
                    TaskID: task.ID,
                    ActionID: task.ActionID,
                    InputPayload: resolved,
                    DependencyOutputs: dependencyOutputs,
                    Provider: executionProvider,
                    ContextUser: graphContext.ExecutionUser,
                    ...(envelope ? { SecurityEnvelope: envelope } : {}),
                }, graphContext.ActionAuthorizer), resolved);
            }

            const agentInput = op.subAgent?.subGraph ? { ...iterationPayload, ...resolved } : Object.keys(resolved).length > 0 ? resolved : iterationPayload;
            if (op.subAgent?.subGraph) {
                const child = await AdvanceChildFlow({
                    Step: task, Reference: op.subAgent.subGraph, Iteration: Index, Input: agentInput,
                    Provider: executionProvider, User: graphContext.ExecutionUser, RuntimeUser: this.contextUser, Envelope: envelope,
                    Budget: this.governance.GetWorkflowBudgetContext(graphID, parentTask ?? null), SpentUsd: accumulatedCostUsd, BatchSize,
                });
                if (child.ChildGraphRootTaskID) childRoots[Index] = child.ChildGraphRootTaskID;
                return child.WaitingForChild ? child : absorb(child, agentInput);
            }
            return absorb(await this.agentRunner.RunAgentForTask({
                TaskID: task.ID,
                AgentID: task.AgentID!,
                // The ITERATION payload when the body declares no inputs of its own. A sub-agent
                // body has no `params`, so the mapped result is `{}` — every iteration was handing
                // the agent nothing and asking it to work from that.
                InputPayload: agentInput,
                DependencyOutputs: dependencyOutputs,
                ContinuationDepth: graphContext.Depth,
                SubmittingAgentRunID: graphContext.SubmittingAgentRunID,
                ...(graphContext.ParentAgentHierarchy ? { ParentAgentHierarchy: graphContext.ParentAgentHierarchy } : {}),
                Provider: executionProvider,
                ContextUser: graphContext.ExecutionUser,
                ...(envelope ? { SecurityEnvelope: envelope } : {}),
            }), agentInput);
        };

        const resolvedLoopLimits = this.governance
            ? await this.governance.ResolveGraphLimits({
                Provider: executionProvider,
                ContextUser: this.contextUser,
                SubmittingUser: graphContext.ExecutionUser,
                Parent: parentTask ?? null,
                GraphID: graphID,
            })
            : undefined;
        const evaluator = this.conditionEvaluator ?? new DispatcherConditionEvaluator();
        const loopOptions: LoopExecutionOptions = {
            ResolvedLimits: resolvedLoopLimits,
            LivePayload: livePayload,
            ...(savedCursor?.Cursor ? { ResumeFromCursor: savedCursor.Cursor } : {}),
            OnIterationGovernance: async (info) => {
                if (isParallelForEach && info.BatchOutcomes && info.BatchOutcomes.length > 0) {
                    const batchIndices = info.BatchOutcomes
                        .map((b) => b.Index)
                        .sort((a, b) => a - b);
                    for (const idx of batchIndices) {
                        const folds = deferredFoldsByIndex.get(idx);
                        if (folds) {
                            for (const fold of folds) {
                                livePayload = this.foldIterationOutput(task, livePayload, fold.Output, fold.Mapping);
                            }
                            deferredFoldsByIndex.delete(idx);
                        }
                    }
                }
                if (!this.governance) {
                    return { ShouldPause: false };
                }
                return this.governance.EvaluateLoopIterationGovernance({
                    Provider: executionProvider,
                    ContextUser: this.contextUser,
                    SubmittingUser: graphContext.ExecutionUser,
                    Parent: parentTask ?? null,
                    Task: task,
                    LoopType: info.LoopType,
                    IterationIndex: info.LastOutcome ? Math.max(0, info.NextIterationIndex - 1) : info.NextIterationIndex,
                    CompletedIterations: info.CompletedIterations,
                    AccumulatedLoopCostUsd: accumulatedCostUsd,
                    AccumulatedLoopTokensUsed: accumulatedTokensUsed,
                    CostEvents: loopCostEvents.length > 0
                        ? loopCostEvents.map((e) => ({ TimestampMs: e.TimestampMs, CostUsd: e.CostUsd }))
                        : undefined,
                    LivePayload: livePayload,
                    LastOutcome: info.LastOutcome,
                    BatchOutcomes: info.BatchOutcomes,
                    Observer: this.observer,
                    DebugStateCache: this.debugStateByGraph,
                });
            },
        };
        const outcome = task.StepType === 'ForEach'
            ? await RunForEachLoop(op as ForEachOperation, { payload: livePayload, ...graphContext.Invocation }, invokeBody, loopOptions)
            : await RunWhileLoop(
                op as WhileOperation,
                (iteration) => evaluator.Evaluate(
                    (op as WhileOperation).condition,
                    // BOTH forms, because a workflow should not have two condition dialects. An
                    // EDGE condition is written `payload.brandOK !== true`; a loop condition used
                    // to see the payload's keys spread at the top level and nothing named `payload`,
                    // so the same expression that routes an edge failed here with
                    // "payload is not defined". The spread stays for conditions already written
                    // against it.
                    { ...graphContext.Invocation, ...livePayload, payload: livePayload, iteration },
                ),
                invokeBody,
                loopOptions,
            );

        if (isParallelForEach) {
            // Replay parallel multi-step ForEach folds in deterministic ascending collection-index
            // order (0 .. N-1) rather than completion order, matching BaseAgent.executeForEachLoop.
            const orderedIndices = [...deferredFoldsByIndex.keys()].sort((a, b) => a - b);
            for (const idx of orderedIndices) {
                for (const fold of deferredFoldsByIndex.get(idx) ?? []) {
                    livePayload = this.foldIterationOutput(task, livePayload, fold.Output, fold.Mapping);
                }
            }
            iterationTrace.sort((a, b) => a.index - b.index);
        }

        if (outcome.Paused && outcome.LoopCursorSnapshot) {
            iterationTrace.sort((a, b) => a.index - b.index);
            const cursorUpdatedAtMs = Date.now();
            return {
                Success: false,
                Paused: true,
                PauseReason: outcome.PauseReason,
                ChildGraphRootTaskIDs: op.subAgent?.subGraph ? childRoots : undefined,
                AgentRunID: null,
                ErrorMessage: outcome.ErrorMessage,
                Iterations: iterationTrace.length > 0 ? iterationTrace : undefined,
                IsOutputTainted: loopEnvelope?.IsRunTainted === true,
                CostUsd: accumulatedCostUsd,
                TokensUsed: accumulatedTokensUsed,
                ...(loopCostEvents.length > 0 ? { CostEvents: loopCostEvents } : {}),
                LoopCursorState: {
                    Cursor: outcome.LoopCursorSnapshot,
                    LivePayload: livePayload,
                    IterationTrace: iterationTrace,
                    AccumulatedCostUsd: accumulatedCostUsd,
                    AccumulatedTokensUsed: accumulatedTokensUsed,
                    IsOutputTainted: loopEnvelope?.IsRunTainted === true,
                    ...(loopCostEvents.length > 0 ? { CostEvents: loopCostEvents } : {}),
                    UpdatedAtMs: cursorUpdatedAtMs,
                },
            };
        }

        return {
            Success: outcome.Success,
            AgentRunID: null,
            ErrorMessage: outcome.ErrorMessage,
            // Every pass that ran, including those before a failure — see `iterationTrace`.
            Iterations: iterationTrace.length > 0 ? iterationTrace : undefined,
            // The ACCUMULATED payload — everything the iterations established — not the one the
            // loop started with, which would discard the loop's whole effect on the workflow.
            //
            // Only the STEP's own mapping is applied here. The body's mapping already ran once per
            // pass inside `foldIterationOutput`; applying it again against the accumulated payload
            // is what used to make it match nothing.
            Output: ApplyStepOutputMapping(task, livePayload, outcome.Output, config?.outputMapping),
            IsOutputTainted: loopEnvelope?.IsRunTainted === true,
            CostUsd: accumulatedCostUsd,
            TokensUsed: accumulatedTokensUsed,
            ...(loopCostEvents.length > 0 ? { CostEvents: loopCostEvents } : {}),
        };
    }

    /**
     * Resolves every step's `ActionID` in a multi-step loop body (`steps[]`) once before iterating.
     */
    private async resolveLoopStepActionIds(
        steps: readonly LoopBodyActionStep[],
        preResolved: Record<string, string> | undefined,
        primaryActionId: string | null,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<{ Success: boolean; Map?: Map<string, string>; ErrorMessage?: string }> {
        const map = new Map<string, string>(Object.entries(preResolved ?? {}));
        if (primaryActionId && steps.length > 0 && !map.has(steps[0].name)) {
            map.set(steps[0].name, primaryActionId);
        }

        const missing = [...new Set(steps.map((s) => s.name).filter((n) => !map.has(n)))];
        if (missing.length > 0) {
            const resolved = await ResolveRecordsByNameOrToolName({
                EntityName: 'MJ: Actions',
                Names: missing,
                Provider: provider,
                ContextUser: contextUser,
            });
            if (!resolved.Success || !resolved.Map) {
                return {
                    Success: false,
                    ErrorMessage: resolved.ErrorMessage ?? 'Failed to resolve loop step actions.',
                };
            }
            for (const [name, id] of resolved.Map.entries()) {
                map.set(name, id);
            }
        }

        const unresolved = [...new Set(steps.map((s) => s.name).filter((n) => !map.has(n)))];
        if (unresolved.length > 0) {
            return {
                Success: false,
                ErrorMessage: `Loop step "${steps[0].name}" references unknown action(s): ${unresolved.join(', ')}.`,
            };
        }
        return { Success: true, Map: map };
    }

    /**
     * Executes one pass of a multi-step action loop body (`op.steps[]`), chaining step outputs in
     * memory via `steps.<id>.*`, evaluating per-step `condition` expressions, and folding per-step
     * `outputMapping` declarations into the loop's running payload.
     */
    private async executeMultiStepLoopPass(args: {
        task: MJTaskEntity;
        op: ForEachOperation | WhileOperation;
        steps: readonly LoopBodyActionStep[];
        stepActionIds: ReadonlyMap<string, string>;
        index: number;
        bindings: Record<string, unknown>;
        getLivePayload: () => Record<string, unknown>;
        setLivePayload: (next: Record<string, unknown>) => void;
        deferLivePayloadFold: boolean;
        deferredFoldsByIndex: Map<number, LoopStepFold[]>;
        dependencyOutputs: Map<string, unknown>;
        provider: IMetadataProvider;
        executionUser: UserInfo;
        actionAuthorizer: ActionRunAuthorizer;
        invocation: { data?: unknown; context?: unknown };
        iterationTrace: MJTaskEntity_ITaskLoopIteration[];
        budget: IterationPayloadBudget;
        securityEnvelope?: TaskSecurityEnvelope;
        onIterationTainted?: () => void;
    }): Promise<LoopIterationOutcome & { ActionLogID?: string }> {
        const {
            task, op, steps, stepActionIds, index, bindings,
            getLivePayload, setLivePayload, deferLivePayloadFold, deferredFoldsByIndex,
            dependencyOutputs, provider, executionUser, actionAuthorizer, invocation, iterationTrace, budget,
            securityEnvelope, onIterationTainted,
        } = args;

        const evaluator = this.conditionEvaluator ?? new DispatcherConditionEvaluator();
        const stepsOutputs: Record<string, Record<string, unknown>> = {};
        const stepInputsTrace: Record<string, unknown> = {};
        const executedFolds: LoopStepFold[] = [];

        // Working copy for intra-iteration step chaining; committed onto shared livePayload only via
        // explicit per-step `outputMapping` declarations (matching BaseAgent.executeLoopStepsIteration).
        let workingPayload: Record<string, unknown> = structuredClone(getLivePayload());
        let lastActionLogID: string | undefined;
        let lastStepOutput: Record<string, unknown> | undefined;
        let passCostUsd = 0;
        let passTokensUsed = 0;
        // A later step reads an earlier step's output, so taint is monotonic within the pass too.
        let stepEnvelope = securityEnvelope;

        for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
            const step = steps[stepIdx];
            const stepKey = step.id?.trim() || `step_${stepIdx}`;
            const stepBindings: Record<string, unknown> = {
                ...bindings,
                index,
                steps: stepsOutputs,
            };
            if (!('item' in stepBindings) && task.StepType === 'ForEach') {
                const itemVar = (op as ForEachOperation).itemVariable || 'item';
                stepBindings['item'] = bindings[itemVar];
            }

            if (step.condition?.trim()) {
                const conditionScope: Record<string, unknown> = {
                    ...workingPayload,
                    ...stepBindings,
                    payload: { ...workingPayload, ...stepBindings },
                    steps: stepsOutputs,
                    index,
                    iteration: index,
                    ...(invocation.data !== undefined ? { data: invocation.data } : {}),
                    ...(invocation.context !== undefined ? { context: invocation.context } : {}),
                };
                const verdict = evaluator.Evaluate(step.condition.trim(), conditionScope);
                if (!verdict.Success) {
                    const errMsg = `Loop step "${stepKey}" condition failed: ${verdict.ErrorMessage}`;
                    iterationTrace.push({
                        index,
                        payloadAtStart: budget.Take(stepInputsTrace),
                        payloadAtEnd: budget.Take({ steps: stepsOutputs }),
                        actionLogID: lastActionLogID,
                        success: false,
                        errorMessage: errMsg,
                    });
                    return { Success: false, ErrorMessage: errMsg, ActionLogID: lastActionLogID };
                }
                if (!verdict.Value) {
                    continue;
                }
            }

            const stepPayload = { ...workingPayload, ...stepBindings };
            const rawResolvedParams = ResolveLoopBodyParams(
                step.params ?? {},
                stepBindings,
                { payload: stepPayload, ...invocation },
            );
            const actionId = stepActionIds.get(step.name)!;
            const resolvedParams = ApplyTaskSecurityEnvelopeToParams(
                rawResolvedParams,
                stepEnvelope,
                actionId,
            ).Params;
            stepInputsTrace[stepKey] = resolvedParams;
            const gateRejection = this.securityRefusal(task, { Envelope: stepEnvelope }, this.actionRunner?.EnforcesSecurityEnvelope);
            if (gateRejection) {
                iterationTrace.push({
                    index,
                    payloadAtStart: budget.Take(stepInputsTrace),
                    payloadAtEnd: budget.Take({ steps: stepsOutputs }),
                    actionLogID: lastActionLogID,
                    success: false,
                    errorMessage: gateRejection.ErrorMessage,
                });
                return {
                    Success: false,
                    ErrorMessage: gateRejection.ErrorMessage,
                    ActionLogID: lastActionLogID,
                };
            }

            const actionOutcome = await this.runAuthorizedAction({
                TaskID: task.ID,
                ActionID: actionId,
                InputPayload: resolvedParams,
                DependencyOutputs: dependencyOutputs,
                Provider: provider,
                ContextUser: executionUser,
                ...(stepEnvelope ? { SecurityEnvelope: stepEnvelope } : {}),
            }, actionAuthorizer);
            if (actionOutcome.ActionLogID) {
                lastActionLogID = actionOutcome.ActionLogID;
            }
            if (typeof actionOutcome.CostUsd === 'number' && Number.isFinite(actionOutcome.CostUsd)) {
                passCostUsd += Math.max(0, actionOutcome.CostUsd);
            }
            if (typeof actionOutcome.TokensUsed === 'number' && Number.isFinite(actionOutcome.TokensUsed)) {
                passTokensUsed += Math.max(0, actionOutcome.TokensUsed);
            }
            if (actionOutcome.IsOutputTainted) {
                stepEnvelope = WithInputTaint(stepEnvelope, true);
                onIterationTainted?.();
            }

            if (!actionOutcome.Success) {
                const errMsg = actionOutcome.ErrorMessage || `Loop step "${stepKey}" (${step.name}) failed`;
                iterationTrace.push({
                    index,
                    payloadAtStart: budget.Take(stepInputsTrace),
                    payloadAtEnd: budget.Take({ steps: stepsOutputs }),
                    actionLogID: lastActionLogID,
                    success: false,
                    errorMessage: errMsg,
                });
                return { Success: false, ErrorMessage: errMsg, ActionLogID: lastActionLogID, CostUsd: passCostUsd, TokensUsed: passTokensUsed };
            }

            const stepOutput: Record<string, unknown> =
                actionOutcome.Output && typeof actionOutcome.Output === 'object' && !Array.isArray(actionOutcome.Output)
                    ? (actionOutcome.Output as Record<string, unknown>)
                    : {};
            stepsOutputs[stepKey] = stepOutput;
            if (stepKey !== `step_${stepIdx}`) {
                stepsOutputs[`step_${stepIdx}`] ??= stepOutput;
            }
            lastStepOutput = stepOutput;

            const trimmedMapping = step.outputMapping?.trim();
            if (trimmedMapping) {
                workingPayload = this.foldIterationOutput(task, workingPayload, stepOutput, trimmedMapping);
                executedFolds.push({ Output: stepOutput, Mapping: trimmedMapping });
            }
        }

        if (deferLivePayloadFold) {
            deferredFoldsByIndex.set(index, executedFolds);
        } else if (executedFolds.length > 0) {
            let updatedLive = getLivePayload();
            for (const fold of executedFolds) {
                updatedLive = this.foldIterationOutput(task, updatedLive, fold.Output, fold.Mapping);
            }
            setLivePayload(updatedLive);
        }

        const combinedOutput: Record<string, unknown> = {
            ...(lastStepOutput ?? {}),
            steps: stepsOutputs,
        };
        iterationTrace.push({
            index,
            payloadAtStart: budget.Take(stepInputsTrace),
            payloadAtEnd: budget.Take(combinedOutput),
            actionLogID: lastActionLogID,
            success: true,
        });
        return {
            Success: true,
            Output: combinedOutput,
            ActionLogID: lastActionLogID,
            CostUsd: passCostUsd,
            TokensUsed: passTokensUsed,
        };
    }

    /**
     * Folds one pass's result into the loop's running payload.
     *
     * **With a body mapping**, the pass's declared outputs are filed where the author said to put
     * them — including `name[]`, which appends, so a ForEach can collect one entry per item. That is
     * the whole point of a loop over a collection, and it is only expressible per pass.
     *
     * **Without one**, the raw result is deep-merged, which is the pre-existing behaviour and the
     * right default for a `While` that converges on a value: each pass refines what the condition
     * reads. It is the wrong default for a ForEach that collects — hence the mapping.
     *
     * An unmapped output is reported per pass rather than swallowed, for the same reason
     * {@link applyStepOutputMapping} reports it: a mapping that names something the body never
     * returned means the pass did work that went nowhere, while everything reports success.
     */
    private foldIterationOutput(
        task: MJTaskEntity,
        livePayload: Record<string, unknown>,
        output: unknown,
        bodyOutputMapping: string | undefined,
    ): Record<string, unknown> {
        if (!output || typeof output !== 'object' || Array.isArray(output)) return livePayload;
        const source = output as Record<string, unknown>;

        if (!bodyOutputMapping) return DeepMergePayload(livePayload, source);

        // Applied ONTO a deep copy of the running payload, not into a fresh object: `name[]` appends,
        // and appending is meaningless without the list already there. The copy is deep because the
        // trace has already recorded earlier passes' payloads — mutating a shared nested array would
        // retroactively rewrite what those passes are recorded as having seen.
        const { updates, errors, unmapped } = ApplyOutputMapping(source, bodyOutputMapping, structuredClone(livePayload));
        for (const e of errors) LogError(`[TaskGraphDispatcher] Task ${task.ID} loop body: ${e}`);
        if (unmapped?.length) {
            LogError(
                `[TaskGraphDispatcher] '${task.Name}' loop body mapped output(s) it did not return: ` +
                `${unmapped.join(', ')}. The pass returned: ${Object.keys(source).join(', ') || '(nothing)'}. ` +
                `Those payload values were NOT written, so anything downstream reading them sees nothing.`,
            );
        }
        // `updates` IS the copy that was applied onto, so it is already the complete next payload.
        return updates;
    }

    /**
     * Runs an Agent step, telling the runner where in the graph it sits.
     *
     * Depth and provenance are read together because they come from the same row: the graph's parent
     * task knows both how many continuation hops led here and which run submitted it.
     */
    private async runAgentNode(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        effectiveInput: unknown,
        dependencyOutputs: Map<string, unknown>,
        onProgress?: TaskRunProgressCallback,
        resolvedContext?: GraphContext,
        securityEnvelope?: TaskSecurityEnvelope,
    ): Promise<TaskBodyOutcome> {
        const context = resolvedContext ?? await this.graphContext(provider, task);
        const presetName = (task.ConfigurationObject as TaskStepConfiguration | null)?.agent?.presetName?.trim() || undefined;
        const graphID = task.ParentID ?? task.ID;
        let workflowBudget = this.governance?.GetWorkflowBudgetContext(graphID, null);
        const settings = this.parseConfiguration(task);
        const maxCost = settings?.policy?.maxCostUsd;
        if (maxCost !== undefined) {
            const remaining = Math.min(maxCost - (settings?.runtime?.governanceCostUsd ?? 0),
                workflowBudget?.RemainingCostUsd ?? maxCost);
            if (remaining <= 0) return { Success: false, ResultCode: 'TASK_COST_EXCEEDED', ErrorMessage: 'Step cost budget exhausted.' };
            const cumulative = workflowBudget?.CumulativeCostUsd ?? 0;
            workflowBudget = {
                ParentTaskID: graphID, WorkflowStartedAtMs: Date.now(), ...workflowBudget, CumulativeCostUsd: cumulative,
                WorkflowMaxCostUsd: cumulative + remaining, RemainingCostUsd: remaining,
            };
        }
        const result = await this.agentRunner.RunAgentForTask({
            TaskID: task.ID,
            AgentID: task.AgentID!,
            InputPayload: effectiveInput,
            DependencyOutputs: dependencyOutputs,
            ContinuationDepth: context.Depth,
            SubmittingAgentRunID: context.SubmittingAgentRunID,
            ...(context.ParentAgentHierarchy ? { ParentAgentHierarchy: context.ParentAgentHierarchy } : {}),
            ...(presetName ? { ConfigurationPresetName: presetName } : {}),
            ...(workflowBudget ? { WorkflowBudget: workflowBudget } : {}),
            Provider: provider,
            ContextUser: context.ExecutionUser,
            OnProgress: onProgress,
            ...(securityEnvelope ? { SecurityEnvelope: securityEnvelope } : {}),
        });
        if (result.LimitExceeded && this.governance && !(maxCost !== undefined && result.LimitExceeded.Dimension === 'CostUsd')) {
            this.governance.RecordLimitExceededBreach(graphID, null, result.LimitExceeded);
        }
        return result;
    }

    /**
     * Runs a Decision step: ONE call that answers every question the node asks, about one state.
     *
     * The answers land in the step's output under `decisions.<tempId>`, where later steps can read
     * them, and the edges that route on them read the same answers from this row (see
     * `ResolveGraphDecisions`). A call that fails writes no answers and fails the step: under
     * `'block'` its dependents block, and under `'edges'` every condition that reads it holds. It
     * never reads as `false`.
     *
     * **A retry asks only what the step is holding.** A step retried from `Complete` keeps the usable
     * answers it already gave (`KeptDecisionAnswers`), because the graph has already acted on them,
     * and the call asks only the rest. If that call fails, or cannot be made, the step stays
     * `Complete` with the same usable answers, and the questions it asked again hold with the reason.
     */
    private async runDecisionNode(
        task: MJTaskEntity,
        provider: IMetadataProvider,
        payload: Record<string, unknown>,
        context: GraphContext,
        onProgress?: TaskRunProgressCallback,
    ): Promise<TaskBodyOutcome> {
        const config = ReadDecisionStepConfiguration(task.Configuration);
        if (!config) return this.decisionNotAsked(task, payload, 'it has no decision settings, so there is nothing to ask');
        const kept = KeptDecisionAnswers(task);
        const toAsk = QuestionsToAsk(config.questions, kept);
        const notAsked = (reason: string) => this.decisionNotAsked(task, payload, reason, { config, kept });
        if (!task.PromptID) return notAsked('it has no decision prompt to run on');
        const state = ResolveDecisionState(config.state, payload);
        if ('ErrorMessage' in state) return notAsked(state.ErrorMessage);
        // Checked before the call, not after: a step that cannot write its answers without destroying
        // data should not pay for the answers first.
        const conflict = DecisionsPayloadConflict(payload);
        if (conflict) return notAsked(conflict);

        if ('Refusal' in context.Security) {
            return this.refusedNode(task, context.Security.Refusal);
        }
        const startedAt = new Date();
        const result = await this.decisionRunner.RunDecisionForTask({
            TaskID: task.ID,
            PromptID: task.PromptID,
            State: state.State,
            Questions: toAsk,
            Provider: provider,
            ContextUser: context.ExecutionUser,
            OnProgress: onProgress,
        });
        await this.logDecisionStep(provider, task, config, toAsk, state.State, result, startedAt, context);

        if (!result.Success || !result.Answers) {
            const message = result.ErrorMessage || `Decision "${task.Name}" returned no answers.`;
            if (Object.keys(kept).length > 0) return this.decisionStillHolding(task, config, kept, message, result.PromptRunID, result.CostUsd, result.TokensUsed);
            return {
                Success: false,
                AgentRunID: null,
                ErrorMessage: message,
                // The payload passes through WITHOUT answers, so nothing downstream can mistake a
                // failed decision for one that answered.
                Output: payload,
                // A failed call can still have cost tokens; the rollup reaches it through this.
                PromptRunID: result.PromptRunID,
                CostUsd: result.CostUsd,
                TokensUsed: result.TokensUsed,
            };
        }
        // A kept answer is never replaced, whatever the call returned for its question.
        const answers = { ...result.Answers, ...kept };
        return {
            Success: true,
            AgentRunID: null,
            // Only the answers a condition may act on; each other one is replaced by why it is held.
            Output: BuildDecisionStepOutput(payload, config.nodeId, DecisionStepOutputAnswers(task.Name, config.questions, answers)),
            PromptRunID: result.PromptRunID,
            CostUsd: result.CostUsd,
            TokensUsed: result.TokensUsed,
        };
    }

    /**
     * A Decision step that could not be asked — failed with the reason, its input passed through.
     * A retried step with answers to keep stays `Complete` and holds instead (see `runDecisionNode`).
     */
    private decisionNotAsked(
        task: MJTaskEntity,
        payload: Record<string, unknown>,
        reason: string,
        retry?: { config: TaskDecisionStepConfiguration; kept: Record<string, TaskGraphDecisionAnswer> },
    ): TaskBodyOutcome {
        if (retry && Object.keys(retry.kept).length > 0) return this.decisionStillHolding(task, retry.config, retry.kept, reason);
        return { Success: false, AgentRunID: null, ErrorMessage: `Decision "${task.Name}" was not asked: ${reason}.`, Output: payload };
    }

    /**
     * A retried Decision step that could not answer again. It keeps its usable answers and stays
     * `Complete`, and each question it asked again holds with `reason`, so it can be retried again.
     */
    private decisionStillHolding(
        task: MJTaskEntity,
        config: TaskDecisionStepConfiguration,
        kept: Record<string, TaskGraphDecisionAnswer>,
        reason: string,
        promptRunID?: string,
        costUsd?: number,
        tokensUsed?: number,
    ): TaskBodyOutcome {
        LogError(
            `[TaskGraphDispatcher] Decision "${task.Name}" (${task.ID}) was retried and could not answer again: ${reason}. ` +
            'It keeps the answers it already gave and still holds the rest; retry it again.',
        );
        return {
            Success: true,
            AgentRunID: null,
            Output: StillHoldingDecisionOutput(task.OutputPayload, task.Name, config.nodeId, config.questions, kept, reason),
            PromptRunID: promptRunID,
            ...(costUsd !== undefined ? { CostUsd: costUsd } : {}),
            ...(tokensUsed !== undefined ? { TokensUsed: tokensUsed } : {}),
        };
    }

    /**
     * Records a Decision step's call on the agent run that submitted the graph, as an
     * `AIAgentRunStep` with `StepType 'Decision'`.
     *
     * **`'Decision'` means exactly one typed decision call**: a fixed set of Likelihood, Choice or
     * Score questions answered about one state. `TargetID` is the decision prompt, `TargetLogID` the
     * call's `MJ: AI Prompt Runs` row, `InputData` the state and the questions asked, and
     * `OutputData` the answers. Some older writers use the value loosely for bookkeeping; this is the
     * meaning new code writes (see `TaskGraphNodeConfigMap['Decision']`). A retry asks only the
     * questions the step was holding, so its step lists only those.
     *
     * A graph no run submitted — a schedule, MCP, a person — has no run to log on; the call is still
     * recorded in its prompt run, which the task points at. Observability only: a failure to log is
     * reported, and the decision stands.
     */
    private async logDecisionStep(
        provider: IMetadataProvider,
        task: MJTaskEntity,
        config: TaskDecisionStepConfiguration,
        asked: TaskDecisionStepConfiguration['questions'],
        state: string | Record<string, unknown>,
        result: TaskDecisionRunResult,
        startedAt: Date,
        resolvedContext?: GraphContext,
    ): Promise<void> {
        try {
            const { SubmittingAgentRunID: agentRunID } = resolvedContext ?? await this.graphContext(provider, task);
            if (!agentRunID) return;

            // The number is read and the step saved as one unit per run, so two Decision steps
            // logging on the same run cannot take the same number.
            await this.oneRunStepLogAtATime(agentRunID, async () => {
                const step = await provider.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', this.contextUser);
                step.NewRecord();
                InitAgentRunStep(step, {
                    AgentRunID: agentRunID,
                    StepNumber: await this.nextRunStepNumber(provider, agentRunID),
                    StepType: 'Decision',
                    StepName: `Decision: ${task.Name}`,
                    TargetID: task.PromptID,
                    InputData: JSON.stringify({ taskID: task.ID, decision: config.nodeId, state, questions: asked }),
                });
                step.StartedAt = startedAt;
                FinalizeAgentRunStep(step, {
                    success: result.Success,
                    errorMessage: result.ErrorMessage,
                    targetLogID: result.PromptRunID,
                    outputData: { answers: result.Answers ?? {} },
                });
                if (!(await step.Save())) {
                    LogError(`[TaskGraphDispatcher] Could not log the Decision step for task ${task.ID}: ${step.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            });
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not log the Decision step for task ${task.ID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Runs `write` after every earlier run-step log for the same agent run has finished, on this
     * instance. A failed write does not hold up the next one; its error still reaches the caller.
     */
    private async oneRunStepLogAtATime(agentRunID: string, write: () => Promise<void>): Promise<void> {
        const key = agentRunID.toLowerCase();
        const current = (this.runStepLogs.get(key) ?? Promise.resolve()).then(write);
        const settled = current.catch(() => undefined);
        this.runStepLogs.set(key, settled);
        try {
            await current;
        } finally {
            if (this.runStepLogs.get(key) === settled) this.runStepLogs.delete(key);
        }
    }

    /** One past a run's highest step number, so a step logged from here sorts after the run's own. */
    private async nextRunStepNumber(provider: IMetadataProvider, agentRunID: string): Promise<number> {
        const result = await RunView.FromMetadataProvider(provider).RunView<{ StepNumber: number }>(
            {
                EntityName: 'MJ: AI Agent Run Steps',
                ExtraFilter: `AgentRunID='${agentRunID}'`,
                Fields: ['StepNumber'],
                OrderBy: 'StepNumber DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            this.contextUser,
        );
        return (result.Success ? result.Results?.[0]?.StepNumber ?? 0 : 0) + 1;
    }

    /**
     * Leaves exactly one open request standing for a task, withdrawing any others.
     *
     * The oldest wins — it is the one whose notification the assignee most likely already saw.
     *
     * **Called from every path that reads a task's open requests**, not only from the raise. That is
     * deliberate and it is the half R3-5 first got wrong: a task is notified exactly once, and
     * `notifyHumanTaskReady` returns at the marker forever after, so a duplicate minted after that
     * pass — by an instance that crashed between its insert and its de-dup, or by any build older
     * than this one — was never looked at again by the only code that could have collapsed it. The
     * waiting-task sweep is what actually reaches those.
     *
     * @param open the task's open requests, oldest first
     * @param keepIfSole the row this caller is responsible for, named only for the log
     */
    private async withdrawDuplicateRequests(
        provider: IMetadataProvider,
        taskID: string,
        open: readonly MJAIAgentRequestEntity[],
        keepIfSole: string,
    ): Promise<void> {
        if (open.length <= 1) return;
        try {
            LogStatus(
                `[TaskGraphDispatcher] Task ${taskID} had ${open.length} open requests — keeping the ` +
                `oldest (${open[0].ID}${UUIDsEqual(open[0].ID, keepIfSole) ? ', this instance\'s' : ''}) and withdrawing the rest.`,
            );
            for (const duplicate of open.slice(1)) {
                duplicate.Status = 'Canceled';
                duplicate.Comments = 'A duplicate request for the same step; the earlier one stands.';
                if (!(await duplicate.Save())) {
                    LogError(
                        `[TaskGraphDispatcher] Could not withdraw duplicate request ${duplicate.ID}: ` +
                        `${duplicate.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not de-duplicate requests for task ${taskID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Closes the still-open asks raised for tasks that will never be answered.
     *
     * `Canceled` rather than `Expired`: nobody ran out of time, the ask was withdrawn — and the two
     * mean different things downstream, since an expired human step is treated as a FAILURE that a
     * give-up edge can route around, which would be a lie about a step the workflow decided it no
     * longer needed.
     *
     * Failures are logged and never propagated. The graph's outcome is already decided; refusing to
     * finish over an inbox row would trade a stale notification for a stalled workflow.
     */
    private async withdrawOpenRequests(
        provider: IMetadataProvider,
        taskIDs: readonly string[],
        reason: string,
    ): Promise<void> {
        if (taskIDs.length === 0) return;
        try {
            const idList = taskIDs.map((id) => `'${id}'`).join(',');
            const open = await RunView.FromMetadataProvider(provider).RunView<MJAIAgentRequestEntity>(
                {
                    EntityName: 'MJ: AI Agent Requests',
                    ExtraFilter: `Status='Requested' AND OriginatingTaskID IN (${idList})`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                this.contextUser,
            );
            if (!open.Success) {
                LogError(`[TaskGraphDispatcher] Could not read open requests to withdraw: ${open.ErrorMessage}`);
                return;
            }
            for (const request of open.Results ?? []) {
                request.Status = 'Canceled';
                request.Comments = reason;
                if (!(await request.Save())) {
                    LogError(
                        `[TaskGraphDispatcher] Could not withdraw request ${request.ID}: ` +
                        `${request.LatestResult?.CompleteMessage ?? 'unknown error'}. It will keep showing ` +
                        `in someone's inbox for a step that will never run.`,
                    );
                }
            }
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not withdraw open requests: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Says once, per graph, that this instance settled work it cannot announce.
     *
     * Once because the sweep re-offers the graph every poll for the rest of its window, and a line
     * per poll would bury the thing it is trying to report — which is a DEPLOYMENT fact, not a graph
     * fact: if no instance anywhere carries a deliverer, these settlements never reach anyone.
     */
    private reportUndeliverableOnce(parentID: string): void {
        if (this.reportedUndeliverable.Has(parentID)) return;
        this.reportedUndeliverable.Add(parentID);
        LogStatus(
            `[TaskGraphDispatcher] Graph ${parentID} has settled but this instance has no continuation ` +
            `deliverer, so it is leaving the announcement to a peer that has one. If no instance in ` +
            `this deployment can deliver, the settlement will never be announced.`,
        );
    }

    /**
     * Keeps a graph in this instance's sweep regardless of what its row timestamp says.
     *
     * Bounded, and the bound is about noise rather than surrender: past the cap the graph has failed
     * on every attempt for minutes, so another identical attempt will not fix it, and continuing
     * costs a full graph load per poll forever. It is reported once and left to the startup sweep.
     */
    private keepRetryingSettlement(parentID: string): void {
        const maxSettlementRetryPasses = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxSettlementRetryPasses;
        const passes = (this.retryingSettlement.get(parentID) ?? 0) + 1;
        if (passes > maxSettlementRetryPasses) {
            this.retryingSettlement.delete(parentID);
            LogError(
                `[TaskGraphDispatcher] Graph ${parentID} has failed to settle on ${maxSettlementRetryPasses} ` +
                `consecutive passes; this instance will stop re-queueing it. Its submitting run may be ` +
                `left Paused. A restart's startup sweep will try again.`,
            );
            return;
        }
        this.retryingSettlement.set(parentID, passes);
    }

    /**
     * Loads a graph's parent `MJ: Tasks` row once and caches its owner and debug state when present.
     */
    private async loadParentTask(
        provider: IMetadataProvider,
        parentTaskID: string,
    ): Promise<MJTaskEntity | null> {
        try {
            const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (await parent.Load(parentTaskID)) {
                const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
                const owner = meta.submittedByUserID ?? parent.UserID ?? null;
                this.ownerByParentID?.set(parentTaskID, owner);
                if (!this.debugStateByGraph?.has(parentTaskID)) {
                    this.debugStateByGraph?.set(parentTaskID, ParseTaskGraphDebugState(parent.InputPayload));
                }
                return parent;
            }
            LogError(`[TaskGraphDispatcher] Parent task ${parentTaskID} could not be loaded; using default graph metadata (no invocation data/context).`);
        } catch (e) {
            // Safe defaults still apply — but say so: a missing invocation turns every `data.*` mapping literal.
            LogError(`[TaskGraphDispatcher] Reading parent task ${parentTaskID} failed; using default graph metadata: ${e instanceof Error ? e.message : String(e)}`);
        }
        return null;
    }

    /**
     * A graph's durable metadata bag, for the questions a pass asks of it.
     *
     * Defaults on any failure to read it, and the defaults are the safe directions: `'block'` means
     * a failed step decides nothing, so a graph whose metadata we cannot read stalls visibly instead
     * of resolving forks on the say-so of a failure; and no early-finish declaration means nothing
     * is removed from the claim filter on the strength of a read that did not work.
     */
    private async readParentMetadataFor(
        provider: IMetadataProvider,
        parentTaskID: string,
    ): Promise<TaskGraphParentMetadata> {
        const parent = await this.loadParentTask(provider, parentTaskID);
        return parent ? ParseTaskGraphParentMetadata(parent.InputPayload) : ParseTaskGraphParentMetadata(null);
    }

    /**
     * Whether the submitting run is in a state where this pass's writes to it will mean anything.
     *
     * **Read-only on purpose.** The settled branch's write order — layout, frame, cost, lifecycle,
     * delivery — is load-bearing and documented at each step; this asks the question those writes
     * depend on without joining them. What it prevents is a pass that goes through the motions and
     * then claims the delivery marker, making itself the last pass ever to look at the graph.
     *
     * Three answers, and the middle one is the bug:
     *
     *  - **no run** — a scheduled or remote-triggered graph has nobody waiting. Proceed.
     *  - **still `Running`** — `finalizeAgentRun` has not parked it yet. The graph beat its own
     *    submitter to the finish line, which is ordinary for a fast graph and lasts milliseconds.
     *    Defer: one poll later the run is parked and everything lands.
     *  - **anything else** — `Paused` (settle it), or already `Completed`/`Failed`/`Cancelled` for
     *    its own reasons (leave it; the lifecycle write's own guard declines). Proceed.
     *
     * **The deferral is bounded**, because "not parked yet" and "the submitting process died before
     * it could park" look identical from here. Waiting forever on the second would lose the outcome
     * of work that actually completed — strictly worse than announcing it late — so past the grace
     * period this proceeds and says why. The run itself stays `Running`, which is visibly wrong and
     * belongs to whatever reconciles abandoned runs, not to the graph that finished correctly.
     */
    private async submittingRunReadiness(
        provider: IMetadataProvider,
        parent: MJTaskEntity,
    ): Promise<SubmittingRunReadiness> {
        const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
        if (!meta.submittedByAgentRunID) return { Verdict: 'ready', SubmitterCancelled: false };

        try {
            const run = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
            if (!(await run.Load(meta.submittedByAgentRunID))) {
                // Transient, most likely. Deferring costs a poll; proceeding costs the marker.
                LogError(`[TaskGraphDispatcher] Could not read run ${meta.submittedByAgentRunID} to check whether graph ${parent.ID} may settle it; retrying next pass.`);
                return { Verdict: 'defer', SubmitterCancelled: false };
            }
            // A CANCELLED SUBMITTER HAS NOBODY WAITING (R2-9). Settlement still runs — the graph's
            // own bookkeeping is owed either way — but announcing it would message a conversation
            // about a workflow the user stopped, and for `reinvoke` would start a fresh billed turn
            // for the agent they cancelled.
            let cancelled = run.Status === 'Cancelled';
            const settledFor = parent.CompletedAt ? Date.now() - parent.CompletedAt.getTime() : 0;
            if (!IsSubmittingRunReady(run.Status, settledFor)) {
                // Still `Running` and inside the grace: `finalizeAgentRun` has not parked it yet.
                // Defer the whole run-half so nothing claims the marker — see the call site.
                return { Verdict: 'defer', SubmitterCancelled: cancelled };
            }

            if (run.Status === 'Running') {
                // Ready DESPITE being unparked means the grace has expired: the submitting process
                // most likely died before it could park. Proceeding loses nothing that is still
                // recoverable and stops a dead submitter holding a finished workflow's outcome.
                LogError(
                    `[TaskGraphDispatcher] Run ${run.ID} has been Running for ${Math.round(settledFor / 1000)}s ` +
                    `since graph ${parent.ID} settled — it never parked, so its submitting process most ` +
                    `likely died. Settling and delivering the graph anyway; the run needs separate attention.`,
                );
            }

            // When a sub-agent submitted the graph on behalf of a parent run, check that any
            // ancestor runs in the ParentRunID chain have also parked before settling.
            let currentParentRunID = run.ParentRunID;
            const visitedReadinessIDs = new Set<string>([(run.ID || meta.submittedByAgentRunID).toLowerCase()]);
            while (currentParentRunID && !visitedReadinessIDs.has(currentParentRunID.toLowerCase()) && visitedReadinessIDs.size < 10) {
                visitedReadinessIDs.add(currentParentRunID.toLowerCase());
                const ancestorRun = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
                if (!(await ancestorRun.Load(currentParentRunID))) {
                    break;
                }
                if (ancestorRun.Status === 'Cancelled') {
                    cancelled = true;
                }
                if (!IsSubmittingRunReady(ancestorRun.Status, settledFor)) {
                    return { Verdict: 'defer', SubmitterCancelled: cancelled };
                }
                currentParentRunID = ancestorRun.ParentRunID;
            }

            return { Verdict: 'ready', SubmitterCancelled: cancelled };
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not check the run waiting on graph ${parent.ID}: ${e instanceof Error ? e.message : String(e)}`);
            return { Verdict: 'defer', SubmitterCancelled: false };
        }
    }

    /**
     * Completes the agent run that parked on this graph.
     *
     * **This is the other half of submit-and-detach.** A run that dispatches a graph does not
     * complete at submission — it ends `Paused`, because reporting `Completed` above a workflow
     * where nothing has happened yet is a claim the row cannot support. The run's lifecycle is
     * finished HERE, when the graph it was waiting on actually settles, which is the first moment
     * the answer exists.
     *
     * Doing it from the dispatcher rather than by awaiting in the agent is what keeps the properties
     * that made detach right in the first place: a graph containing a human approval can park for
     * days without holding a conversation turn open, and a graph reclaimed by another instance after
     * a crash still settles its submitting run, because the settling happens wherever the graph
     * finishes rather than wherever it started.
     *
     * **Only a parked run is touched.** A run that is already `Completed`, `Failed` or `Cancelled`
     * reached that state for its own reasons — a second graph settling later, a run the user
     * cancelled, a run that failed after submitting — and overwriting it would rewrite history from
     * the outside. The `Paused` predicate is the whole guard.
     *
     * @param graphStatus the parent rollup's status: what the workflow as a whole did
     */
    private async settleSubmittingRun(
        provider: IMetadataProvider,
        parent: MJTaskEntity,
        graphStatus: TaskGraphNodeStatus,
    ): Promise<'done' | 'defer'> {
        const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
        if (!meta.submittedByAgentRunID) return 'done'; // a scheduled or remote-triggered graph has nobody waiting

        try {
            const run = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
            if (!(await run.Load(meta.submittedByAgentRunID))) {
                LogError(`[TaskGraphDispatcher] Could not load run ${meta.submittedByAgentRunID} to settle it against graph ${parent.ID}.`);
                return 'defer';
            }

            const succeeded = graphStatus === 'Complete';
            const failureMessage = succeeded ? null : `The workflow "${parent.Name}" ended ${graphStatus}.`;

            if (run.Status === 'Paused') {
                // COLUMN-SCOPED AND GUARDED ON `Paused` (C4), for the same reason every parent write has
                // been since Round 1: a full-row save carries a stale snapshot of a row another instance
                // may have moved, and the predicate makes the transition once-only rather than
                // last-write-wins.
                const settled = await this.claims.TrySettleRun(
                    provider, run.ID, succeeded,
                    failureMessage,
                    this.contextUser,
                );
                if (!settled) {
                    LogError(
                        `[TaskGraphDispatcher] Could not settle run ${run.ID} against graph ${parent.ID}; ` +
                        `it is no longer Paused or the write did not land. Retrying next pass.`,
                    );
                    return 'defer';
                }
                LogStatus(
                    `[TaskGraphDispatcher] Run ${run.ID} settled ${succeeded ? 'Completed' : 'Failed'} — ` +
                    `workflow "${parent.Name}" ended ${graphStatus}.`,
                );
            }

            // When a sub-agent (e.g. Workflow Planner) submitted the graph on behalf of a parent
            // conversation agent (e.g. Sage), BaseAgent parks the parent run as `Paused` as well.
            // Walk up `ParentRunID` and settle any ancestor runs parked in `Paused`.
            let currentParentRunID = run.ParentRunID;
            const visitedSettleIDs = new Set<string>([(run.ID || meta.submittedByAgentRunID).toLowerCase()]);
            while (currentParentRunID && !visitedSettleIDs.has(currentParentRunID.toLowerCase()) && visitedSettleIDs.size < 10) {
                visitedSettleIDs.add(currentParentRunID.toLowerCase());
                const ancestorRun = await provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', this.contextUser);
                if (!(await ancestorRun.Load(currentParentRunID))) {
                    break;
                }
                if (ancestorRun.Status === 'Paused') {
                    const ancestorSettled = await this.claims.TrySettleRun(
                        provider, ancestorRun.ID, succeeded,
                        failureMessage,
                        this.contextUser,
                    );
                    if (ancestorSettled) {
                        LogStatus(
                            `[TaskGraphDispatcher] Ancestor run ${ancestorRun.ID} settled ${succeeded ? 'Completed' : 'Failed'} — ` +
                            `workflow "${parent.Name}" ended ${graphStatus}.`,
                        );
                    }
                }
                currentParentRunID = ancestorRun.ParentRunID;
            }

            return 'done';
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not settle the run waiting on graph ${parent.ID}: ${e instanceof Error ? e.message : String(e)}`);
            return 'defer';
        }
    }

    /**
     * Gives every step that lacks one a position, once the graph has finished.
     *
     * **Why the run stores geometry at all.** A `TaskGraphSpec` is a logical structure with no
     * layout field, so a graph an agent emitted has no opinion about where its boxes go. Every
     * viewer was therefore laying it out for itself at render time — and a viewer that failed to
     * (because the canvas measures nodes it has not drawn yet) fell back to every node at the
     * origin, piled on one another, with the zoom-to-fit that follows fitting a one-node bounding
     * box. Settling it once, server-side, means the agent-run canvas, the Workflows runs tab and
     * anything built later all draw the same picture, and none of them has to compute it.
     *
     * **An authored position is never overwritten.** A workflow compiled from a Flow agent carries
     * the arrangement someone dragged into place; replacing it with an algorithm's guess would
     * discard a deliberate act. Only steps with no geometry get one, so a partially-arranged graph
     * keeps what it has.
     *
     * Failure here is logged and swallowed: this is presentation. A graph whose work completed must
     * not be reported as failed because its picture could not be saved.
     */
    private async persistComputedLayout(graph: GraphState): Promise<void> {
        try {
            const needsLayout = [...graph.entityById.values()].filter(
                (t) => !this.parseConfiguration(t)?.layout,
            );
            if (needsLayout.length === 0) return;

            // Laid out over the WHOLE graph, not just the nodes missing geometry: position depends on
            // where a node sits in the topology, and a layout computed over a subset would place its
            // nodes as though the rest of the workflow did not exist.
            const edges: GraphLayoutEdge[] = graph.edges.map((e) => ({ From: e.dependsOnTaskId, To: e.taskId }));
            const positions = LayoutGraphNodes([...graph.entityById.keys()], edges, { Direction: 'LR' });

            const tasksToSave: MJTaskEntity[] = [];
            for (const task of needsLayout) {
                const position = positions.get(task.ID);
                if (!position) continue;
                const existing = this.parseConfiguration(task);
                const merged: MJTaskEntity_ITaskStepConfiguration = {
                    ...existing,
                    layout: { x: position.X, y: position.Y },
                };
                task.Configuration = JSON.stringify(merged);
                tasksToSave.push(task);
            }

            // In the dispatcher's scope: these in-memory rows can carry a status a guarded skip already wrote, and a
            // workflow step's status is the dispatcher's (`MJTaskEntityServer`).
            await Promise.all(
                tasksToSave.map(async (task) => {
                    if (!(await this.saveWithRuntimeAuthority(task))) {
                        LogError(`[TaskGraphDispatcher] Could not save computed layout for ${task.ID}: ${task.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }),
            );
        } catch (e) {
            LogError(`[TaskGraphDispatcher] Could not compute a layout for the settled graph: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * The earliest moment any step in the graph began, or null when none has.
     *
     * Null is a real answer — a graph whose tasks are all still Pending has not started — and is
     * deliberately not collapsed to "now", which would date the graph from whenever this pass
     * happened to run.
     */
    private earliestStart(entityById: Map<string, MJTaskEntity>): Date | null {
        let earliest: Date | null = null;
        for (const entity of entityById.values()) {
            if (!entity.StartedAt) continue;
            if (earliest === null || entity.StartedAt < earliest) earliest = entity.StartedAt;
        }
        return earliest;
    }

    /**
     * The step's Configuration with this run's artefacts folded in, or `undefined` to leave it be.
     *
     * **Merged into the authored bag, never written over it.** The Configuration column holds the
     * step's definition — its loop body, its mappings, its policy, the position someone dragged it
     * to. Writing a fresh object containing only `runtime` would erase all of that the first time a
     * prompt step completed, which is the kind of loss that surfaces much later as a workflow that
     * mysteriously stopped mapping its output.
     *
     * Returns `undefined` when there is nothing to record, so the guarded write omits the column
     * rather than rewriting it with what it already held.
     */
    private async persistPausedLoopTask(
        provider: IMetadataProvider,
        taskID: string,
        result: TaskBodyOutcome,
        claimGuard?: ClaimTransitionGuard,
    ): Promise<void> {
        if (claimGuard && !claimGuard.IsStillAuthorized()) {
            LogError(`[TaskGraphDispatcher] Claim lost or generation retired before pausing loop task ${taskID}; skipping cursor persistence.`);
            return;
        }
        const initialTask = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
        if (!(await initialTask.Load(taskID))) {
            LogError(`[TaskGraphDispatcher] Could not reload paused loop task ${taskID} to persist cursor.`);
            return;
        }
        if (initialTask.Status !== 'In Progress' || initialTask.ClaimedBy !== this.config.InstanceID) {
            LogError(`[TaskGraphDispatcher] Lost ownership on paused loop task ${taskID}; skipping cursor persistence.`);
            return;
        }
        const graphID = initialTask.ParentID ?? taskID;
        // Lease heartbeat stays LIVE throughout this async accounting call (H4).
        const metrics = await this.governance.ResolveOrRecoverNodeSettlementMetrics(
            provider,
            graphID,
            null,
            this.contextUser,
            {
                CostUsd: result.CostUsd,
                TokensUsed: result.TokensUsed,
                AgentRunID: result.AgentRunID ?? initialTask.AgentRunID ?? null,
                PromptRunID: result.PromptRunID ?? null,
                Iterations: result.Iterations,
                Configuration: initialTask.Configuration,
            },
        );
        // Stop and drain lease renewal IMMEDIATELY before the guarded Pending transition, then
        // verify generation + claim ownership atomically before saving (H4).
        if (claimGuard) {
            await claimGuard.StopAndDrainHeartbeat();
            if (!claimGuard.IsStillAuthorized()) {
                LogError(`[TaskGraphDispatcher] Claim lost or generation retired during pause accounting for ${taskID}; skipping cursor persistence.`);
                return;
            }
        }

        const commitPausedTransition = async (): Promise<void> => {
            // Acquires a row-level lock on Task inside the transaction and atomically proves
            // Status = 'In Progress' AND ClaimedBy = this.config.InstanceID before saving.
            // Throws on transient SQL error so RunInEntityTransaction rolls back cleanly.
            if (!(await this.verifyClaimOwnershipInTx(provider, taskID, 'paused loop transition'))) {
                LogError(`[TaskGraphDispatcher] Lost atomic claim guard while pausing loop task ${taskID}; skipping cursor persistence.`);
                return;
            }
            const freshTask = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', this.contextUser);
            if (!(await freshTask.Load(taskID))) {
                LogError(`[TaskGraphDispatcher] Could not reload paused loop task ${taskID} inside guarded pause transition.`);
                return;
            }
            if ((claimGuard && !claimGuard.IsStillAuthorized()) || freshTask.Status !== 'In Progress' || freshTask.ClaimedBy !== this.config.InstanceID) {
                LogError(`[TaskGraphDispatcher] Lost ownership on paused loop task ${taskID} after accounting; skipping cursor persistence.`);
                return;
            }
            const existingPausedConfig = this.parseConfiguration(freshTask) as TaskStepConfiguration | undefined;
            const priorAttempts = Array.isArray(existingPausedConfig?.runtime?.attempts)
                ? existingPausedConfig.runtime.attempts
                : [];
            const priorCostUsd = priorAttempts.reduce((sum, a) => sum + Math.max(0, a.costUsd), 0);
            const priorTokensUsed = priorAttempts.reduce((sum, a) => sum + Math.max(0, a.tokensUsed), 0);
            const priorEvents: BudgetCostEvent[] = [];
            for (const att of priorAttempts) {
                if (att.costEvents && att.costEvents.length > 0) {
                    priorEvents.push(...att.costEvents);
                } else if (att.costUsd > 0 && Number.isFinite(att.recordedAtMs)) {
                    priorEvents.push({ TimestampMs: att.recordedAtMs, CostUsd: att.costUsd });
                }
            }
            const combinedLoopCostUsd = priorCostUsd + (metrics?.CostUsd ?? result.CostUsd ?? 0);
            const combinedLoopTokensUsed = priorTokensUsed + (metrics?.TokensUsed ?? result.TokensUsed ?? 0);
            const combinedLoopEvents = [...priorEvents, ...(result.CostEvents ?? [])];
            const updatedConfig = this.configurationWithRuntime(
                freshTask,
                result.PromptRunID,
                result.ActionLogID,
                result.Iterations,
                result.PayloadAtStart,
                result.IsOutputTainted,
                result.ActionInput,
                combinedLoopCostUsd,
                combinedLoopTokensUsed,
                result.LoopCursorState ?? null,
                combinedLoopEvents.length > 0 ? combinedLoopEvents : undefined,
            );
            if (result.ChildGraphRootTaskIDs) {
                const config: TaskStepConfiguration = JSON.parse(updatedConfig ?? freshTask.Configuration ?? '{}');
                config.runtime = { ...config.runtime, childGraphRootTaskIDs: result.ChildGraphRootTaskIDs };
                freshTask.Configuration = JSON.stringify(config);
                freshTask.NextAttemptAt = new Date(Date.now() + this.config.PollIntervalSeconds * 1000);
            } else if (updatedConfig !== undefined) {
                freshTask.Configuration = updatedConfig;
            }
            freshTask.Status = 'Pending';
            freshTask.ClaimedBy = null;
            freshTask.ClaimExpiresAt = null;
            const saved = await this.saveWithRuntimeAuthority(freshTask);
            if (!saved) {
                LogError(`[TaskGraphDispatcher] Failed to return paused loop task ${taskID} to Pending with cursor.`);
            }
        };

        const txProvider = asTransactionCapableProvider(provider);
        await this.runWithTransientClaimVerificationRetry(() =>
            txProvider ? RunInEntityTransaction(txProvider, commitPausedTransition) : commitPausedTransition(),
        );
    }

    private configurationWithRuntime(
        task: MJTaskEntity,
        promptRunID: string | undefined,
        actionLogID: string | undefined,
        iterations?: MJTaskEntity_ITaskLoopIteration[],
        payloadAtStart?: Record<string, unknown>,
        isOutputTainted?: boolean,
        actionInput?: Record<string, unknown>,
        governanceCostUsd?: number,
        governanceTokensUsed?: number,
        loopCursor?: NonNullable<TaskStepConfiguration['runtime']>['loopCursor'] | null,
        governanceCostEvents?: BudgetCostEvent[],
        attempts?: TaskRuntimeAttemptBilling[],
        priorPromptRunIDs?: string[],
        priorAgentRunIDs?: string[],
    ): string | undefined {
        const existing = this.parseConfiguration(task) as TaskStepConfiguration | undefined;
        const clearingCursor = loopCursor === null && Boolean(existing?.runtime?.loopCursor);
        if (
            !promptRunID &&
            !actionLogID &&
            !iterations?.length &&
            !payloadAtStart &&
            isOutputTainted === undefined &&
            !actionInput &&
            governanceCostUsd === undefined &&
            governanceTokensUsed === undefined &&
            !loopCursor &&
            !clearingCursor &&
            !governanceCostEvents?.length &&
            !attempts?.length &&
            !priorPromptRunIDs?.length &&
            !priorAgentRunIDs?.length
        ) return undefined;

        const baseRuntime = existing?.runtime ? { ...existing.runtime } : {};
        if (loopCursor === null) {
            delete baseRuntime.loopCursor;
        }
        const merged: TaskStepConfiguration = {
            ...existing,
            runtime: {
                ...baseRuntime,
                ...(promptRunID ? { promptRunID } : {}),
                ...(actionLogID ? { actionLogID } : {}),
                // Replaced wholesale rather than appended: this is the trace of the loop's LAST
                // execution, and a retried step that concatenated would report a loop that ran twice
                // as many passes as it did.
                ...(iterations?.length ? { iterations } : {}),
                // The resolved before-state, so the run view has something to diff the output
                // against. NOT written to Task.InputPayload, which holds the AUTHORED input and
                // round-trips back out as part of the spec.
                ...(payloadAtStart ? { payloadAtStart } : {}),
                // Written true OR false: "ran clean" must be told apart from "never ran" (UpstreamCarriesTaint).
                ...(isOutputTainted !== undefined ? { isOutputTainted } : {}),
                // What the action was actually given, which its compensation's `input.*` reads.
                ...(actionInput ? { actionInput } : {}),
                ...(governanceCostUsd !== undefined ? { governanceCostUsd } : {}),
                ...(governanceTokensUsed !== undefined ? { governanceTokensUsed } : {}),
                ...(governanceCostEvents?.length ? { governanceCostEvents } : {}),
                ...(attempts?.length ? { attempts } : {}),
                ...(priorPromptRunIDs?.length ? { priorPromptRunIDs } : {}),
                ...(priorAgentRunIDs?.length ? { priorAgentRunIDs } : {}),
                ...(loopCursor ? { loopCursor } : {}),
            },
        };
        return JSON.stringify(merged);
    }

    /**
     * Reads a step's Configuration bag, tolerating a row whose JSON cannot be parsed.
     *
     * Unparseable configuration is logged rather than thrown: the step has already RUN by the time
     * this is called, and refusing to record its outcome because its definition is malformed would
     * discard the result of real work and leave the task claimed until the claim lapsed.
     */
    private parseConfiguration(task: MJTaskEntity): TaskStepConfiguration | undefined {
        if (!task.Configuration) return undefined;
        try {
            return JSON.parse(task.Configuration) as TaskStepConfiguration;
        } catch (e) {
            LogError(
                `[TaskGraphDispatcher] Task ${task.ID} has unparseable Configuration; ` +
                `recording runtime artefacts against an empty bag. ${e instanceof Error ? e.message : String(e)}`,
            );
            return undefined;
        }
    }


}

/** Retry explicit transport failures. Arbitrary agent or action failures may have side effects. */
export function IsTransientTaskFailure(result: Pick<TaskBodyOutcome, 'TransientFailure' | 'ErrorMessage' | 'ResultCode'>): boolean {
    return result.TransientFailure ?? /\b(429|502|503|504|ECONNRESET|ETIMEDOUT|EAI_AGAIN|RATE_LIMITED|SERVICE_UNAVAILABLE)\b/i
        .test(result.ResultCode ?? result.ErrorMessage ?? '');
}
