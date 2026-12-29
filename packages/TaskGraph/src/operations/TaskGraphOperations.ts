/**
 * @fileoverview Remote Operation implementations for the task-graph control plane.
 *
 * **Why these exist rather than bespoke GraphQL mutations.** Remote Operations are MJ's *typed
 * control plane* — one call site reachable from MCP (external agents), from an Action wrapper
 * (internal agents), and from the UI. Phase 2 originally shipped `SubmitTaskGraph` /
 * `CancelTaskGraph` / `RetryTask` as GraphQL mutations, which fixed the durability problem but left
 * the reachability one exactly where it was: callable from the Explorer client and nothing else.
 *
 * That was inconsistent with the closest analogous substrate — Record Set Processing exposes
 * `Run` / `Pause` / `Resume` / `Cancel` / `Get Run Status` entirely as Remote Operations — and it
 * undercut the program's own goal of letting agents *set up* workflows rather than only navigate to
 * them. These operations replace those mutations.
 *
 * Each row is `GenerationType=Manual`, so CodeGen emits a typed base into `@memberjunction/core-entities`
 * and these subclasses supply the body. All logic stays in `TaskGraphService`; these are thin
 * adapters, and the last registration wins by import order per the ClassFactory contract.
 *
 * @module @memberjunction/task-graph
 */
import { EscapeSQLString, IsValidUUID, RegisterClass } from '@memberjunction/global';
import { BaseRemotableOperation, IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { AgentRunner } from '@memberjunction/ai-agents';
import {
    MJConversationDetailEntity,
    MJConversationDetailEntityExtended,
    MJTaskEntity,
    TaskGraphSubmitOperation,
    TaskGraphCancelOperation,
    TaskGraphRetryTaskOperation,
    TaskGraphGetStatusOperation,
    type TaskGraphSubmitInput,
    type TaskGraphSubmitOutput,
    type TaskGraphControlInput,
    type TaskGraphControlOutput,
    type TaskGraphRetryInput,
    type TaskGraphStatusOutput,
} from '@memberjunction/core-entities';
import { ComputeParentRollup, type TaskGraphNodeStatus } from '@memberjunction/graph';
import type { TaskGraphDispatchMode, TaskGraphInvocationEnvelope, TaskGraphSpec } from '@memberjunction/ai-core-plus';
import { ClampReinvokeDepth, TaskGraphService, TaskGraphSubmitContext } from '../TaskGraphService';
import { LoadWorkflowDraftOperation } from './WorkflowDraftOperation';
import { LoadTaskGraphDebugOperations, AuthorizeGraphControl, GraphOfTask } from './TaskGraphDebugOperations';
import { LoadTaskGraphWaitingStepOperations } from './TaskGraphWaitingStepOperations';

/**
 * The columns `GetStatus` reads. `Status` is pinned to the algorithm's own node-status union rather
 * than restated, so a future CHECK-constraint value flows through instead of silently widening to
 * `string` at the boundary between the row and the rollup.
 */
type TaskStatusRow = {
    ID: string;
    Name: string;
    Status: TaskGraphNodeStatus;
    AgentRunID: string | null;
    ErrorMessage: string | null;
};

/**
 * Builds the service context from the operation's provider + user.
 *
 * `environmentID` is empty on the cancel/retry paths and that is not a placeholder: the graph
 * already exists, so nothing is created that would need one, and `TaskGraphService` reads the field
 * only while persisting a new graph.
 */
function submitContext(
    provider: IMetadataProvider,
    user: UserInfo,
    environmentID: string,
    conversationDetailID?: string | null,
): TaskGraphSubmitContext {
    return {
        EnvironmentID: environmentID,
        ConversationDetailID: conversationDetailID ?? null,
        ContextUser: user,
        Provider: provider,
    };
}

/**
 * `TaskGraph.Submit` — validate and durably persist a graph, returning immediately.
 *
 * Returning before execution is the point: the caller is freed the moment the work is safe, and the
 * dispatcher owns it from there. That is what lets an agent submit a graph over MCP without holding
 * anything open.
 *
 * **REMAINING LIMITATION (C5/D1): a remote submission does not bind to an agent run.**
 * `TaskGraphSubmitContext` carries `AgentRunID`, and this input deliberately has no field for it —
 * whether a remote caller's graph should BIND to an agent run (cost rollup, `reinvoke` routing) is
 * the D1 execution-identity design question, to be decided rather than defaulted. Until then a
 * remote submission records `submittedByAgentRunID: null`: no cost rollup, and `reinvoke` degrades
 * to a message. The other two fields the in-process path carries DO ride this operation now —
 * `reinvokeDepth` (clamped; see below) so the runaway-loop cap counts remote hops, and the R3-3
 * `invocation` envelope so `data.*`/`context.*` conditions evaluate against the invocation instead
 * of nothing.
 */
@RegisterClass(BaseRemotableOperation, 'TaskGraph.Submit')
export class TaskGraphSubmitServerOperation extends TaskGraphSubmitOperation {
    /** Magic Link sessions may not submit a graph: `RunAction` refuses them too. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected async InternalExecute(
        // Widened locally until CodeGen re-emits the base from the updated metadata row, the
        // RetryTask precedent. Two of the three fields the in-process path carries now ride the
        // remote one too: `reinvokeDepth`, because the runaway-loop cap is a safety bound that
        // must count remote hops the same as local ones, and `invocation`, because a flow graph's
        // documented `data.*`/`context.*` conditions (R3-3) are dead on arrival without it.
        // `AgentRunID` stays deliberately absent — whether a remote caller's graph should BIND to
        // an agent run is the D1 execution-identity design question, not a dropped field.
        // `postStatusMessage` asks for the workflow's status bubble (see postWorkflowStatus).
        input: TaskGraphSubmitServerInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TaskGraphSubmitServerOutput> {
        if (!input?.spec) throw new Error('spec is required');
        if (!input?.environmentID) throw new Error('environmentID is required');

        const spec: TaskGraphSpec = input.spec;
        const taskCount = Array.isArray(spec.tasks) ? spec.tasks.length : 0;
        const invocation: TaskGraphInvocationEnvelope | undefined =
            input.invocation && (input.invocation.data !== undefined || input.invocation.context !== undefined)
                ? { Data: input.invocation.data, Context: input.invocation.context }
                : undefined;
        // The bubble is the graph's conversation detail when there is one, as the chat's own status row was.
        const status = input.postStatusMessage && input.conversationDetailID
            ? await postWorkflowStatus(provider, user, input.conversationDetailID, taskCount)
            : null;
        let result: Awaited<ReturnType<TaskGraphService['Submit']>>;
        try {
            result = await new TaskGraphService().Submit(
                spec,
                {
                    ...submitContext(provider, user, input.environmentID, status?.ID ?? input.conversationDetailID),
                    // CLAMPED, not merely finite — see ClampReinvokeDepth: a negative caller-supplied
                    // seed would buy hops against the runaway-loop cap.
                    ReinvokeDepth: ClampReinvokeDepth(input.reinvokeDepth),
                    Invocation: invocation,
                    Dispatch: input.dispatch,
                    QueueTopic: input.queueTopic,
                },
            );
        } catch (e) {
            if (status) await settleWorkflowStatus(status, WORKFLOW_STATUS.Failed, 'Error');
            throw e;
        }
        if (status) {
            await settleWorkflowStatus(status, result.Success ? WORKFLOW_STATUS.Started(taskCount) : WORKFLOW_STATUS.Rejected, result.Success ? 'In-Progress' : 'Error');
        }
        return {
            success: result.Success,
            parentTaskID: result.ParentTaskID,
            errorMessage: result.ErrorMessage,
            ...(result.Dispatch ? { dispatch: result.Dispatch } : {}),
            ...(result.QueueMessageID ? { queueMessageID: result.QueueMessageID } : {}),
            ...(status ? { statusConversationDetailID: status.ID } : {}),
        };
    }
}

/** What `TaskGraph.Submit` reads beyond its generated input (see the operation). */
type TaskGraphSubmitServerInput = TaskGraphSubmitInput & {
    reinvokeDepth?: number;
    invocation?: { data?: unknown; context?: unknown };
    dispatch?: TaskGraphDispatchMode;
    queueTopic?: string;
    /**
     * Post the workflow's status bubble under `conversationDetailID` (the reply that planned it) and bind the graph to
     * the bubble, so its progress and outcome land there. MJ's chat asks for it.
     */
    postStatusMessage?: boolean;
};

/** What `TaskGraph.Submit` returns beyond its generated output: the status bubble's ID, when it posted one. */
type TaskGraphSubmitServerOutput = TaskGraphSubmitOutput & {
    statusConversationDetailID?: string;
    dispatch?: TaskGraphDispatchMode;
    queueMessageID?: string;
};

/**
 * The workflow status bubble's text. Only facts the server knows itself: how many tasks, and whether the submission
 * was accepted. Never the spec's workflow name or reasoning, which the caller supplies: written into an agent reply,
 * they would let any caller who can submit a workflow put agent-looking text into a shared conversation.
 */
const WORKFLOW_STATUS = {
    Submitting: (taskCount: number): string => `⏳ Submitting a workflow of ${taskCount} task(s)…`,
    Started: (taskCount: number): string => `▶️ Workflow started — ${taskCount} task(s) running.`,
    Rejected: '❌ The workflow was rejected.',
    Failed: '❌ The workflow could not be submitted.',
};

/**
 * Posts the workflow's status bubble, as the chat's own status row used to look, but written by the server: a reply
 * under `anchorID` (a message `user` can read), marked as server-authored and written as `user`, who must own the
 * conversation or hold a grant on it.
 */
async function postWorkflowStatus(
    provider: IMetadataProvider,
    user: UserInfo,
    anchorID: string,
    taskCount: number,
): Promise<MJConversationDetailEntityExtended> {
    const anchor = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
    if (!(await anchor.Load(anchorID))) {
        throw new Error(`Conversation detail ${anchorID} not found`);
    }
    return new AgentRunner(provider).CreateAgentReplyDetail({
        conversationId: anchor.ConversationID,
        branchId: anchor.BranchID ?? null, // on the anchor's fork, as the chat's own status row was
        agentId: null,
        contextUser: user,
        parentId: anchor.ID,
        message: WORKFLOW_STATUS.Submitting(taskCount),
        status: 'In-Progress',
        provider,
    });
}

/** Moves the status bubble on once the submission is decided. A refused save is logged; the submission stands. */
async function settleWorkflowStatus(
    status: MJConversationDetailEntityExtended,
    message: string,
    state: MJConversationDetailEntity['Status'],
): Promise<void> {
    status.Message = message;
    status.Status = state;
    if (!(await status.Save())) {
        LogError(`TaskGraph.Submit: could not update workflow status ${status.ID}: ${status.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

/**
 * Why the caller may not act on the workflow run, or null when it may. The ID must be a UUID, and the
 * caller must be the run's owner or an Owner-type user.
 */
async function authorizeGraphRequest(parentTaskID: string | undefined, provider: IMetadataProvider, user: UserInfo): Promise<string | null> {
    if (!parentTaskID) throw new Error('parentTaskID is required');
    if (!IsValidUUID(parentTaskID)) return 'parentTaskID must be a valid UUID.';
    return AuthorizeGraphControl(parentTaskID, provider, user);
}

/** `TaskGraph.Cancel` — cancel a graph and every task in it that has not already settled. */
@RegisterClass(BaseRemotableOperation, 'TaskGraph.Cancel')
export class TaskGraphCancelServerOperation extends TaskGraphCancelOperation {
    protected async InternalExecute(
        input: TaskGraphControlInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TaskGraphControlOutput> {
        const denied = await authorizeGraphRequest(input?.parentTaskID, provider, user);
        if (denied) return { success: false, errorMessage: denied };

        // EnvironmentID is unused on the cancel path — the graph already exists, so nothing new is
        // created that would need one.
        const result = await new TaskGraphService().Cancel(input.parentTaskID, submitContext(provider, user, ''));
        // The verdict names what survived, so the caller can tell the user which parts of their
        // workflow are still running rather than reporting a success the graph does not reflect.
        if (!result.Success) {
            return { success: false, errorMessage: result.ErrorMessage ?? 'Cancel failed; see the server log for detail.' };
        }

        const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', user);
        const loaded = await parent.Load(input.parentTaskID);
        return { success: true, status: loaded ? parent.Status : undefined };
    }
}

/**
 * `TaskGraph.RetryTask` — return a failed task to `Pending` and unblock its dependents.
 *
 * Unblocking is not optional: retrying a task while its dependents remain `Blocked` leaves the graph
 * exactly as stuck as before, because nothing downstream ever becomes eligible again.
 *
 * Also the way out of a Decision step's hold: a completed Decision holding an answer below its
 * question's `minConfidence` is asked the questions it is holding again, and keeps the rest (see
 * `TaskGraphService.Retry`).
 */
@RegisterClass(BaseRemotableOperation, 'TaskGraph.RetryTask')
export class TaskGraphRetryTaskServerOperation extends TaskGraphRetryTaskOperation {
    protected async InternalExecute(
        // Widened locally until CodeGen re-emits the base from the updated metadata row: the
        // optional edited input rides the retry so an operator can correct the brief they watched
        // fail. See the InputTypeDefinition on the `TaskGraph.RetryTask` metadata record.
        input: TaskGraphRetryInput & { inputPayload?: Record<string, unknown> | string },
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TaskGraphControlOutput> {
        if (!input?.taskID) throw new Error('taskID is required');
        // Only the run's owner retries its steps, as with the debug verbs: a retry can carry an edited input,
        // and its save writes the step in the dispatcher's scope.
        const graph = await GraphOfTask(input.taskID, provider, user);
        if ('error' in graph) return { success: false, errorMessage: graph.error };
        const denied = await AuthorizeGraphControl(graph.parentTaskID, provider, user);
        if (denied) return { success: false, errorMessage: denied };

        const outcome = await new TaskGraphService().RetryTask(input.taskID, submitContext(provider, user, ''), input.inputPayload);
        if (!outcome.Success) {
            return { success: false, errorMessage: outcome.ErrorMessage ?? 'The task could not be retried.' };
        }

        const task = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', user);
        const loaded = await task.Load(input.taskID);
        return { success: true, status: loaded ? task.Status : undefined };
    }
}

/**
 * `TaskGraph.GetStatus` — snapshot a graph's progress without waiting for anything.
 *
 * This is the observation half of making execution durable. Once nobody holds a request open, a
 * caller — a client re-attaching after reload, an agent checking work it submitted, an external MCP
 * caller — needs a way to ask "where is it?". The rollup uses the same pure algorithm the dispatcher
 * uses, so the reported status cannot disagree with the engine's own view.
 */
@RegisterClass(BaseRemotableOperation, 'TaskGraph.GetStatus')
export class TaskGraphGetStatusServerOperation extends TaskGraphGetStatusOperation {
    protected async InternalExecute(
        input: TaskGraphControlInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TaskGraphStatusOutput> {
        const denied = await authorizeGraphRequest(input?.parentTaskID, provider, user);
        if (denied) return { success: false, errorMessage: denied };

        // Read-only snapshot, so `simple` + a narrow field list — no reason to pay for entity
        // objects here. Scoped to the operation's own provider rather than the global default.
        const children = await RunView.FromMetadataProvider(provider).RunView<TaskStatusRow>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ParentID='${EscapeSQLString(input.parentTaskID)}'`,
                Fields: ['ID', 'Name', 'Status', 'AgentRunID', 'ErrorMessage'],
                ResultType: 'simple',
            },
            user,
        );
        if (!children.Success) {
            LogError(`TaskGraph.GetStatus: could not load graph ${input.parentTaskID}: ${children.ErrorMessage ?? 'unknown error'}`);
            return { success: false, errorMessage: 'Could not load the graph.' };
        }

        const rows = children.Results ?? [];
        if (rows.length === 0) {
            const parent = await provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', user);
            if (await parent.Load(input.parentTaskID)) {
                return {
                    success: true,
                    status: parent.Status,
                    percentComplete: parent.PercentComplete ?? 0,
                    tasks: [],
                    ...(parent.ErrorMessage ? { errorMessage: parent.ErrorMessage } : {}),
                };
            }
        }
        const rollup = ComputeParentRollup(rows.map((r) => ({ id: r.ID, status: r.Status })));

        return {
            success: true,
            status: rollup.status,
            percentComplete: rollup.percentComplete,
            tasks: rows.map((r) => ({
                taskID: r.ID,
                name: r.Name,
                status: r.Status,
                agentRunID: r.AgentRunID ?? undefined,
                errorMessage: r.ErrorMessage ?? undefined,
            })),
        };
    }
}

/** Prevents tree-shaking of the registered operation classes. */
export function LoadTaskGraphOperations(): void {
    void TaskGraphSubmitServerOperation;
    void TaskGraphCancelServerOperation;
    void TaskGraphRetryTaskServerOperation;
    void TaskGraphGetStatusServerOperation;
    // Workflow authoring rides the same loader: a host that starts the dispatcher but never
    // registered these would accept a draft request and route it to the contract-only base.
    LoadWorkflowDraftOperation();
    // The debug/runner control plane (pause, step, breakpoints, interventions) rides it too, for
    // the same reason — a host with the dispatcher but no debug verbs would accept a console's
    // pause request and route it to the throwing base.
    LoadTaskGraphDebugOperations();
    LoadTaskGraphWaitingStepOperations();
}
