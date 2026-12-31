/**
 * @fileoverview Contracts for task-graph submission and durable execution.
 * @module @memberjunction/task-graph
 */
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    AgentDecisionQuestion,
    OwnerPauseNotificationPayload,
    TaskGraphDecisionAnswer,
    TaskSecurityEnvelope,
    WorkflowBudgetBreachDiagnostic,
} from '@memberjunction/ai-core-plus';
import type { FastConvergenceJudgeEvaluator } from '@memberjunction/ai-agents';
import type { MJLimitsOverride } from '@memberjunction/core';
import type { TaskGraphIsolationRunnerMap } from './isolation';

/**
 * Mints a fresh metadata/data provider.
 *
 * The dispatcher runs outside any HTTP request and executes tasks concurrently, so it must never
 * share one provider — and therefore one transaction scope — across parallel work. Rather than
 * import MJServer (which would invert the dependency: MJServer depends on this package, not the
 * reverse), the host supplies a factory. MJServer's implementation wraps the same
 * `createPerRequestProviders` machinery that already mints a provider per request over the shared
 * connection pool, which is proven cheap at request scale.
 *
 * Contract: every call returns a provider safe to use on its own transaction scope. Callers are
 * responsible for nothing beyond using it — pooling and lifetime are the host's concern.
 */
export type ProviderFactory = {
    CreateProvider(): Promise<IMetadataProvider>;
    /**
     * Optional teardown for a provider minted by {@link CreateProvider}. Callers invoke this in a
     * `finally` block once their unit of work settles so providers minted via
     * `CreateIndependentInstance()` (PostgreSQL and SQL Server) roll back any abandoned transaction,
     * release their entity-event batch, and detach invalidation listeners without closing the shared pool.
     */
    ReleaseProvider?(provider: IMetadataProvider): Promise<void>;
};

/**
 * How a runner reports progress inside one task body.
 *
 * A plain callback rather than an observer object because a runner should not need to know frames
 * exist: it says what it is doing, and the dispatcher decides whether anyone is listening, how often
 * to announce it, and in what shape. MUST NOT throw or block — the dispatcher wraps it, but a
 * runner's own use should treat it as commentary, never a step of the work.
 */
export type TaskRunProgressCallback = (message: string, percent?: number) => void;

/**
 * Runs one agent for one task node.
 *
 * Abstracted rather than taking `AgentRunner` directly so the dispatcher can be unit-tested without
 * standing up the agent framework, and so a host with a different execution strategy (a queue, a
 * remote worker) can supply its own.
 */
export type TaskAgentRunner = {
    RunAgentForTask(params: TaskAgentRunParams): Promise<TaskAgentRunResult>;
    /**
     * True when the runner starts the node's run under its `SecurityEnvelope`: the same run scope,
     * audience, bound parameters and taint, with the actions a tainted run may not call taken away.
     * The dispatcher refuses a node whose envelope constrains anything when this is not true.
     */
    EnforcesSecurityEnvelope?: boolean;
};

/** Everything running one action for one task node needs. */
export type TaskActionRunParams = {
    TaskID: string;
    ActionID: string;
    /** Structured input from `Task.InputPayload` — for durable entity-action dispatch, the redacted params. */
    InputPayload: unknown;
    /** Outputs of this node's satisfied prerequisites, in the same shape agent nodes receive. */
    DependencyOutputs: Map<string, unknown>;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    /**
     * The node's security envelope: the submitting run's constraints, with `IsRunTainted` set to whether
     * this node's input is tainted. `ContextUser` already carries the caller's tenant context.
     */
    SecurityEnvelope?: TaskSecurityEnvelope;
    /** Optional progress sink; the dispatcher turns calls into rate-limited `NodeProgress` frames. */
    OnProgress?: TaskRunProgressCallback;
};

/** The outcome of one action node. */
export type TaskActionRunResult = {
    RetryAfterMs?: number;
    TransientFailure?: boolean;
    Success: boolean;
    Output?: unknown;
    ErrorMessage?: string;
    /** The action engine's result code (e.g. `AUDIENCE_UNSUPPORTED`, or `TAINTED_EGRESS_BLOCKED` from the runner's taint gate). */
    ResultCode?: string;
    /**
     * The `MJ: Action Execution Logs` row this run produced.
     *
     * Carried so the step can record it, which is what lets a workflow's action offer "view the
     * execution log" the way an ordinary agent run step does. Optional because a runner that
     * cannot produce one is limited, not broken.
     */
    ActionLogID?: string;
    /**
     * True when the action's own output is untrusted (its `outputTrustLevel` is `SemiTrusted` or
     * `Untrusted`). The dispatcher ORs it with the node's input taint and records the result, so the
     * nodes downstream inherit it until a completed Human step reviews it.
     */
    IsOutputTainted?: boolean;
    /** Optional USD cost incurred by executing this action node for budget governance accounting. */
    CostUsd?: number;
    /** Optional token count consumed by executing this action node. */
    TokensUsed?: number;
};

/**
 * Runs one action for one task node.
 *
 * The third execution shape, beside agents and people. Abstracted for the same reason
 * {@link TaskAgentRunner} is: the dispatcher must stay unit-testable without standing up the action
 * engine, and this package must not import it — `@memberjunction/actions` depends on the entity
 * layer this one also builds on, and reaching for it here would make every consumer of durable
 * execution load the action engine too.
 *
 * **A host with no action runner is not broken, it is limited.** Action nodes stay Pending on it,
 * which is visible in the Tasks UI, rather than being marked failed — a task nobody in this
 * deployment can run is not the same as a task that ran and did not work.
 */
export type TaskActionRunner = {
    RunActionForTask(params: TaskActionRunParams): Promise<TaskActionRunResult>;
    /**
     * True when the runner enforces the node's `SecurityEnvelope` on the action: the run scope passed
     * as `RunScope`, the audience, the bound parameters, and the taint gate (a tainted node may not run
     * an action whose configuration says `disallowWhenTainted`). The dispatcher refuses a node whose
     * envelope constrains anything when this is not true.
     */
    EnforcesSecurityEnvelope?: boolean;
};

/** Everything running one prompt for one task node needs. */
export type TaskPromptRunParams = {
    TaskID: string;
    PromptID: string;
    /** Structured input from `Task.InputPayload`, after the node's input mapping. */
    InputPayload: unknown;
    /** Outputs of this node's satisfied prerequisites, in the same shape agent nodes receive. */
    DependencyOutputs: Map<string, unknown>;
    /**
     * Template variables for this prompt, each winning over the ones before it: the submitting run's
     * `data`, for a loop body the pass's bindings (whatever the loop iterates over), and the string
     * parameters declared on the node's configuration.
     * A runner must make a structured value both readable by field and printable as JSON.
     */
    TemplateParameters?: Record<string, unknown>;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    /** The node's security envelope; `IsRunTainted` is the node's input taint. */
    SecurityEnvelope?: TaskSecurityEnvelope;
    /** Optional progress sink; the dispatcher turns calls into rate-limited `NodeProgress` frames. */
    OnProgress?: TaskRunProgressCallback;
};

/** The outcome of one prompt node. */
export type TaskPromptRunResult = {
    Success: boolean;
    /** The parsed JSON response, deep-merged into the payload by the dispatcher. */
    Output?: unknown;
    ErrorMessage?: string;
    /** The `MJ: AI Prompt Runs` row, for provenance. */
    PromptRunID?: string;
    /**
     * Set when the prompt asked to end the workflow and say something to a person.
     *
     * A prompt is the one node kind that can decide the workflow is *done* — it is the only one
     * doing open-ended reasoning. The dispatcher honours it by skipping the remaining tasks and
     * settling the parent Complete with this message, rather than treating an early finish as an
     * abandoned graph.
     */
    ChatMessage?: string;
    /** True when the prompt's own output is untrusted. The dispatcher always adds the node's input taint. */
    IsOutputTainted?: boolean;
    /** Optional USD cost incurred by executing this prompt node for budget governance accounting. */
    CostUsd?: number;
    /** Optional token count consumed by executing this prompt node. */
    TokensUsed?: number;
};

/**
 * Runs one prompt for one task node.
 *
 * The fourth execution shape, and abstracted for the same reason as the others: this package must
 * stay unit-testable without standing up the AI engine, and must not import it — the prompt runner
 * lives in MJServer where the engine already does.
 *
 * **A host with no prompt runner is limited, not broken.** Prompt nodes stay Pending and visible,
 * exactly like action nodes without an action runner.
 */
export type TaskPromptRunner = {
    RunPromptForTask(params: TaskPromptRunParams): Promise<TaskPromptRunResult>;
};

/** Everything answering one Decision node's questions needs. */
export type TaskDecisionRunParams = {
    TaskID: string;
    /** The decision prompt (`MJ: AI Prompts`) whose model bindings run the call. */
    PromptID: string;
    /** What the questions are about, already resolved from the node's `state` path. */
    State: string | Record<string, unknown>;
    /** The node's questions, answered together in ONE call. */
    Questions: Record<string, AgentDecisionQuestion>;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    /** Optional progress sink; the dispatcher turns calls into rate-limited `NodeProgress` frames. */
    OnProgress?: TaskRunProgressCallback;
};

/** The outcome of one Decision node's call. */
export type TaskDecisionRunResult = {
    Success: boolean;
    /**
     * The answers by question key, in the shape a condition reads them. Absent on failure: a failed
     * call has no answers, and a partial set would let a condition act on half a decision.
     */
    Answers?: Record<string, TaskGraphDecisionAnswer>;
    ErrorMessage?: string;
    /**
     * The `MJ: AI Prompt Runs` row the call wrote, including a failed one. It is how the decision's
     * cost reaches the graph's rollup.
     */
    PromptRunID?: string;
    /** Optional USD cost incurred by executing this decision node for budget governance accounting. */
    CostUsd?: number;
    /** Optional token count consumed by executing this decision node. */
    TokensUsed?: number;
};

/**
 * Answers one Decision node's questions, in one call.
 *
 * A seam like the other runners, so the dispatcher's Decision handling is testable without a model.
 * Unlike them it has a default — `AIDecisionTaskRunner` — because this package can make the call
 * itself: it already depends on `@memberjunction/ai-prompts`, and a Decision needs nothing a host
 * owns. A host with its own decision strategy supplies one.
 *
 * MUST make exactly one decision call per invocation. The questions a fork needs are asked
 * together on purpose; splitting them multiplies cost for no gain.
 */
export type TaskDecisionRunner = {
    RunDecisionForTask(params: TaskDecisionRunParams): Promise<TaskDecisionRunResult>;
};

/** What happened to a task or a graph, as a closed set a consumer can branch on. */
export type TaskGraphFrameKind =
    /** A task was claimed by an instance and is about to run. */
    | 'TaskStarted'
    /** A task finished successfully. */
    | 'TaskCompleted'
    /** A task failed. `ErrorMessage` says why. */
    | 'TaskFailed'
    /** A task was blocked because a prerequisite failed or became unreachable. */
    | 'TaskBlocked'
    /**
     * A task was NOT TAKEN because another branch of an exclusive fan-out won.
     *
     * Distinct from `TaskBlocked` on purpose: blocked means something went wrong upstream and the
     * viewer should look for a cause; skipped means the workflow chose a different route and there
     * is nothing to investigate. Rendering them the same would send people hunting for bugs that do
     * not exist.
     */
    | 'TaskSkipped'
    /** A human task became actionable and is waiting on its assignee. */
    | 'TaskAwaitingHuman'
    /**
     * A waiting step (`Wait`, `External`, `Enqueue`, or a provider-owned `Human`) was reached and is
     * now parked until its deadline, its outside caller, or its provider completes it.
     *
     * Distinct from `TaskAwaitingHuman` (the built-in inbox) so a consumer can tell "waiting on a
     * clock or a system" from "waiting on a person", and so enrollment funnels can count a contact
     * parked in a Wait step as Waiting rather than Active.
     */
    | 'TaskWaiting'
    /** Every node has reached a terminal state; `Status` is the graph's rolled-up outcome. */
    | 'GraphSettled'
    /**
     * A gating edge's verdict changed — satisfied, not taken, or held.
     *
     * Emitted on CHANGE, not on every poll (the dispatcher re-resolves edges each pass, and an
     * unqualified emission would repeat every few seconds for as long as the graph is live, exactly
     * the flood `logUnevaluableConditionOnce` exists to prevent in the log). This frame is what lets
     * a viewer answer "why did this branch run?" — and what makes a permanent hold visible the
     * moment it happens instead of after a forensic query.
     */
    | 'GateDecision'
    /**
     * A task's claim changed hands or state — claimed, heartbeat lost, reclaimed.
     *
     * The R2-1 defect class ("a crashed worker's task wedges the graph forever with zero
     * diagnostics") becomes a red badge instead of an invisible fact precisely because this frame
     * exists.
     */
    | 'ClaimChanged'
    /**
     * One dispatch pass finished for this graph — the engine's heartbeat.
     *
     * Carries the pass's counts (eligible / held / claimed / in flight). A run that is stuck is a
     * strip of these ticking with nothing moving, which is the honest visual of a stall.
     */
    | 'PassCompleted'
    /** The graph was paused — by a person or by a breakpoint. Nothing new will be claimed. */
    | 'GraphPaused'
    /** The graph was resumed; claiming continues normally. */
    | 'GraphResumed'
    /**
     * An eligible task carried a breakpoint, so the graph paused BEFORE the task was claimed.
     * `TaskID` names the task the run is now parked in front of.
     */
    | 'BreakpointHit'
    /**
     * A step allowance could not release anything on this pass — the named work is already running,
     * or this host has no runner for it. The allowance is NOT spent, and `Reason` says so.
     *
     * Exists because the alternative is the worst shape a control can have: the button reports
     * nothing, the allowance is gone, and the run does not move.
     */
    | 'StepRefused'
    /**
     * A runner reported progress inside one task — message and optional percentage.
     *
     * The bridge from node-level execution (an agent run's own progress stream) up to graph-level
     * observers, rate-limited by the dispatcher so a chatty runner cannot flood the topic.
     */
    | 'NodeProgress';

/**
 * One thing that happened, addressed by the graph it happened in.
 *
 * **Addressed by `ParentTaskID`, deliberately not by session.** A durable graph outlives the tab
 * that submitted it — it may be started by a schedule with no session at all, and a user who
 * refreshes mid-run should still see the rest. Keying on the graph means "watch this workflow run"
 * works for anyone permitted to read it, whenever they arrive.
 *
 * Frames are **semantic, not cache invalidations**: a consumer renders "step 3 of 7 running" from
 * the frame itself rather than re-reading rows and diffing them to guess what changed.
 */
export type TaskGraphFrame = {
    Kind: TaskGraphFrameKind;
    /** The graph this happened in — the subscription key. */
    ParentTaskID: string;
    /**
     * Who the graph belongs to, from the parent's durable metadata.
     *
     * Carried on the frame rather than looked up by the consumer because a consumer's delivery
     * filter runs per frame and synchronously — a database round trip there would make watching a
     * run cost more than running it. Absent means the graph predates ownership being recorded, and
     * a consumer that authorizes on it should fail closed rather than broadcast.
     */
    OwnerUserID?: string | null;
    /** The node it happened to. Absent on `GraphSettled`, which is about the graph itself. */
    TaskID?: string;
    /** Node name, so a consumer can label the frame without loading the row. */
    TaskName?: string;
    /** The task's (or, for `GraphSettled`, the graph's) status after the event. */
    Status?: string;
    /** Failure detail on `TaskFailed`. */
    ErrorMessage?: string;
    /** For a human task, who it is waiting on. */
    AssignedUserID?: string;
    /** How many nodes have reached a terminal state, and out of how many. */
    CompletedCount?: number;
    TotalCount?: number;

    // ── GateDecision ────────────────────────────────────────────────────────
    /** The `MJ: Task Dependencies` row the verdict is about. */
    EdgeID?: string;
    /** The edge's origin task. `TaskID` above is the edge's target. */
    DependsOnTaskID?: string;
    /** What the gate decided: the edge is open, the branch was not taken, or it cannot be answered yet. */
    Verdict?: 'satisfied' | 'notTaken' | 'held';
    /** The condition text, so a viewer can show WHY without loading the row. */
    ConditionText?: string;
    /** Human-readable detail: the hold reason, the override applied, or who paused the graph. */
    Reason?: string;

    // ── ClaimChanged ────────────────────────────────────────────────────────
    /**
     * What happened to the claim. `retry-scheduled`: the run failed, the claim was released and the
     * step is Pending again, to be retried no earlier than `NextAttemptAt` (`ErrorMessage` says why).
     */
    ClaimEvent?: 'claimed' | 'heartbeat-lost' | 'reclaimed' | 'retry-scheduled';
    /** On `retry-scheduled`: which retry is coming, counting from 1. */
    Attempt?: number;
    /** On `retry-scheduled`: the earliest moment the retry may run, ISO 8601. */
    NextAttemptAt?: string;
    /** The dispatcher instance holding (or losing) the claim. */
    ClaimedBy?: string;
    /** When the claim lapses unless extended, ISO 8601. */
    ClaimExpiresAt?: string;

    // ── PassCompleted ───────────────────────────────────────────────────────
    /** Monotonic per-instance pass counter, so a viewer can order and gap-detect ticks. */
    PassNumber?: number;
    /** Tasks whose prerequisites were satisfied this pass. */
    EligibleCount?: number;
    /** Tasks held by an unanswerable condition or undecided fork. */
    HeldCount?: number;
    /** Tasks this instance claimed on this pass, for THIS graph. */
    ClaimedCount?: number;
    /**
     * Tasks this INSTANCE is executing right now, across every graph it is working — not this
     * graph's in-flight count.
     *
     * Named for what it measures because the two readings differ and a viewer cannot tell them
     * apart: it is the dispatcher's own load against `MaxConcurrentTasks`, which is what explains a
     * graph whose steps are ready but not starting. A per-graph count would answer a different
     * question (and is visible anyway as the steps rendered running on the canvas).
     */
    InstanceInFlightCount?: number;

    // ── NodeProgress ────────────────────────────────────────────────────────
    /** What the runner says it is doing. */
    ProgressMessage?: string;
    /** 0–100 when the runner can quantify it. */
    ProgressPercent?: number;
};

/**
 * Receives dispatcher lifecycle frames.
 *
 * Optional, and a host that supplies none loses nothing but visibility — the dispatcher's behavior
 * is identical either way. Abstracted for the same reason execution and continuation are: publishing
 * to subscribers is a transport concern, and this package must not acquire a dependency on the
 * transport layer to gain observability.
 *
 * Implementations MUST NOT throw and MUST NOT block: a frame is an announcement about work, never a
 * step of it, so a broken observer must not be able to stall or fail a graph.
 */
export type TaskGraphObserver = {
    OnFrame(frame: TaskGraphFrame): void;
    /** Optional graceful-shutdown drain hook invoked by `TaskGraphDispatcher.Stop()`. */
    Drain?(): Promise<void>;
};

/** Whole-workflow USD cost & wall-clock budget state propagated into task-graph node runners. */
export type TaskGraphWorkflowBudgetContext = {
    ParentTaskID: string;
    WorkflowMaxCostUsd?: number;
    WorkflowMaxDurationMs?: number;
    WorkflowStartedAtMs: number;
    CumulativeCostUsd: number;
    RemainingCostUsd?: number;
    RemainingWallClockMs?: number;
};

/** Everything an executor needs to run a single task node. */
export type TaskAgentRunParams = {
    /** The task row being executed. */
    TaskID: string;
    /**
     * The agent run that submitted this graph, when there was one.
     *
     * Becomes the spawned run's `ParentRunID`, which is what makes a workflow's total cost a single
     * indexed sum over `RootParentRunID` instead of a walk. Null for a graph nobody's run submitted
     * — a schedule, MCP, or a person — and that is a real case, not a missing value.
     *
     * Note this is a run→run link: the task graph sits BETWEEN the two conceptually but cannot be
     * the parent, because the column points at a run. The graph is recovered through
     * `Task.AgentRunID` and `Task.ParentID`.
     */
    SubmittingAgentRunID?: string | null;
    /**
     * Root-first ancestor agent hierarchy (`[...parentAgentHierarchy, submittingAgentName]`) of the
     * submitting run, read from the parent task's metadata so `TaskGraphAgentRunner` can pass it
     * directly to `AgentRunner.RunAgent` without walking ancestor runs in a loop.
     */
    ParentAgentHierarchy?: string[];
    /**
     * How many continuation hops led to this run, from the graph's own metadata.
     *
     * Carried so the chain is BOUNDED. A flow that dispatches a graph containing itself recurses
     * forever otherwise: each spawned run starts at depth zero, so `MAX_REINVOKE_DEPTH` compares
     * against a permanent zero and never fires. The cap exists; this is what feeds it.
     */
    ContinuationDepth?: number;
    /** Agent assigned to the task. */
    AgentID: string;
    /** Parsed `Task.InputPayload`, if any. */
    InputPayload: unknown;
    /** Parsed `OutputPayload` of each completed dependency, keyed by that task's ID. */
    DependencyOutputs: Map<string, unknown>;
    /** Provider minted for this task alone — never shared with a sibling. */
    Provider: IMetadataProvider;
    /** User the work runs as. */
    ContextUser: UserInfo;
    /** Optional configuration preset name for the target agent, configured on the Agent step. */
    ConfigurationPresetName?: string;
    /**
     * The node's security envelope (the submitting run's constraints, `IsRunTainted` set to the node's
     * input taint). The runner starts the agent run under it; see `TaskAgentRunner.EnforcesSecurityEnvelope`.
     */
    SecurityEnvelope?: TaskSecurityEnvelope;
    /** Whole-workflow budget ceilings & start timestamp propagated from the orchestrating TaskGraph. */
    WorkflowBudget?: TaskGraphWorkflowBudgetContext;
    /** Optional progress sink; the dispatcher turns calls into rate-limited `NodeProgress` frames. */
    OnProgress?: TaskRunProgressCallback;
};

/** Outcome of running one task node. */
export type TaskAgentRunResult = {
    RetryAfterMs?: number;
    TransientFailure?: boolean;
    Success: boolean;
    /** Structured output to persist to `Task.OutputPayload`. */
    Output?: unknown;
    /** Failure detail to persist to `Task.ErrorMessage`. */
    ErrorMessage?: string;
    /** The `MJ: AI Agent Runs` row that executed this task, for `Task.AgentRunID`. */
    AgentRunID?: string;
    /** True when the run ingested untrusted content (`taintedSources`), including any it started with. */
    IsOutputTainted?: boolean;
    /** Optional USD cost incurred by executing this agent node for budget governance accounting. */
    CostUsd?: number;
    /** Optional token count consumed by executing this agent node. */
    TokensUsed?: number;
    /** Structured workflow budget breach diagnostic when execution stopped due to a whole-workflow limit. */
    LimitExceeded?: WorkflowBudgetBreachDiagnostic;
};

/**
 * Delivers a finished graph's outcome, per its `continuation` mode.
 *
 * Abstracted for the same reason agent execution is: the dispatcher knows *when* a graph has
 * settled and *what* it produced, but posting into a conversation and starting a fresh agent turn
 * are host concerns. Injecting them keeps this package free of both the conversation layer and the
 * agent framework — a dependency on the latter would be circular, since agents submit graphs.
 *
 * A host that implements neither still gets correct behavior: the dispatcher logs the outcome and
 * marks it delivered, so a graph never silently repeats its completion.
 */
export type TaskContinuationDeliverer = {
    /** Posts the results into the conversation the graph answers. */
    PostMessage(params: TaskContinuationParams): Promise<void>;
    /**
     * Starts the submitting agent a fresh turn carrying the outcome.
     *
     * Optional: a host with no agent framework loaded (a worker, a test) legitimately cannot do
     * this, and the dispatcher degrades to `PostMessage` rather than dropping the completion.
     */
    Reinvoke?(params: TaskContinuationParams): Promise<void>;
    /**
     * True when `Reinvoke` starts the turn under `TaskContinuationParams.SecurityEnvelope` exactly as an
     * agent node runs under its envelope: the same run scope, audience, bound parameters and tenant (on a
     * per-run user clone), starting tainted when the outcome is. The dispatcher posts a message instead of
     * reinvoking a graph whose envelope constrains anything when this is not true.
     */
    EnforcesSecurityEnvelope?: boolean;
};

/** Everything a continuation needs to say what happened. */
export type TaskContinuationParams = {
    ParentTaskID: string;
    WorkflowName: string;
    /** Conversation the graph answers, when it came from a conversational channel. */
    ConversationDetailID: string | null;
    /** The agent run that emitted the graph — the target of a `reinvoke`. */
    SubmittedByAgentRunID: string | null;
    /** The person who submitted the graph. Its outcome is posted as them, so it lands only where they may write. */
    SubmittedByUserID: string | null;
    /** How many continuation hops preceded this one, so a re-submitted graph can carry depth + 1. */
    ReinvokeDepth: number;
    /**
     * What a `reinvoke` turn runs under: the graph's stored security envelope (the submitting run's
     * scope, audience, bound parameters and tenant), with `IsRunTainted` set when the submitting run was
     * tainted or any step's output the outcome carries is. Absent when the graph carries neither.
     */
    SecurityEnvelope?: TaskSecurityEnvelope;
    /**
     * Per-task outcome. Deliberately carries a `summary` and an `outputRef`, not inline payloads —
     * a ten-task graph's full outputs would swamp the continuation turn's context window, and the
     * agent can pull what it actually needs by task ID.
     */
    Tasks: Array<{
        TaskID: string;
        Name: string;
        Status: string;
        Summary?: string;
        ErrorMessage?: string;
    }>;
    /** One-line human-readable roll-up. */
    Summary: string;
};

/** Tuning knobs for the durable dispatcher. */
export type TaskGraphDispatcherConfig = {
    /**
     * The first delay before retrying a failed idempotent action step; each later retry doubles it, up to
     * 30× this. Only idempotent actions are retried at all (see `TaskCompensationStepMetadata.isIdempotent`
     * and `Action.IsIdempotent`).
     */
    RetryBackoffBaseMs: number;
    /** Maximum UTF-8 bytes persisted for a dispatched task result. */
    MaxTaskPayloadBytes?: number;

    /**
     * Identifies this dispatcher instance in `Task.ClaimedBy`. Must be stable for the process
     * lifetime and distinct per instance — it is what lets reconciliation tell "my orphaned work"
     * from "another instance's live work".
     *
     * **Distinctness is a correctness requirement, not a nicety** (C2). Every ownership guard in the
     * claim protocol compares against this value, so two instances sharing one defeats all of them
     * at once: A's heartbeat renews B's lease, and A's stale terminal write lands over B's live
     * execution. Host+pid is NOT sufficient — `HOSTNAME` is unexported to child processes under
     * systemd and pm2, and a containerised process is routinely pid 1 — which is why the server's
     * default appends real entropy.
     */
    InstanceID: string;

    /**
     * How long a claim is honored before reconciliation may reclaim the task.
     *
     * Generous by default: the cost of a too-short TTL is a *duplicate execution* (a healthy but
     * slow task gets reclaimed while still running), whereas the cost of a too-long TTL is merely
     * delayed recovery after a crash. Long-running tasks extend it by heartbeat, so the TTL only
     * has to exceed the heartbeat interval by a comfortable margin.
     */
    ClaimTTLSeconds: number;

    /** How often an in-flight task extends its own claim. Must be well below `ClaimTTLSeconds`. */
    HeartbeatIntervalSeconds: number;

    /** Maximum tasks executed concurrently by this instance. */
    MaxConcurrentTasks: number;

    /**
     * How often to look for claimable work.
     *
     * Five seconds is the right production default — a graph's steps are agent runs measured in
     * seconds to minutes, so polling faster buys latency nobody perceives and costs a query per
     * instance per tick. It is configurable rather than fixed because the correct value genuinely
     * differs by host: a test harness driving a graph to completion should not wait five seconds per
     * node, and a deployment running many short tasks may want tighter latency.
     */
    PollIntervalSeconds: number;

    /**
     * The longest a poll skips an idle graph — one whose last two passes loaded identical rows and
     * claimed nothing. The rest doubles from twice {@link PollIntervalSeconds} up to this.
     *
     * Bounds how late a change made by ANOTHER process is noticed; local changes (submit, retry,
     * resume, a step finishing here, a person's answer saved here) wake the graph at once. A value no
     * greater than {@link PollIntervalSeconds} (for example `0`) turns resting off, so every active
     * graph is re-read on every poll.
     *
     * In a split deployment (MJServer with `MJ_SERVER_ROLE=api` replicas and `worker` replicas), the
     * dispatcher runs only on the workers while every person-driven action (answering a Human step,
     * Cancel, Retry, Skip, ForceComplete, UpdateTaskInput, debugger Pause/Resume/Step/breakpoints)
     * runs on an api replica. None of those wake this dispatcher, so there the cap also bounds how late
     * a user action is seen. MJServer reads this from `mj.config` `taskGraphDispatcher.
     * idleGraphMaxBackoffSeconds` or `MJ_TASK_GRAPH_IDLE_MAX_BACKOFF_SECONDS`.
     */
    IdleGraphMaxBackoffSeconds: number;

    /** How often the reconciliation sweep runs. */
    ReconciliationIntervalSeconds: number;

    /** Optional production budget and runaway governance configuration evaluated on node settlement. */
    Governance?: TaskGraphGovernanceConfig;

    /**
     * Optional per-level isolation execution runners (`InProcess`, `Worker`, `Process`, `Container`)
     * used by {@link TaskGraphDispatcher} when executing graph tasks.
     */
    IsolationRunners?: TaskGraphIsolationRunnerMap;
};

/** Optional production budget and runaway governance configuration for {@link TaskGraphDispatcher}. */
export type TaskGraphGovernanceConfig = {
    /** Enables budget/runaway evaluation across all graphs dispatched by this instance (even without per-graph LimitsOverride). */
    Enabled?: boolean;
    /** Default Tier-5 limits override applied when the graph itself does not specify `limitsOverride`. */
    LimitsOverride?: MJLimitsOverride;
    /** Default cost per settled node (USD) when a runner does not return `CostUsd`. */
    DefaultNodeCostUsd?: number;
    /** Default tokens per settled node when a runner does not return `TokensUsed`. */
    DefaultNodeTokens?: number;
    /** Enables deterministic progress stall evaluation on settled nodes. */
    EvaluateProgress?: boolean;
    /** Optional callback invoked when a governance pause emits an owner notification. */
    OnOwnerNotification?: (payload: OwnerPauseNotificationPayload) => Promise<void> | void;
    /**
     * Optional custom evaluator callback for the sub-200ms `FastConvergenceJudge` when
     * `DeterministicProgressDetector` classifies a window as `Ambiguous`.
     */
    FastConvergenceJudgeEvaluator?: FastConvergenceJudgeEvaluator;
};

/** Defaults chosen so a heartbeat has several chances to land before a claim lapses. */
export const DEFAULT_DISPATCHER_CONFIG: Omit<TaskGraphDispatcherConfig, 'InstanceID'> = {
    RetryBackoffBaseMs: 1000,
    MaxTaskPayloadBytes: 256 * 1024, // Large results belong in artifacts. Keep inline output below 256 KiB.
    ClaimTTLSeconds: 300,
    HeartbeatIntervalSeconds: 60,
    MaxConcurrentTasks: 5,
    PollIntervalSeconds: 5,
    // 60s: an idle graph is re-read about once a minute instead of 12 times; a change made by another
    // process (the only kind nothing here wakes the graph for) is noticed within a minute.
    IdleGraphMaxBackoffSeconds: 60,
    ReconciliationIntervalSeconds: 120,
};

/** What a reconciliation sweep did about a task: released its claim, or only reported it. Logged, never silent. */
export type ReconciliationAction =
    | 'ExpiredClaimReleased'
    | 'OrphanedInProgressReported'
    | 'StaleClaimCleared';

/** One normalization the sweep performed. */
export type ReconciliationEvent = {
    TaskID: string;
    Action: ReconciliationAction;
    Detail: string;
};
